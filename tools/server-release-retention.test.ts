import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planRetention, pruneServerReleases } from './server-release-retention.ts';

const generation = (version: string, at: number, architecture = 'amd64'): string => `${version}-${architecture}-${String(at)}`;
const archive = (version: string, architecture = 'amd64'): string =>
  `${'a'.repeat(64)}-pop-agent-${version}-linux-${architecture}.tar.gz`;

const OLDEST = generation('0.2.105', 1789227879575);
const OLDER = generation('0.2.106', 1789229341592);
const PREVIOUS = generation('0.3.0', 1789245159532);
const ACTIVE = generation('0.3.4', 1795093039460);

describe('planRetention', () => {
  it('keeps the active generation and the two newest before it', () => {
    const plan = planRetention([OLDER, ACTIVE, OLDEST, PREVIOUS], [], [ACTIVE]);
    expect(plan.generations).toEqual([OLDEST]);
  });

  it('orders by activation time, not by version or name', () => {
    // A reinstall of an older version is newer than the release it replaced.
    const reinstalled = generation('0.2.9', 1795093039999);
    const plan = planRetention([OLDEST, OLDER, PREVIOUS, ACTIVE, reinstalled], [], [reinstalled], 2);
    expect(plan.generations).toEqual([OLDEST, OLDER, PREVIOUS]);
  });

  it('never removes a protected generation, however old', () => {
    const plan = planRetention([OLDEST, OLDER, PREVIOUS, ACTIVE], [], [ACTIVE, OLDEST]);
    expect(plan.generations).toEqual([OLDER]);
  });

  it('keeps every protected generation even past the limit', () => {
    const plan = planRetention([OLDEST, OLDER, PREVIOUS, ACTIVE], [], [OLDEST, OLDER, PREVIOUS, ACTIVE], 1);
    expect(plan.generations).toEqual([]);
  });

  it('leaves alone whatever the installer did not name', () => {
    const plan = planRetention(
      ['local-loop-card-df25eb2', 'downloads', '.install-abc', '0.3.4-amd64', 'backup-0.3.0-amd64-1789245159532', OLDEST, OLDER, PREVIOUS, ACTIVE],
      ['notes.txt', 'pop-agent-0.2.105-linux-amd64.tar.gz'],
      [ACTIVE],
    );
    expect(plan.generations).toEqual([OLDEST]);
    expect(plan.archives).toEqual([]);
  });

  it('drops a cached archive only when no surviving generation uses it', () => {
    const plan = planRetention(
      [OLDEST, OLDER, PREVIOUS, ACTIVE],
      [archive('0.2.105'), archive('0.2.106'), archive('0.3.0'), archive('0.3.4'), archive('0.3.4', 'arm64')],
      [ACTIVE],
    );
    expect(plan.archives).toEqual([archive('0.2.105'), archive('0.3.4', 'arm64')]);
  });

  it('removes nothing while there are no more generations than the limit', () => {
    expect(planRetention([PREVIOUS, ACTIVE], [archive('0.3.0'), archive('0.3.4')], [ACTIVE])).toEqual({ generations: [], archives: [] });
  });
});

describe('pruneServerReleases', () => {
  let base: string | undefined;
  afterEach(() => {
    if (base !== undefined) rmSync(base, { recursive: true, force: true });
    base = undefined;
  });

  it('deletes old generations and their archives and nothing else', () => {
    base = mkdtempSync(join(tmpdir(), 'pop-retention-'));
    const root = base;
    for (const name of [OLDEST, OLDER, PREVIOUS, ACTIVE, 'local-test-build', 'downloads']) mkdirSync(join(root, name));
    writeFileSync(join(root, OLDEST, 'server.js'), 'old');
    for (const version of ['0.2.105', '0.2.106', '0.3.0', '0.3.4']) writeFileSync(join(root, 'downloads', archive(version)), version);
    // A link that merely looks like a generation is neither followed nor removed.
    const outside = mkdtempSync(join(tmpdir(), 'pop-retention-outside-'));
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    const link = generation('0.1.0', 1700000000000);
    symlinkSync(outside, join(root, link));

    try {
      const result = pruneServerReleases(root, [join(root, ACTIVE), undefined, '/elsewhere/0.2.105-amd64-1789227879575']);

      expect(result.failed).toEqual([]);
      expect(result.removed.sort()).toEqual([OLDEST, `downloads/${archive('0.2.105')}`].sort());
      expect(existsSync(join(root, OLDEST))).toBe(false);
      for (const name of [OLDER, PREVIOUS, ACTIVE, 'local-test-build', link]) expect(existsSync(join(root, name))).toBe(true);
      expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
      expect(existsSync(join(root, 'downloads', archive('0.3.4')))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('does nothing when the directory is missing', () => {
    expect(pruneServerReleases(join(tmpdir(), 'pop-retention-does-not-exist'), [])).toEqual({ removed: [], failed: [] });
  });
});
