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
        'noisePercentOfClassifiedNew': percent(classes['noise'], new_total - classes['unclassified']),
        'pertinentPercentOfClassifiedNew': percent(classes['pertinent'], new_total - classes['unclassified']),
        'turnsWithNewNoise': noise_turns, 'newNoiseTurnPercent': percent(noise_turns, n),
        'newNoisePerEvaluatedTurn': round(classes['noise'] / n, 4) if n else None,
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
    previous_observed = bool(previous['operational']['overall']['events'] or previous['operational']['announcements']['turns'])
    comparison = {'operationalComparable': previous_observed,
                  'operationalCaveat': 'Observed events only; retention and package mix may differ',
                  'userRowsDelta': current['database']['userRows'] - previous['database']['userRows'],
                  'routedEventsDelta': (current['operational']['overall']['statusCounts'].get('routed', 0)
                                        - previous['operational']['overall']['statusCounts'].get('routed', 0)) if previous_observed else None,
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
    def pct(value):
        return 'não avaliado' if value is None else f'{value:.1f}%'
    lines = ['# Skill Router — relatório semanal', '',
             f"Atualizado em: {report['generatedAt']}",
             'Atualização horária, janela móvel de sete dias. Sem chamadas de LLM.', '']
    for key, title in (('current', 'Últimos 7 dias'), ('previous', '7 dias anteriores')):
        p = report[key]
        q, op = p['quality'], p['operational']
        n = q['evaluatedTurns']
        c = q['newDeliveryClassifications']
        lines += [f'## {title}', f"Janela UTC: [{p['window']['start']}, {p['window']['endExclusive']})", '',
                  '| Medida | Resultado |', '|---|---:|',
                  f"| Mensagens user inventariadas (inclui integração/automação) | {p['database']['userRows']} |",
                  f"| Mensagens com qualidade avaliada | {n} ({pct(q['sampleCoveragePercent'])} da população inventariada) |",
                  f"| Mensagens não avaliadas | {q['unevaluatedTurns']} |",
                  f"| Receberam resumos novos — apenas amostra avaliada | {q['turnsWithNewDeliveries']}/{n} ({pct(q['newDeliveryTurnPercent'])}) |",
                  f"| Mensagens com necessidades revisadas | {q['coverageEvaluatedTurns']} |",
                  f"| Necessidades atendidas no momento certo | {q['coveredGroups']}/{q['neededGroups']} ({pct(q['neededGroupCoveragePercent'])}) |",
                  f"| Entregas novas pertinentes | {c['pertinent']}/{q['classifiedNewDeliveries']} ({pct(q['pertinentPercentOfClassifiedNew'])}) |",
                  f"| Entregas novas como ruído | {c['noise']}/{q['classifiedNewDeliveries']} ({pct(q['noisePercentOfClassifiedNew'])}) |",
                  f"| Entregas novas opcionais/incertas | {c['optional']} |",
                  f"| Entregas novas sem classificação | {c['unclassified']} |",
                  f"| Mensagens com omissões — amostra | {q['turnsWithOmissions'] if q['coverageEvaluatedTurns'] else 'não avaliado'} |",
                  f"| Conversas com omissões — amostra | {q['distinctChatsWithOmissions'] if q['coverageEvaluatedTurns'] else 'não avaliado'} |", '',
                  '**Qualidade é uma amostra revisada manualmente; não é taxa de acerto de toda a semana.**',
                  'Pertinência/ruído usam entregas classificadas como denominador; opcionais estão incluídas, não classificadas ficam fora.', '',
                  '### Operação (eventos, não mensagens únicas)',
                  f"- Consultas concluídas: {op['overall']['statusCounts'].get('routed', 0)}.",
                  f"- Tentativas distintas com falha identificada: {op['overall']['distinctFailedAttemptsWithId']}; eventos de falha: {op['overall']['failureEvents']}; sem ID: {op['overall']['unidentifiedFailureEvents']}.",
                  f"- Eventos de anúncio: {op['announcements']['turns']}; resumos novos: {op['announcements']['newTotal']}; eventos sem novos: {op['announcements']['zeroNewTurns']}.",
                  f"- Origens registradas: {json.dumps(p['database']['origins'], ensure_ascii=False)}.", '',
                  '| Pacote/hash | Consultas | Mediana/P95 (ms) | Teto atingido | Falhas distintas |',
                  '|---|---:|---:|---:|---:|']
        for package in op['packages']:
            latency = package['routedQueryMs']
            count = latency['n']
            lines.append(f"| {package['packageVersion']} / {package['packageSha256'][:12]} | {count} | {latency['median']} / {latency['p95']} | {package['candidateCapHits']}/{count} ({pct(percent(package['candidateCapHits'], count))}) | {package['distinctFailedAttemptsWithId']} |")
        lines += ['', 'Top 5 ruídos: ' + json.dumps(q['top5noise'], ensure_ascii=False),
                  'Top 5 necessidades ausentes (alternativas): ' + json.dumps(q['top5missingGroups'], ensure_ascii=False), '']
    lines += ['## Comparação entre janelas',
              'Mesmo protocolo de rótulos não implica amostras equivalentes; não interpretar deltas como efeito causal de uma versão.',
              json.dumps(report['comparison'], ensure_ascii=False), '', '## Limitações e avisos']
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
