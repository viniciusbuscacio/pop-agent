import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writePiProtectionFixture } from '../../testing/pi-runtime-fixture.js';
import { piAiRoot, protectPiRuntime } from './pi-runtime-protections.js';

let root: string | undefined;
afterEach(() => { if (root !== undefined) rmSync(root, { recursive: true, force: true }); });

function fixture(hoisted = false): string {
  root = mkdtempSync(join(tmpdir(), 'pop-pi-protection-'));
  const packageRoot = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent');
  mkdirSync(packageRoot, { recursive: true });
  writePiProtectionFixture(packageRoot, { hoisted });
  return packageRoot;
}

describe('pi runtime protections', () => {
  it.each([false, true])('patches only reviewed sources and verifies idempotently (hoisted=%s)', hoisted => {
    const packageRoot = fixture(hoisted);
    expect(() => protectPiRuntime(packageRoot)).toThrow(/protection verification/);
    protectPiRuntime(packageRoot, true);
    protectPiRuntime(packageRoot);
    protectPiRuntime(packageRoot, true);
  });

  it('rejects unknown source even when the expected marker strings remain present', () => {
    const packageRoot = fixture();
    protectPiRuntime(packageRoot, true);
    const path = join(piAiRoot(packageRoot), 'dist', 'auth', 'oauth', 'github-copilot.js');
    writeFileSync(path, readFileSync(path, 'utf8') + '\n// unreviewed modification\n');
    expect(() => protectPiRuntime(packageRoot, true)).toThrow(/protection verification/);
  });
});
