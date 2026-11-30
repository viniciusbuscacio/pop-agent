#!/usr/bin/env python3
"""Offline weekly Skill Router metrics. Python stdlib only; never invokes a model."""
import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import sqlite3
import subprocess
import sys
import tempfile
import time

UTC = timezone.utc
MAX_BYTES = 256 * 1024 * 1024
MAX_LINE = 1024 * 1024
MAX_ROWS = 250_000
PREFIXES = ('pop skill shadow:', 'pop skills announced:')
SLUG = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\Z')
LIMITATIONS = [
    'Eventos operacionais não equivalem a mensagens distintas; não há junção comprovada.',
    'Retenção do banco e do journal pode ter lacunas; extremos observados não garantem continuidade.',
    'Origem registrada não prova autoria humana; role=user inclui automação e origem desconhecida.',
    'Qualidade usa apenas rótulos manuais verificados; amostra não aleatória, com viés de revisão.',
    'Sem reconstrução de sessões ou uso de skill_read como indicador de relevância.',
    'Zero anúncios novos pode significar contexto já disponível; não prova omissão nem saúde.',
]


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError('Timestamp must be a UTC ISO string')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None or result.utcoffset() != timedelta(0):
        raise ValueError('Timestamp must explicitly use UTC')
    return result


def iso(value):
    return value.isoformat(timespec='microseconds').replace('+00:00', 'Z')


def micros(value):
    return (value - datetime(1970, 1, 1, tzinfo=UTC)) // timedelta(microseconds=1)


def percent(n, d):
    return round(100 * n / d, 4) if d else None


def strict_json(text):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate JSON key')
            result[key] = value
        return result
    def invalid(_):
        raise ValueError('Nonfinite JSON number')
    return json.loads(text, object_pairs_hook=pairs, parse_constant=invalid)


def read_messages(data_dir, start, end, extra_ids=()):
    """Select metadata only, in a read-only transaction; never query message bodies."""
    uri = (Path(data_dir) / 'pop-agent.db').resolve().as_uri() + '?mode=ro'
    db = sqlite3.connect(uri, uri=True, timeout=5)
    db.row_factory = sqlite3.Row
    deadline = time.monotonic() + 30
    db.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        columns = lambda table: {row['name'] for row in db.execute(f'PRAGMA table_info({table})')}
        message_columns, chat_columns = columns('messages'), columns('chats')
        if not {'id', 'chat_id', 'created_at', 'role'} <= message_columns:
            raise ValueError('Required messages schema missing')
        if 'id' not in chat_columns:
            raise ValueError('Required chats schema missing')
        automation = 'chat_id' in columns('task_run_chats')
        fields = ['m.id', 'm.chat_id', 'm.created_at']
        fields += [f'm.{key}' if key in message_columns else f'NULL AS {key}'
                   for key in ('client', 'client_platform')]
        fields += ['c.pi_session_id' if 'pi_session_id' in chat_columns else 'NULL AS pi_session_id']
        fields += [('EXISTS(SELECT 1 FROM task_run_chats t WHERE t.chat_id=m.chat_id)'
                    if automation else 'NULL') + ' AS task_run_chat']
        # julianday accommodates ISO strings with or without fractional seconds.
        # Pad its millisecond precision, then apply exact microsecond bounds in Python.
        if len(extra_ids) > 5000:
            raise ValueError('Label identity bound exceeded')
        condition = '(julianday(m.created_at)>=julianday(?) AND julianday(m.created_at)<julianday(?))'
        parameters = [iso(start - timedelta(seconds=1)), iso(end + timedelta(seconds=1))]
        if extra_ids:
            condition += ' OR m.id IN (' + ','.join('?' for _ in extra_ids) + ')'
            parameters.extend(extra_ids)
        rows = db.execute(f"SELECT {', '.join(fields)} FROM messages m LEFT JOIN chats c ON c.id=m.chat_id "
                          f"WHERE m.role='user' AND ({condition}) ORDER BY m.created_at,m.id LIMIT ?",
                          (*parameters, MAX_ROWS + 1)).fetchall()
        if len(rows) > MAX_ROWS:
            raise ValueError('Database row bound exceeded')
        result = []
        for row in rows:
            item = dict(row)
            item['at'] = timestamp(item['created_at'])
            if start <= item['at'] < end or item['id'] in extra_ids:
                result.append(item)
        return result, {'automationSchemaAvailable': automation,
                        'clientSchemaAvailable': 'client' in message_columns,
                        'platformSchemaAvailable': 'client_platform' in message_columns,
                        'sessionSchemaAvailable': 'pi_session_id' in chat_columns}
    finally:
        db.close()


