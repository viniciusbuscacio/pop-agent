"""Synthetic offline fixtures only. Run: python3 -m unittest discover -s tools -p 'test_skill_router_weekly.py'."""
from contextlib import closing
from datetime import timedelta
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import skill_router_weekly as weekly

NOW = weekly.timestamp('2026-11-29T00:00:00Z')


def label(mid='m1', **changes):
    result = {'messageId': mid, 'chatId': 'c1', 'reviewedAt': weekly.iso(NOW),
              'rationale': 'Synthetic reviewed evidence', 'expected': [['skill-a', 'skill-b'], ['skill-c']],
              'deliveredNew': ['skill-b', 'noise-a', 'unknown-a'], 'availableBefore': ['skill-c'],
              'classifications': {'skill-b': 'pertinent', 'noise-a': 'noise'}, 'evidenceVerified': True}
    result.update(changes)
    return result


def envelope(message, at=NOW - timedelta(days=1)):
    return json.dumps({'MESSAGE': message, '__REALTIME_TIMESTAMP': str(weekly.micros(at)),
                       'UNRELATED_SECRET': 'must-not-survive'})


def diagnostic(**changes):
    event = {'status': 'routed', 'mode': 'active', 'packageVersion': 'fixture-1', 'packageSha256': 'a' * 64,
             'eventId': 'event-1', 'comparisonId': 'turn-1', 'candidateCount': 1,
             'candidateSlugs': ['skill-b'], 'queryMs': 4, 'k': 1}
    event.update(changes)
    return envelope('pop skill shadow: ' + json.dumps(event))


class WeeklyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.data, self.output, self.state = (self.root / name for name in ('data', 'out', 'state'))
        self.data.mkdir()
        self.db = self.data / 'pop-agent.db'
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executescript('''
                CREATE TABLE chats(id TEXT PRIMARY KEY, pi_session_id TEXT);
                CREATE TABLE messages(id TEXT PRIMARY KEY, chat_id TEXT, created_at TEXT,
                  role TEXT, client TEXT, client_platform TEXT, content TEXT);
                CREATE TABLE task_run_chats(task_id TEXT, chat_id TEXT);
                CREATE TABLE secrets(secret TEXT);
                INSERT INTO secrets VALUES ('NEVER-READ-SECRET');
                INSERT INTO chats VALUES ('c1','session-private');
                INSERT INTO chats VALUES ('task-chat','session-task');
                INSERT INTO task_run_chats VALUES ('task','task-chat');
            ''')
            for mid, days, chat, client, role in [('m1', 1, 'c1', 'web', 'user'),
                                                ('m2', 2, 'c1', None, 'user'),
                                                ('m3', 3, 'task-chat', None, 'user'),
                                                ('old', 8, 'c1', 'cli', 'user'),
                                                ('assistant', 1, 'c1', None, 'assistant')]:
                db.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',
                           (mid, chat, weekly.iso(NOW - timedelta(days=days)), role, client, None, 'NEVER-READ-BODY'))
        self.journal = self.root / 'journal.jsonl'
        self.journal.write_text('\n'.join([envelope('unrelated NEVER-READ-SECRET'), diagnostic(),
            diagnostic(), envelope('pop skills announced: chat=c1 routed=1 new=1 skill-b'),
            envelope('pop skills announced: chat=c1 routed=1 new=0'),
            envelope('pop skills announced: chat=c1 routed=0 new=0', NOW - timedelta(days=8))]) + '\n')
        self.labels = self.root / 'labels.json'
        self.labels.write_text(json.dumps({'schemaVersion': 1, 'protocol': 'synthetic-review-v1', 'turns': [label()]}))

    def rows(self):
        return weekly.read_messages(self.data, NOW - timedelta(days=14), NOW)[0]

    def args(self):
        return ['--data-dir', str(self.data), '--output-dir', str(self.output), '--state-dir', str(self.state),
                '--journal-file', str(self.journal), '--now', weekly.iso(NOW), '--labels', str(self.labels)]

    def validated(self, turns=None, **changes):
        document = {'schemaVersion': 1, 'turns': turns if turns is not None else [label()], **changes}
        return weekly.validate_labels(document, self.rows(), NOW)

    def test_readonly_metadata_and_unknown_origins(self):
        before = self.db.read_bytes()
        rows, schema = weekly.read_messages(self.data, NOW - timedelta(days=7), NOW)
        self.assertEqual(len(rows), 3)
        self.assertNotIn('content', rows[0])
        self.assertEqual(before, self.db.read_bytes())
        summary = weekly.database_summary(rows, schema)
        self.assertEqual(summary['origins'], {'client:web': 1, 'unknown': 2})
        self.assertEqual(summary['taskRunChatUserRows'], 1)
        self.assertEqual(summary['rowsWithPiSessionId'], 3)

    def test_labels_age_out_without_breaking_hourly_job(self):
        arguments = self.args()
        arguments[arguments.index('--now') + 1] = weekly.iso(NOW + timedelta(days=30))
        self.assertEqual(weekly.main(arguments), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        self.assertEqual(report['current']['quality']['evaluatedTurns'], 0)
        self.assertIsNone(report['current']['quality']['neededGroupCoveragePercent'])
        self.assertIn('não avaliado', (self.output / 'weekly-latest.md').read_text())

    def test_success_leaves_only_reports_in_output_folder(self):
        self.assertEqual(weekly.main(self.args()), 0)
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ['weekly-latest.json', 'weekly-latest.md'])
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        self.assertEqual(report['current']['quality']['turnsWithNewDeliveries'], 1)
        self.assertEqual(report['current']['quality']['newDeliveryTurnPercent'], 100.0)

    def test_staging_is_on_destination_mount_and_never_deletes_output(self):
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        directories = []
        real_temp = weekly.tempfile.mkstemp
        def capture(*args, **kwargs):
            directories.append(Path(kwargs['dir']))
            return real_temp(*args, **kwargs)
        with patch.object(weekly.tempfile, 'mkstemp', side_effect=capture):
            weekly.publish(report, self.output, self.state)
        self.assertEqual(directories, [self.output, self.output, self.state])
        prior = (self.output / 'weekly-latest.md').read_bytes()
        with patch.object(weekly.os, 'replace', side_effect=OSError('synthetic mount failure')):
            with self.assertRaises(OSError):
                weekly.publish(report, self.output, self.state)
        self.assertEqual((self.output / 'weekly-latest.md').read_bytes(), prior)
        self.assertTrue(list(self.output.glob('.skill-router-weekly-*')))
        self.assertFalse(list(self.state.glob('.skill-router-weekly-*')))

    def test_noise_only_labels_do_not_assert_no_omissions(self):
        labels = self.validated([label(expected=None)])
        q = weekly.quality(self.rows(), labels)
        self.assertEqual(q['evaluatedTurns'], 1)
        self.assertEqual(q['coverageEvaluatedTurns'], 0)
        self.assertIsNone(q['omissionTurnPercent'])
        self.assertIsNone(q['neededGroupCoveragePercent'])
        self.assertEqual(q['newDeliveryClassifications']['noise'], 1)

    def test_empty_database(self):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute('DELETE FROM messages')
        rows, schema = weekly.read_messages(self.data, NOW - timedelta(days=7), NOW)
        self.assertEqual(rows, [])
        self.assertEqual(weekly.database_summary(rows, schema)['observedRange'], {'first': None, 'last': None})
        self.assertIsNone(weekly.quality(rows, {})['neededGroupCoveragePercent'])

    def test_optional_schema(self):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executescript('DROP TABLE task_run_chats; ALTER TABLE messages DROP COLUMN client; '
                             'ALTER TABLE messages DROP COLUMN client_platform; ALTER TABLE chats DROP COLUMN pi_session_id;')
        rows, schema = weekly.read_messages(self.data, NOW - timedelta(days=7), NOW)
        self.assertFalse(any(schema.values()))
        self.assertIsNone(weekly.database_summary(rows, schema)['taskRunChatUserRows'])

    def test_window_half_open(self):
        with closing(sqlite3.connect(self.db)) as db, db:
            for mid, at in [('end', NOW), ('start', NOW - timedelta(days=7)),
                            ('just-before-end', NOW - timedelta(microseconds=1))]:
                db.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',
                           (mid, 'c1', weekly.iso(at), 'user', None, None, 'private'))
        rows, _ = weekly.read_messages(self.data, NOW - timedelta(days=7), NOW)
        ids = {r['id'] for r in rows}
        self.assertNotIn('end', ids)
        self.assertIn('start', ids)
        self.assertIn('just-before-end', ids)

    def test_missing_database_not_created(self):
        empty = self.root / 'empty'
        empty.mkdir()
        with self.assertRaises(sqlite3.Error):
            weekly.read_messages(empty, NOW - timedelta(days=7), NOW)
        self.assertEqual(list(empty.iterdir()), [])

    def test_alternatives_and_already_available(self):
        q = weekly.quality(self.rows(), self.validated())
        self.assertEqual((q['neededGroups'], q['coveredGroups']), (2, 2))
        self.assertEqual(q['newDeliveries'], 3)
        self.assertEqual(q['classifiedNewDeliveries'], 2)
        self.assertIsNone(q['noisePercentOfClassifiedNew'])
        self.assertIsNone(q['pertinentPercentOfClassifiedNew'])
        self.assertIsNone(q['newNoiseTurnPercent'])
        self.assertFalse(q['deliveryClassificationComplete'])
        self.assertEqual(q['deliveryPercentageDenominator'], 3)
        self.assertEqual(q['newDeliveryClassifications']['unclassified'], 1)
        self.assertIsNone(q['newNoisePerEvaluatedTurn'])
        self.assertEqual(q['evaluatedTurns'], 1)
        self.assertEqual(q['totalUserMessages'], 4)
        self.assertEqual(q['unevaluatedTurns'], 3)
        self.assertEqual(q['sampleCoveragePercent'], 25)

    def test_omissions_per_turn_and_distinct_chat(self):
        labels = self.validated([label(deliveredNew=[], availableBefore=[], classifications={}),
                                 label('m2', deliveredNew=[], availableBefore=[], classifications={})])
        q = weekly.quality(self.rows(), labels)
        self.assertEqual(q['omittedGroups'], 4)
        self.assertEqual(q['turnsWithOmissions'], 2)
        self.assertEqual(q['distinctChatsWithOmissions'], 1)
        self.assertEqual(q['top5missingGroups'][0], {'alternatives': ['skill-a', 'skill-b'], 'count': 2})
        self.assertIsNone(q['noisePercentOfClassifiedNew'])

    def test_unverified_and_unlabeled_are_unknown(self):
        q = weekly.quality(self.rows(), self.validated([label(evidenceVerified=False)]))
        self.assertEqual(q['evaluatedTurns'], 0)
        self.assertEqual(q['unverifiedLabelTurns'], 1)
        self.assertEqual(q['unlabeledTurns'], 3)
        self.assertIsNone(q['neededGroupCoveragePercent'])
        self.assertIsNone(q['newNoiseTurnPercent'])
        self.assertIsNone(weekly.quality([], {})['sampleCoveragePercent'])

    def test_strict_labels(self):
        bad = [dict(extra=True), dict(messageId='unknown'), dict(chatId='wrong'),
               dict(reviewedAt='2026-11-01T00:00:00Z'), dict(reviewedAt='2026-12-01T00:00:00Z'),
               dict(evidenceVerified=1), dict(deliveredNew=['skill-b', 'skill-b']),
               dict(availableBefore=['skill-b']), dict(expected=[[]]),
               dict(expected=[['skill-a'], ['skill-a']]),
               dict(classifications={'skill-a': 'noise'}), dict(classifications={'alien': 'pertinent'}),
               dict(classifications={'skill-b': 'wrong'}), dict(rationale=' ')]
        for changes in bad:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.validated([label(**changes)])
        with self.assertRaises(ValueError):
            self.validated([label(), label()])
        with self.assertRaises(ValueError):
            self.validated(schemaVersion=True)
        with self.assertRaises(ValueError):
            weekly.strict_json('{"x":1,"x":2}')
        with self.assertRaises(ValueError):
            weekly.strict_json('{"x":NaN}')

    def test_journal_filter_and_boundary(self):
        buckets, outside = weekly.collect_journal([
            envelope('unrelated NEVER-READ-SECRET'), diagnostic(),
            envelope('pop skills announced: chat=c1 routed=0 new=0', NOW),
            envelope('pop skills announced: chat=c1 routed=0 new=0', NOW - timedelta(days=7))],
            NOW - timedelta(days=14), NOW - timedelta(days=7), NOW)
        self.assertEqual([len(b) for b in buckets], [0, 2])
        self.assertEqual(outside, 1)
        self.assertNotIn('UNRELATED_SECRET', str(buckets))
        with self.assertRaises(ValueError):
            weekly.collect_journal(['{"MESSAGE":"pop skill shadow: {}"}'], NOW, NOW, NOW)
        with self.assertRaises(ValueError):
            weekly.collect_journal(['not json'], NOW, NOW, NOW)

    @unittest.skipUnless(shutil.which('node'), 'Node required')
    def test_package_failures_malformed_and_latency(self):
        events = [diagnostic(), diagnostic(eventId='event-2', queryMs=8),
                  diagnostic(status='query-timeout', eventId='event-3', fallback='none'),
                  diagnostic(status='wait-timeout', eventId='event-4', fallback='none'),
                  diagnostic(packageVersion='fixture-2', eventId='event-5', queryMs=20),
                  envelope('pop skill shadow: {}')]
        op = weekly.analyze(events, 'node', Path(weekly.__file__).with_name('skill-router-log-report.ts'))
        self.assertEqual(len(op['packages']), 2)
        self.assertEqual(op['packages'][0]['routedQueryMs'], {'n': 2, 'median': 6, 'p95': 8, 'max': 8})
        self.assertEqual(op['overall']['failureEvents'], 2)
        self.assertEqual(op['overall']['distinctFailedAttemptsWithId'], 1)
        self.assertEqual(op['input']['malformedRouterLines'], 1)

    def test_operational_comparison_requires_both_exact_known_identity_sets(self):
        def op(**changes):
            return weekly.analyze([diagnostic(**changes)], 'node',
                                  Path(weekly.__file__).with_name('skill-router-log-report.ts'))
        active = op()
        self.assertTrue(weekly.operational_comparison(active, active)[0])
        for changes in ({'mode': None}, {'mode': 'shadow'}, {'mode': 'future'},
                        {'packageVersion': 'different'}, {'packageSha256': 'b' * 64}):
            with self.subTest(changes=changes):
                self.assertFalse(weekly.operational_comparison(active, op(**changes))[0])
        for field in ('mode', 'packageVersion', 'packageSha256'):
            event = json.loads(diagnostic())
            payload = json.loads(event['MESSAGE'].split(': ', 1)[1])
            del payload[field]
            event['MESSAGE'] = 'pop skill shadow: ' + json.dumps(payload)
            missing = weekly.analyze([json.dumps(event)], 'node',
                                     Path(weekly.__file__).with_name('skill-router-log-report.ts'))
            self.assertFalse(weekly.operational_comparison(missing, missing)[0])
        empty = weekly.analyze([], 'node', Path(weekly.__file__).with_name('skill-router-log-report.ts'))
        self.assertFalse(weekly.operational_comparison(empty, active)[0])
        self.assertFalse(weekly.operational_comparison(active, empty)[0])

    def test_human_summary_partial_counts_unavailable_latency_and_latest_active(self):
        self.journal.write_text('\n'.join([
            diagnostic(packageVersion='z-old'),
            diagnostic(packageVersion='a-latest', eventId='latest', status='ready',
                       **{'unused': 'private'}).replace(str(weekly.micros(NOW - timedelta(days=1))),
                                                       str(weekly.micros(NOW - timedelta(hours=1)))),
            diagnostic(packageVersion='shadow-newer', eventId='shadow', mode='shadow', status='compared')
        ]))
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        human = (self.output / 'weekly-latest.md').read_text()
        self.assertTrue(human.startswith('# Skill Router — últimos 7 dias (versão atual: a-latest)'))
        summary = human.split('## Detalhes')[0]
        self.assertIn('registros de 3 mensagens', summary)
        self.assertNotIn('hash', summary)
        self.assertNotIn('UTC', summary)
        self.assertNotIn('denominador', summary)
        self.assertIn('1 mensagens; 2 não avaliadas', summary)
        self.assertIn('1 corretas, 1 ruído, 0 incertas, 1 sem classificação de 3', summary)
        self.assertIn('mediana indisponível', summary)
        self.assertNotIn('%', summary)
        self.assertNotIn('|', summary)
        self.assertIn('| indisponível |', human)
        self.assertNotIn('None', human)
        self.assertNotIn('{', human)
        self.assertNotIn('50.0%', human)
        self.assertLessEqual(len(human.splitlines()), 80)
        self.assertFalse(report['comparison']['operationalComparable'])
        self.assertIsNone(report['comparison']['routedEventsDelta'])
        latest = report['current']['operational']['latestActiveObservation']
        latest['packageVersion'] = None
        self.assertIsNone(weekly.current_package(report['current']['operational']))
        self.assertIn('versão atual: indisponível', weekly.markdown(report))

    def test_delivery_and_necessity_samples_are_distinct(self):
        labels = self.validated([label(expected=None), label('m2', expected=[])])
        q = weekly.quality(self.rows(), labels)
        self.assertEqual((q['evaluatedTurns'], q['coverageEvaluatedTurns']), (2, 1))
        complete = weekly.quality(self.rows(), self.validated([label(
            classifications={'skill-b': 'pertinent', 'noise-a': 'noise', 'unknown-a': 'optional'})]))
        self.assertTrue(complete['deliveryClassificationComplete'])
        self.assertEqual(complete['noisePercentOfClassifiedNew'], 33.3333)

    def test_partial_26_deliveries_and_six_vs_two_reviewed_messages(self):
        slugs = [f'skill-{i}' for i in range(26)]
        turns = [label(f'review-{i}', expected=[] if i < 2 else None,
                       deliveredNew=slugs if i == 0 else [], availableBefore=[],
                       classifications={s: 'noise' if j < 11 else 'pertinent'
                                        for j, s in enumerate(slugs[:13])} if i == 0 else {})
                 for i in range(6)]
        q = weekly.quality([{'id': t['messageId']} for t in turns], {'turns': turns})
        self.assertEqual((q['evaluatedTurns'], q['coverageEvaluatedTurns']), (6, 2))
        self.assertEqual(q['newDeliveryClassifications'],
                         {'noise': 11, 'pertinent': 2, 'optional': 0, 'unclassified': 13})
        self.assertIsNone(q['noisePercentOfClassifiedNew'])
        self.assertIsNone(q['pertinentPercentOfClassifiedNew'])
        self.assertEqual(q['deliveryPercentageDenominator'], 26)
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        report['current']['quality'] = q
        human = weekly.markdown(report)
        quality_line = next(line for line in human.splitlines() if line.startswith('Qualidade revisada'))
        self.assertIn('6 mensagens', quality_line)
        self.assertIn('2 corretas, 11 ruído, 0 incertas, 13 sem classificação de 26', quality_line)
        self.assertNotIn('%', quality_line)
        self.assertIn('2 mensagens com necessidades revisadas', human)

    def test_fixture_bounds(self):
        self.journal.write_text('x' * 20)
        with patch.object(weekly, 'MAX_LINE', 10), self.assertRaises(ValueError):
            list(weekly.fixture_lines(self.journal))

    def test_process_failure_timeout_and_bounds(self):
        with self.assertRaises(ValueError):
            list(weekly.process_lines([sys.executable, '-c', 'raise SystemExit(1)']))
        with self.assertRaises(ValueError):
            list(weekly.process_lines([sys.executable, '-c', 'import time; time.sleep(2)'], timeout=0.05))
        with patch.object(weekly, 'MAX_BYTES', 10), self.assertRaises(ValueError):
            list(weekly.process_lines([sys.executable, '-c', 'print("x"*20)']))

    def test_lock(self):
        with weekly.lock(self.state), self.assertRaises(ValueError):
            with weekly.lock(self.state):
                self.fail('second lock acquired')

    @unittest.skipUnless(shutil.which('node'), 'Node 22.19+ required for real analyzer integration')
    def test_full_cli_deterministic_private_and_failure_preservation(self):
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        op = report['current']['operational']
        self.assertEqual(op['overall']['events'], 1)
        self.assertEqual(op['input']['duplicateEventIds'], 1)
        self.assertEqual(op['packages'][0]['routedQueryMs']['median'], 4)
        self.assertEqual(op['packages'][0]['candidateCapHits'], 1)
        self.assertEqual(op['announcements']['newTotal'], 1)
        self.assertEqual(op['announcements']['zeroNewTurns'], 1)
        self.assertNotIn('perChat', op['announcements'])
        self.assertEqual(report['comparison']['qualityStatus'], 'notComparable')
        paths = [self.output / 'weekly-latest.json', self.output / 'weekly-latest.md', self.state / 'last-success.json']
        before = [p.read_bytes() for p in paths]
        for forbidden in ('NEVER-READ', 'session-private', 'Synthetic reviewed evidence', 'UNRELATED_SECRET'):
            self.assertNotIn(forbidden, before[0].decode())
        self.assertEqual(weekly.main(self.args()), 0)
        self.assertEqual(before, [p.read_bytes() for p in paths])
        meta = json.loads(paths[-1].read_text())
        self.assertEqual(meta['sha256']['weekly-latest.json'], hashlib.sha256(before[0]).hexdigest())
        self.journal.write_text('broken')
        self.assertEqual(weekly.main(self.args()), 1)
        self.assertEqual(before, [p.read_bytes() for p in paths])
        self.journal.write_text('')
        self.assertEqual(weekly.main(self.args() + ['--node', '/nonexistent-node']), 1)
        self.assertEqual(before, [p.read_bytes() for p in paths])
        self.labels.write_text(json.dumps({'schemaVersion': 1, 'turns': [label(messageId='missing')]}))
        self.assertEqual(weekly.main(self.args()), 1)
        self.assertEqual(before, [p.read_bytes() for p in paths])

    @unittest.skipUnless(shutil.which('node'), 'Node required')
    def test_empty_journal_missing_labels_and_protocol(self):
        self.journal.write_text('')
        args = self.args()[:-2]
        self.assertEqual(weekly.main(args), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        self.assertEqual(len(report['warnings']), 2)
        self.assertEqual(report['current']['quality']['evaluatedTurns'], 0)
        self.assertIsNone(report['current']['quality']['neededGroupCoveragePercent'])
        self.assertIsNone(report['comparison']['routedEventsDelta'])
        self.labels.write_text(json.dumps({'schemaVersion': 1, 'turns': [label(), label('old')]}))
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        self.assertEqual(report['comparison']['qualityStatus'], 'notComparable')
        document = json.loads(self.labels.read_text())
        document['protocol'] = 'explicit-same-protocol-v1'
        self.labels.write_text(json.dumps(document))
        self.assertEqual(weekly.main(self.args()), 0)
        report = json.loads((self.output / 'weekly-latest.json').read_text())
        self.assertEqual(report['comparison']['qualityStatus'], 'sameExplicitProtocol')
        self.assertEqual(report['comparison']['neededGroupCoverageDeltaPoints'], 0)

    def test_no_network_or_model_entrypoints(self):
        source = Path(weekly.__file__).read_text()
        for forbidden in ('import requests', 'import urllib.request', 'import socket', 'skill_read('):
            self.assertNotIn(forbidden, source)
        self.assertEqual(weekly.LIMITATIONS[-2].count('skill_read'), 1)


if __name__ == '__main__':
    unittest.main()
