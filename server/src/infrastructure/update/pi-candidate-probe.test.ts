import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

let root: string | undefined;
afterEach(() => { if (root !== undefined) rmSync(root, { recursive: true, force: true }); });

describe('pi candidate behavioral probe', () => {
  it.each(['bundled', 'hoisted'] as const)('runs a token-free tool turn and abort with %s dependencies', async (layout) => {
    root = mkdtempSync(join(tmpdir(), 'pop-pi-probe-test-'));
    const candidateRoot = root;
    const packageSource = join(process.cwd(), 'node_modules', '@earendil-works', 'pi-coding-agent');
    const packageTarget = join(candidateRoot, 'node_modules', '@earendil-works', 'pi-coding-agent');
    mkdirSync(join(candidateRoot, 'node_modules', '@earendil-works'), { recursive: true });
    const packageJson = JSON.parse(readFileSync(join(packageSource, 'package.json'), 'utf8')) as {
      version: string;
      exports: { '.': { import: string } };
    };
    const version = packageJson.version;
    if (layout === 'bundled') {
      symlinkSync(packageSource, packageTarget, 'dir');
    } else {
      // Keep the real SDK behavior, but expose TypeBox only at the candidate root.
      mkdirSync(packageTarget, { recursive: true });
      writeFileSync(join(packageTarget, 'package.json'), JSON.stringify({
        type: 'module', version, exports: { '.': { import: './index.js' } },
      }));
      const sdkEntry = pathToFileURL(join(packageSource, packageJson.exports['.'].import)).href;
      writeFileSync(join(packageTarget, 'index.js'), `export * from ${JSON.stringify(sdkEntry)};\n`);
      const sdkRequire = createRequire(join(packageSource, 'package.json'));
      const typeboxRoot = join(candidateRoot, 'node_modules', 'typebox');
      mkdirSync(typeboxRoot);
      writeFileSync(join(typeboxRoot, 'package.json'), JSON.stringify({
        type: 'module', exports: './index.js',
      }));
      const typeboxEntry = pathToFileURL(sdkRequire.resolve('typebox')).href;
      writeFileSync(join(typeboxRoot, 'index.js'), `export * from ${JSON.stringify(typeboxEntry)};\n`);
    }
    const script = join(process.cwd(), 'server', 'src', 'infrastructure', 'update', 'pi-candidate-probe.ts');

    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        ['--import', 'tsx', script, candidateRoot, version],
        { timeout: 30_000 },
        (error, stdout, stderr) => error === null ? resolve(stdout) : reject(new Error(stderr || error.message)),
      );
    });

    expect(JSON.parse(output)).toEqual({ ok: true, version });
  }, 35_000);
});