def process_lines(command, stdin=None, timeout=60):
    """Bound time, bytes and lines while draining stdout; never retain stderr."""
    env = {'PATH': os.defpath, 'LANG': 'C.UTF-8', 'TZ': 'UTC'}
    with subprocess.Popen(command, stdin=stdin if stdin is not None else subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env) as process:
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)
        deadline, size, count, pending = time.monotonic() + timeout, 0, 0, b''
        try:
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ValueError('Subprocess timeout')
                if not selector.select(min(remaining, 0.2)):
                    continue
                chunk = os.read(process.stdout.fileno(), 65536)
                if not chunk:
                    selector.unregister(process.stdout)
                    break
                size += len(chunk)
                if size > MAX_BYTES:
                    raise ValueError('Subprocess byte bound exceeded')
                pending += chunk
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    count += 1
                    if len(line) > MAX_LINE or count > MAX_ROWS:
                        raise ValueError('Subprocess line bound exceeded')
                    yield line.decode('utf-8', errors='strict')
                if len(pending) > MAX_LINE:
                    raise ValueError('Subprocess line bound exceeded')
            if pending:
                count += 1
                if count > MAX_ROWS:
                    raise ValueError('Subprocess line bound exceeded')
                yield pending.decode('utf-8', errors='strict')
            if process.wait(timeout=max(0.01, deadline - time.monotonic())) != 0:
                raise ValueError('Subprocess failed (stderr withheld for privacy)')
        finally:
            selector.close()
            if process.poll() is None:
                process.kill()
                process.wait()


def fixture_lines(path):
    size = 0
    with open(path, 'rb') as source:
        for count in range(MAX_ROWS + 1):
            line = source.readline(MAX_LINE + 1)
            if not line:
                return
            size += len(line)
            if len(line) > MAX_LINE or size > MAX_BYTES or count == MAX_ROWS:
                raise ValueError('Fixture bound exceeded')
            yield line.decode('utf-8', errors='strict')


def collect_journal(lines, start, split, end):
    buckets = [[], []]
    discarded = 0
    for line in lines:
        if not line.strip():
            continue
        event = strict_json(line)
        if not isinstance(event, dict):
            raise ValueError('Invalid journal envelope')
        message = event.get('MESSAGE', event.get('message'))
        if not isinstance(message, str) or not message.startswith(PREFIXES):
            continue
        raw = event.get('__REALTIME_TIMESTAMP', event.get('timestampUs'))
        if isinstance(raw, bool) or not re.fullmatch(r'\d{1,17}', str(raw)):
            raise ValueError('Router journal timestamp missing/invalid')
        at = int(raw)
        if not micros(start) <= at < micros(end):
            discarded += 1
            continue
        # Only the two analyzer inputs survive; no unrelated journal metadata.
        envelope = {'MESSAGE': message, '__REALTIME_TIMESTAMP': str(at)}
        buckets[int(at >= micros(split))].append(json.dumps(envelope, ensure_ascii=True))
    return buckets, discarded


def analyze(lines, node, analyzer):
    with tempfile.TemporaryFile() as source:
        source.write(('\n'.join(lines) + ('\n' if lines else '')).encode())
        source.seek(0)
        report = strict_json('\n'.join(process_lines([node, str(Path(analyzer).resolve())], stdin=source)))
    if not isinstance(report, dict) or report.get('schemaVersion') != 1:
        raise ValueError('Unsupported analyzer result')
    # Do not expose per-chat identifiers, even though the operational analyzer supports them.
    report['announcements'].pop('perChat', None)
    return report


