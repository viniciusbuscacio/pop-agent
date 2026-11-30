import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeStream, latency, LIMITS, SkillRouterLogReport } from './skill-router-log-report.js';

const sha = 'a'.repeat(64);
function event(overrides: Record<string, unknown> = {}) {
  return { packageVersion: '0.1.0-dev.2', packageSha256: sha, status: 'routed', mode: 'active', revision: 'revision-a',
    eventId: 'event-1', comparisonId: 'turn-1', k: 2, queryMs: 10, candidateCount: 2,
    candidateSlugs: ['web-research', 'git'], historyCount: 3, relatedCount: 1, ...overrides };
}
function line(value: unknown, timestamp = '1700000000000001', archived = false): string {
  const message = typeof value === 'string' ? value : `pop skill shadow: ${JSON.stringify(value)}`;
  return JSON.stringify(archived ? { message, timestampUs: timestamp, pid: 123 } : { MESSAGE: message, __REALTIME_TIMESTAMP: timestamp, _PID: '123' });
}
function report(lines: string[]) {
  const analyzer = new SkillRouterLogReport();
  for (const value of lines) analyzer.addLine(value);
  return analyzer.report();
}

describe('Skill Router log report (synthetic data only)', () => {
  it('keeps unique events but counts one failed attempt for query-error plus wait-timeout', () => {
    const error = event({ status: 'query-error', fallback: 'none', eventId: 'error' });
    const timeout = event({ status: 'wait-timeout', eventId: 'timeout' });
    const result = report([line(error), line(error, undefined, true), line(timeout), line(timeout),
      line(event({ status: 'query-error', eventId: 'error-2', comparisonId: 'turn-2' })),
      line(event({ status: 'query-error', eventId: undefined, comparisonId: undefined })),
      line(event({ status: 'query-error', eventId: undefined, comparisonId: undefined }))]);
    expect(result.input).toMatchObject({ routerEventLines: 7, duplicateEventIds: 2 });
    expect(result.overall).toMatchObject({ events: 5, failureEvents: 5, distinctFailedAttemptsWithId: 2,
      unidentifiedFailureEvents: 2, missingEventId: 2, missingComparisonId: 2,
      statusCounts: { 'query-error': 4, 'wait-timeout': 1 }, routedQueryMs: { n: 0 } });
  });

  it('aggregates routed metrics by exact package pair, revisions, and envelope time', () => {
    const result = report([
      line(event(), '1700000000000003'),
      line(event({ eventId: 'e2', comparisonId: 't2', queryMs: 20, candidateCount: 0, candidateSlugs: [], historyCount: 0, relatedCount: 0 }), '1700000000000001', true),
      line(event({ eventId: 'e3', comparisonId: 't3', packageSha256: 'b'.repeat(64), revision: 'revision-b', queryMs: 30 }), '1700000000000004'),
      line(event({ eventId: 'e4', comparisonId: 't4', packageVersion: '0.1.0-dev.3', revision: undefined, queryMs: 40, k: undefined, historyCount: undefined, relatedCount: undefined }), '1700000000000002'),
    ]);
    expect(result.packages).toHaveLength(3);
    expect(result.packages[0]).toMatchObject({ events: 2, routedQueryMs: { n: 2, median: 15, p95: 20, max: 20 } });
    expect(result.overall).toMatchObject({ events: 4, diagnosticRevisionCounts: { 'revision-a': 2, 'revision-b': 1 }, missingRevision: 1,
      candidateCountDistribution: { '0': 1, '2': 3 }, candidateCapHits: 2, emptySelections: 1, routedMissingCap: 1,
      historyCountDistribution: { '0': 1, '3': 2 }, relatedCountDistribution: { '0': 1, '1': 2 },
      routedMissingHistoryCount: 1, routedMissingRelatedCount: 1, selectedSlugFrequencies: { 'web-research': 3, git: 3 } });
    expect(result.timeWindow).toEqual({ firstTimestampUs: '1700000000000001', lastTimestampUs: '1700000000000004', missingTimestamps: 0 });
  });

  it('classifies historical shadow shapes without treating comparison IDs or fallback as failure evidence', () => {
    // Synthetic shapes from the historical shadow emitter, not owner logs.
    const base = { packageVersion: 'historical', packageSha256: sha, mode: 'shadow', k: 5,
      timestamp: '2026-11-01T00:00:00Z', revision: 'synthetic-revision' };
    const result = report([
      line({ ...base, status: 'compared', eventId: 'compared', comparisonId: 'comparison-1',
        eligible: 4, legacyCount: 1, candidateCount: 1, legacySlugs: ['git'], candidateSlugs: ['git'],
        overlap: 1, intersectionSlugs: ['git'], legacyOnlySlugs: [], candidateOnlySlugs: [], queryMs: 12 }),
      line({ ...base, status: 'notready', reason: 'notready', eventId: 'notready', comparisonId: 'comparison-2' }),
      line({ ...base, status: 'query-error', reason: 'query-error', eventId: 'error', comparisonId: 'comparison-3' }),
      line({ ...base, status: 'future-status', eventId: 'future', comparisonId: 'comparison-4', fallback: 'none' }),
    ]);
    expect(result.overall).toMatchObject({ failureEvents: 1, distinctFailedAttemptsWithId: 1,
      statusClassCounts: { success: 1, failure: 1, 'not-executed': 1, unknown: 1 },
      statusCounts: { compared: 1, notready: 1, 'query-error': 1, 'future-status': 1 },
      modeCounts: { shadow: 4, active: 0, unknown: 0 } });
    expect(result.packageModes[0]).toMatchObject({ mode: 'shadow', routedQueryMs: { n: 0 } });
    expect(result.latestActiveObservation).toBeNull();
  });

  it('separates explicit modes and chooses the latest timestamp-known active observation, not version order', () => {
    const result = report([
      line(event({ packageVersion: 'z-old' }), '100'),
      line(event({ packageVersion: 'a-new', eventId: 'new' }), '200'),
      line(event({ packageVersion: 'shadow', mode: 'shadow', eventId: 'shadow' }), '300'),
      line(event({ packageVersion: 'unknown', mode: undefined, eventId: 'missing-mode' }), '400'),
      line(event({ mode: 'future', eventId: 'unknown-mode' }), '500'),
      JSON.stringify({ MESSAGE: `pop skill shadow: ${JSON.stringify(event({ eventId: 'no-time', packageVersion: 'no-time' }))}` }),
    ]);
    expect(result.overall.modeCounts).toEqual({ active: 3, shadow: 1, unknown: 2 });
    expect(result.latestActiveObservation).toEqual({ packageVersion: 'a-new', packageSha256: sha, mode: 'active', timestampUs: '200' });
    const missing = report([line(event({ packageVersion: undefined, packageSha256: undefined }))]);
    expect(missing.packageModes[0]).toMatchObject({ packageVersion: null, packageSha256: null, mode: 'active' });
    expect(missing.input.malformedRouterLines).toBe(0);
    const mixed = report([line(event()), line(event({ mode: 'shadow', eventId: 's' }))]);
    expect(mixed.packages).toHaveLength(1);
    expect(mixed.packageModes).toHaveLength(2);
  });

  it('uses arithmetic median and nearest-rank p95, including small n and empty input', () => {
    expect(latency([])).toEqual({ n: 0, median: null, p95: null, max: null });
    expect(latency([7])).toEqual({ n: 1, median: 7, p95: 7, max: 7 });
    expect(latency([10, 1])).toEqual({ n: 2, median: 5.5, p95: 10, max: 10 });
    expect(latency([9, 1, 4])).toEqual({ n: 3, median: 4, p95: 9, max: 9 });
    expect(latency(Array.from({ length: 20 }, (_, i) => i + 1))).toMatchObject({ p95: 19 });
    const result = report([]);
    expect(result.overall.events).toBe(0);
    expect(result.packages).toEqual([]);
    expect(result.announcements.turns).toBe(0);
    expect(result.timeWindow.firstTimestampUs).toBeNull();
  });

  it('keeps announcements standalone, including zero-new turns and repeated lines without IDs', () => {
    const result = report([line(event()), line('pop skills announced: chat=chat-a routed=2 new=1 git'),
      line('pop skills announced: chat=chat-a routed=2 new=0'), line('pop skills announced: chat=chat-b routed=0 new=0'),
      line('pop skills announced: chat=chat-b routed=0 new=0', undefined, true)]);
    expect(result.overall.events).toBe(1);
    expect(result.announcements).toMatchObject({ joinedToRouterEvents: false, turns: 4, routedTotal: 4, newTotal: 1, zeroNewTurns: 3,
      perChat: { 'chat-a': { turns: 2, routedTotal: 4, newTotal: 1, zeroNewTurns: 1 }, 'chat-b': { turns: 2, zeroNewTurns: 2 } } });
  });

  it('classifies lifecycle failures explicitly without inventing distinct attempts', () => {
    const result = report([line(event({ status: 'ready', comparisonId: undefined })),
      line(event({ status: 'init-error', comparisonId: undefined, eventId: 'init' })),
      line(event({ status: 'stale', comparisonId: undefined, eventId: 'stale', fallback: 'none' }))]);
    expect(result.overall).toMatchObject({ events: 3, failureEvents: 1, unidentifiedFailureEvents: 1, distinctFailedAttemptsWithId: 0, missingComparisonId: 3, statusClassCounts: { success: 1, failure: 1, 'not-executed': 1, unknown: 0 } });
  });

  it('counts malformed router lines without echoing their contents and ignores unrelated logs', () => {
    const bad = [
      line('pop skill shadow: not-json'), line('pop skill shadow: []'), line(event({ candidateCount: -1 })),
      line(event({ candidateCount: 1 })), line(event({ candidateSlugs: ['git', 'git'] })), line(event({ queryMs: '10' })),
      line(event({ packageSha256: 'bad' })), line(event({ k: 1 })), line(event({ eventId: '' })),
      line(event(), 'not-a-timestamp'), line(event(), '999999999999999999999999'),
      '{"MESSAGE":"pop skill shadow: broken', line('pop skills announced: chat=x routed=1 new=2 git web'),
      line('pop skills announced: chat=x routed=1 new=1'), line('pop skills announced: chat=x routed=0 new=0 extra'),
      line('pop skills announced: chat=x routed=-1 new=0'), line('pop skills announced: chat=x routed=1 new=1 invalid_slug'),
    ];
    const result = report([...bad, line('ordinary log'), 'invalid unrelated json', '{}']);
    expect(result.input).toMatchObject({ malformedRouterLines: bad.length, ignoredLines: 3, routerEventLines: 0, announcementLines: 0 });
    expect(JSON.stringify(result)).not.toContain('broken');
  });

  it('flags missing time and safely handles dictionary keys', () => {
    const result = report([JSON.stringify({ message: `pop skill shadow: ${JSON.stringify(event({ revision: '__proto__' }))}` }),
      line('pop skills announced: chat=__proto__ routed=0 new=0')]);
    expect(result.overall.timeWindow.missingTimestamps).toBe(1);
    expect(result.overall.diagnosticRevisionCounts['__proto__']).toBe(1);
    expect(result.announcements.perChat['__proto__']?.turns).toBe(1);
  });

  it('streams split UTF-8, CRLF and final unterminated lines with bounded input', async () => {
    const input = Buffer.from(`${line(event({ revision: 'révision' }))}\r\n${line('pop skills announced: chat=x routed=0 new=0')}`);
    async function* chunks() { for (const byte of input) yield Buffer.from([byte]); }
    const result = await analyzeStream(chunks());
    expect(result.overall.events).toBe(1);
    expect(result.announcements.turns).toBe(1);
    async function* tooLarge() { yield Buffer.alloc(LIMITS.lineBytes + 1, 32); }
    await expect(analyzeStream(tooLarge())).rejects.toThrow('Line limit exceeded');
    expect(() => new SkillRouterLogReport().addLine(' '.repeat(LIMITS.lineBytes + 1))).toThrow('Input limit exceeded');
  });

  it('runs when the CLI path contains a symlink, as the owner Files folder does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'router-report-test-'));
    try {
      const link = join(dir, 'report.ts');
      symlinkSync(resolve('tools/skill-router-log-report.ts'), link);
      const child = spawnSync(process.execPath, [link], { input: line(event()), encoding: 'utf8' });
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout).overall.events).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('runs the offline CLI and rejects unsupported arguments without reading files', () => {
    const child = spawnSync(process.execPath, ['tools/skill-router-log-report.ts'], { input: line(event()), encoding: 'utf8' });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout).overall.events).toBe(1);
    const invalid = spawnSync(process.execPath, ['tools/skill-router-log-report.ts', '--database'], { encoding: 'utf8' });
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe('');
  });
});