def text(value):
    return isinstance(value, str) and 0 < len(value) <= 4096 and bool(value.strip())


def slug_list(value):
    if not isinstance(value, list) or any(not isinstance(s, str) or not SLUG.fullmatch(s) for s in value):
        raise ValueError('Invalid slug list')
    if len(set(value)) != len(value):
        raise ValueError('Duplicate slug')
    return set(value)


def validate_labels(document, rows, now):
    if not isinstance(document, dict) or set(document) - {'schemaVersion', 'protocol', 'turns'}:
        raise ValueError('Invalid labels root')
    if type(document.get('schemaVersion')) is not int or document['schemaVersion'] != 1:
        raise ValueError('Unsupported labels schema')
    protocol = document.get('protocol')
    if 'protocol' in document and not text(protocol):
        raise ValueError('Invalid protocol')
    if not isinstance(document.get('turns'), list) or len(document['turns']) > MAX_ROWS:
        raise ValueError('Invalid label turns')
    known, seen = {row['id']: row for row in rows}, set()
    keys = {'messageId', 'chatId', 'reviewedAt', 'rationale', 'expected', 'deliveredNew',
            'availableBefore', 'classifications', 'evidenceVerified'}
    for label in document['turns']:
        if not isinstance(label, dict) or set(label) != keys:
            raise ValueError('Invalid label shape')
        if not all(text(label[k]) for k in ('messageId', 'chatId', 'rationale')):
            raise ValueError('Invalid label identity/rationale')
        mid = label['messageId']
        if mid in seen or mid not in known:
            raise ValueError('Duplicate or unknown/out-of-window label message')
        seen.add(mid)
        row = known[mid]
        if label['chatId'] != row['chat_id'] or not row['at'] <= timestamp(label['reviewedAt']) <= now:
            raise ValueError('Label chat/date does not match evidence window')
        if type(label['evidenceVerified']) is not bool:
            raise ValueError('Verification must be explicit boolean')
        new, before = slug_list(label['deliveredNew']), slug_list(label['availableBefore'])
        if new & before:
            raise ValueError('New and already-available slugs overlap')
        if label['expected'] is not None and not isinstance(label['expected'], list):
            raise ValueError('Expected groups must be a list or null when unreviewed')
        expected = set()
        for group in label['expected'] or []:
            members = slug_list(group)
            if not members or members & expected:
                raise ValueError('Empty or overlapping expected groups')
            expected |= members
        classes = label['classifications']
        if not isinstance(classes, dict) or any(not SLUG.fullmatch(k) or v not in ('pertinent', 'noise', 'optional')
                                                for k, v in classes.items()):
            raise ValueError('Invalid classifications')
        if set(classes) - (new | before | expected):
            raise ValueError('Classification has no evidence slug')
        if any(classes.get(s) == 'noise' for s in expected):
            raise ValueError('Noise contradicts expected group')
    return document


def quality(rows, labels):
    ids = {row['id'] for row in rows}
    supplied = [label for label in labels.get('turns', []) if label['messageId'] in ids]
    evaluated = [label for label in supplied if label['evidenceVerified']]
    needed = covered = omitted_turns = new_total = noise_turns = new_turns = 0
    omitted_chats, noise, missing, classes = set(), Counter(), Counter(), Counter()
    for label in evaluated:
        new_turns += bool(label['deliveredNew'])
        available = set(label['availableBefore']) | set(label['deliveredNew'])
        omissions = []
        for group in label['expected'] or []:
            needed += 1
            if available.intersection(group):
                covered += 1
            else:
                omissions.append(tuple(sorted(group)))
        if omissions:
            omitted_turns += 1
            omitted_chats.add(label['chatId'])
            missing.update(omissions)
        turn_noise = 0
        for slug in label['deliveredNew']:
            new_total += 1
            classification = label['classifications'].get(slug, 'unclassified')
            classes[classification] += 1
            if classification == 'noise':
                noise[slug] += 1
                turn_noise += 1
        noise_turns += bool(turn_noise)
    n = len(evaluated)
    coverage_n = sum(label['expected'] is not None for label in evaluated)
    return {
        'protocol': labels.get('protocol'), 'provenance': 'manual-reviewed-evidence-contract',
        'samplingBias': 'Manual non-random sample; not population quality',
        'totalUserMessages': len(rows), 'evaluatedTurns': n, 'unevaluatedTurns': len(rows) - n,
        'unlabeledTurns': len(rows) - len(supplied), 'unverifiedLabelTurns': len(supplied) - n,
        'sampleCoveragePercent': percent(n, len(rows)),
        'coverageEvaluatedTurns': coverage_n, 'coverageUnevaluatedTurns': len(rows) - coverage_n,
        'neededGroups': needed, 'coveredGroups': covered, 'neededGroupCoveragePercent': percent(covered, needed),
        'omittedGroups': needed - covered, 'turnsWithOmissions': omitted_turns,
        'distinctChatsWithOmissions': len(omitted_chats), 'omissionTurnPercent': percent(omitted_turns, coverage_n),
        'newDeliveries': new_total, 'turnsWithNewDeliveries': new_turns,
        'newDeliveryTurnPercent': percent(new_turns, n),
        'newDeliveryClassifications': {key: classes[key] for key in ('pertinent', 'noise', 'optional', 'unclassified')},
        'classifiedNewDeliveries': new_total - classes['unclassified'],
        'deliveryClassificationComplete': classes['unclassified'] == 0,
        'deliveryPercentageDenominator': new_total,
        'noisePercentOfClassifiedNew': percent(classes['noise'], new_total) if not classes['unclassified'] else None,
        'pertinentPercentOfClassifiedNew': percent(classes['pertinent'], new_total) if not classes['unclassified'] else None,
        'turnsWithNewNoise': noise_turns,
        'newNoiseTurnPercent': percent(noise_turns, n) if not classes['unclassified'] else None,
        'newNoisePerEvaluatedTurn': round(classes['noise'] / n, 4) if n and not classes['unclassified'] else None,
        'top5noise': [{'slug': slug, 'count': count} for slug, count in sorted(noise.items(), key=lambda x: (-x[1], x[0]))[:5]],
        'top5missingGroups': [{'alternatives': list(group), 'count': count} for group, count in sorted(missing.items(), key=lambda x: (-x[1], x[0]))[:5]],
    }


def database_summary(rows, schema):
    return {**schema, 'userRows': len(rows),
            'observedRange': {'first': iso(min(r['at'] for r in rows)) if rows else None,
                              'last': iso(max(r['at'] for r in rows)) if rows else None},
            'origins': dict(sorted(Counter('client:' + r['client'] if r['client'] else 'unknown' for r in rows).items())),
            'platforms': dict(sorted(Counter(r['client_platform'] or 'unknown' for r in rows).items())),
            'taskRunChatUserRows': sum(bool(r['task_run_chat']) for r in rows) if schema['automationSchemaAvailable'] else None,
            'taskRunChatCaveat': 'Chat membership is automation evidence, not proof every row is automated',
            'rowsWithPiSessionId': sum(bool(r['pi_session_id']) for r in rows)}


def operational_comparison(previous, current):
    """Compare observed identity sets, never guess mode from the legacy prefix."""
    identities = []
    for op in (previous, current):
        groups = op.get('packageModes', [])
        if not op['overall']['events'] or not groups:
            return False, 'Sem observações do router nas duas janelas.'
        if op['input']['malformedRouterLines']:
            return False, 'Há diagnósticos inválidos excluídos.'
        if any(g.get('mode') not in ('active', 'shadow') or not g.get('packageVersion')
               or not g.get('packageSha256') for g in groups):
            return False, 'Modo, versão ou hash desconhecido em uma das janelas.'
        identities.append({(g['mode'], g['packageVersion'], g['packageSha256']) for g in groups})
    if identities[0] != identities[1]:
        return False, 'As janelas têm modos ou pacotes/hashes diferentes.'
    return True, 'Mesmos modos e pacotes/hashes observados; retenção e volume podem diferir.'


def current_package(op):
    latest = op.get('latestActiveObservation')
    if not latest or not latest['packageVersion'] or not latest['packageSha256']:
        return None
    return next((g for g in op['packageModes'] if all(g[k] == latest[k]
                for k in ('mode', 'packageVersion', 'packageSha256'))), None)


def build_report(args):
    now = timestamp(args.now) if args.now else datetime.now(UTC)
    split, start = now - timedelta(days=7), now - timedelta(days=14)
    labels = {'schemaVersion': 1, 'turns': []}
    if args.labels:
        if Path(args.labels).stat().st_size > MAX_BYTES:
            raise ValueError('Labels byte bound exceeded')
        labels = strict_json(Path(args.labels).read_text())
    if not isinstance(labels, dict) or not isinstance(labels.get('turns'), list) or len(labels['turns']) > 5000:
        raise ValueError('Invalid or excessive labels')
    label_ids = []
    for label in labels['turns']:
        if not isinstance(label, dict) or not text(label.get('messageId')):
            raise ValueError('Invalid label identity')
        label_ids.append(label['messageId'])
    rows, schema = read_messages(args.data_dir, start, now, label_ids)
    labels = validate_labels(labels, rows, now)
    lines = fixture_lines(args.journal_file) if args.journal_file else process_lines([
        'journalctl', '-u', args.unit, '--since', iso(start), '--until', iso(now), '-o', 'json',
        '--utc', '--no-pager', '--quiet'])
    buckets, outside = collect_journal(lines, start, split, now)
    periods = []
    warnings = []
    for name, a, b, entries in zip(('previous', 'current'), (start, split), (split, now), buckets):
        selected = [row for row in rows if a <= row['at'] < b]
        operational = analyze(entries, args.node, args.analyzer)
        if not entries:
            warnings.append(f'{name}: journal vazio; saúde e cobertura operacional desconhecidas.')
        if operational['input']['malformedRouterLines']:
            warnings.append(f'{name}: linhas de router inválidas excluídas pelo analisador.')
        periods.append({'window': {'start': iso(a), 'endExclusive': iso(b)},
                        'database': database_summary(selected, schema), 'operational': operational,
                        'quality': quality(selected, labels)})
    previous, current = periods
    comparable = bool(labels.get('protocol') and all(p['quality']['evaluatedTurns'] for p in periods))
    operational_ok, reason = operational_comparison(previous['operational'], current['operational'])
    comparison = {'operationalComparable': operational_ok,
                  'operationalCaveat': reason,
                  'userRowsDelta': current['database']['userRows'] - previous['database']['userRows'],
                  'routedEventsDelta': (current['operational']['overall']['statusCounts'].get('routed', 0)
                                        - previous['operational']['overall']['statusCounts'].get('routed', 0)) if operational_ok else None,
                  'qualityStatus': 'sameExplicitProtocol' if comparable else 'notComparable',
                  'neededGroupCoverageDeltaPoints': None}
    if comparable:
        old, new = (p['quality']['neededGroupCoveragePercent'] for p in periods)
        if old is not None and new is not None:
            comparison['neededGroupCoverageDeltaPoints'] = round(new - old, 4)
    return {'schemaVersion': 1, 'generatedAt': iso(now), 'windowSemantics': '[start,end)',
            'current': current, 'previous': previous, 'comparison': comparison,
            'journalSource': 'fixture' if args.journal_file else 'journalctl',
            'outOfWindowRouterLines': outside, 'warnings': warnings, 'limitations': LIMITATIONS}


def markdown(report):
    def shown(value):
        return 'indisponível' if value is None else str(value).replace('|', r'\|').replace('\n', ' ')

    def pct(value):
        return 'indisponível' if value is None else f'{value:.1f}%'

    def deliveries(q):
        c = q['newDeliveryClassifications']
        return (f"{c['pertinent']} corretas, {c['noise']} ruído, "
                f"{c['optional']} incertas, {c['unclassified']} sem classificação "
                f"de {q['newDeliveries']} entregas novas")

    def operation(g):
        if not g:
            return 'indisponível — sem pacote ativo identificado com horário conhecido'
        latency = g['routedQueryMs']
        cap_n = latency['n'] - g['routedMissingCap']
        limits = g.get('routedLimitDistribution', {})
        limit = next(iter(limits)) if len(limits) == 1 else None
        extra = (f"; mais {g['unidentifiedFailureEvents']} falhas sem identificação da tentativa"
                 if g['unidentifiedFailureEvents'] else '')
        return (f"mediana {shown(latency['median'])} ms, "
                f"{g['distinctFailedAttemptsWithId']} tentativas com falha{extra}, "
                f"{pct(percent(g['candidateCapHits'], cap_n))} no limite "
                + (f"de {limit} skills" if limit else 'de skills'))

    p = report['current']
    q, op = p['quality'], p['operational']
    package = current_package(op)
    version = package['packageVersion'] if package else None
    lines = [f"# Skill Router — últimos 7 dias (versão atual: {shown(version)})", '',
             f"Analisamos os registros de {p['database']['userRows']} mensagens, sem avaliar automaticamente o conteúdo.",
             'Quantas receberam skills novas: não é possível contar, pois os registros não ligam cada envio à sua mensagem.',
             f"Qualidade revisada em {q['evaluatedTurns']} mensagens; {q['unevaluatedTurns']} não avaliadas. " + deliveries(q) + '.',
             (f"{q['distinctChatsWithOmissions']} conversas sem uma skill necessária, somente na amostra "
              f"de {q['coverageEvaluatedTurns']} mensagens com necessidades revisadas."
              if q['coverageEvaluatedTurns'] else 'Conversas sem uma skill necessária: indisponível — necessidades não avaliadas.'),
             'Funcionamento: ' + operation(package) + '.',
             '', '## Detalhes',
             (f"Funcionamento acima: somente versão {shown(version)}, hash {package['packageSha256'][:12]}, "
              f"modo ativo; {package['routedQueryMs']['n']} consultas concluídas. Versão atual significa a última ativa registrada."
              if package else 'Não há versão ativa atual comprovada.'),
             f"Atualizado em {report['generatedAt']}; janelas UTC [início, fim), sem chamadas de LLM.",
             'Revisão manual não aleatória: não mede acerto ou recall de toda a população.', '']
    # Keep the plain-language summary as separate short paragraphs in Markdown.
    detail_start = lines.index('## Detalhes')
    lines = [part for line in lines[:detail_start] for part in ([line, ''] if line else [])] + lines[detail_start:]
    for key, title in (('current', 'Últimos 7 dias'), ('previous', '7 dias anteriores')):
        p = report[key]
        q, op = p['quality'], p['operational']
        lines += [f"### {title}", f"{p['window']['start']} até {p['window']['endExclusive']}",
                  f"{p['database']['userRows']} mensagens inventariadas; entregas revisadas em {q['evaluatedTurns']}, "
                  f"necessidades em {q['coverageEvaluatedTurns']}; {q['unevaluatedTurns']} sem revisão de qualidade.",
                  'Entregas: ' + deliveries(q) + '.',
                  (f"Necessidades atendidas: {q['coveredGroups']}/{q['neededGroups']}; "
                   f"omissões em {q['turnsWithOmissions']} mensagens e {q['distinctChatsWithOmissions']} conversas da amostra."
                   if q['coverageEvaluatedTurns'] else 'Necessidades/omissões: indisponível (não avaliado).'),
                  f"Anúncios observados: {op['announcements']['turns']} eventos, {op['announcements']['newTotal']} skills novas (sem junção).",
                  'Origens registradas: ' + (', '.join(f"{shown(k)}: {v}" for k, v in p['database']['origins'].items()) or 'indisponível') + '.',
                  'A tabela conta registros; uma tentativa pode gerar mais de um registro de falha. Sucesso inclui inicialização e comparação shadow.',
                  '| Versão / hash / modo | Sucesso / falha / não executado / desconhecido | Mediana / P95 (ms) |',
                  '|---|---:|---:|']
        for g in op['packageModes']:
            c, lat = g['statusClassCounts'], g['routedQueryMs']
            timing = 'indisponível' if lat['median'] is None and lat['p95'] is None else f"{shown(lat['median'])} / {shown(lat['p95'])}"
            lines.append(f"| {shown(g['packageVersion'])} / {shown(g['packageSha256'][:12] if g['packageSha256'] else None)} / {g['mode']} | "
                         f"{c['success']} / {c['failure']} / {c['not-executed']} / {c['unknown']} | {timing} |")
        lines += ['Top 5 ruídos: ' + ('; '.join(f"{shown(x['slug'])}: {x['count']}" for x in q['top5noise']) or 'nenhum na amostra') + '.',
                  'Top 5 necessidades ausentes: ' + ('; '.join(f"{' ou '.join(x['alternatives'])}: {x['count']}" for x in q['top5missingGroups']) or ('nenhuma identificada na amostra' if q['coverageEvaluatedTurns'] else 'indisponível')) + '.', '']
    comp = report['comparison']
    lines += ['### Comparação e fontes',
              ('Operação comparável: ' if comp['operationalComparable'] else 'Operação não comparável: ') + comp['operationalCaveat'],
              f"Variação de mensagens inventariadas: {comp['userRowsDelta']}; consultas concluídas: {shown(comp['routedEventsDelta'])} (eventos, não desempenho causal).",
              ('Qualidade: mesmo protocolo explícito; amostras não equivalentes.' if comp['qualityStatus'] == 'sameExplicitProtocol' else 'Qualidade: janelas não comparáveis.'),
              f"Fontes: metadados SQLite somente leitura; {report['journalSource']}; rótulos manuais quando fornecidos."]
    lines += ['- ' + entry for entry in report['limitations'] + report['warnings']]
    return '\n'.join(lines) + '\n'


@contextmanager
def lock(state_dir):
    Path(state_dir).mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(Path(state_dir) / 'weekly.lock', 'a') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('Weekly job already running') from None
        yield


def publish(report, output_dir, state_dir):
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    machine = json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + '\n'
    human = markdown(report)
    metadata = {'schemaVersion': 1, 'generatedAt': report['generatedAt'],
                'sha256': {name: hashlib.sha256(content.encode()).hexdigest() for name, content in
                           (('weekly-latest.json', machine), ('weekly-latest.md', human))}}
    payloads = [(output / 'weekly-latest.json', machine), (output / 'weekly-latest.md', human),
                (Path(state_dir) / 'last-success.json', json.dumps(metadata, sort_keys=True) + '\n')]
    staged = []
    try:
        # All collection/analysis/rendering and staging completes before replacing good reports.
        for target, content in payloads:
            fd, temporary = tempfile.mkstemp(prefix='.skill-router-weekly-', dir=target.parent)
            staged.append((Path(temporary), target))
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
        for temporary, target in staged:
            os.replace(temporary, target)
    finally:
        # Never delete inside report output (which may be the owner's Files).
        # A failed publication can leave a private staging file there; retain it
        # for recoverable owner cleanup. Successful renames leave no temp file.
        for temporary, target in staged:
            if target.parent == Path(state_dir):
                temporary.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('data-dir', 'output-dir', 'state-dir'):
        parser.add_argument('--' + flag, required=True)
    parser.add_argument('--analyzer', default=str(Path(__file__).with_name('skill-router-log-report.ts')))
    parser.add_argument('--node', default='node')
    parser.add_argument('--unit', default='pop-agent-service')
    parser.add_argument('--now', help='UTC ISO timestamp, e.g. 2026-11-29T00:00:00Z')
    parser.add_argument('--journal-file', help='Local journal JSONL fixture instead of journalctl')
    parser.add_argument('--labels', help='Reviewed evidence JSON, schemaVersion 1')
    args = parser.parse_args(argv)
    try:
        with lock(args.state_dir):
            report = build_report(args)
            publish(report, args.output_dir, args.state_dir)
    except (ValueError, OSError, sqlite3.Error, subprocess.SubprocessError, KeyError, TypeError) as error:
        # Never echo external data, paths, labels or subprocess diagnostics.
        print(f'Skill Router weekly failed ({type(error).__name__}); prior reports retained if collection failed.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
