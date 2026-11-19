import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { RUNTIME_PATHS } from './server-runtime.js';
import { SHADOW_IDENTITY, SHADOW_MODEL_DIRECTORY } from '../server/src/infrastructure/skills/shadow-identity.js';

it('ships the exact licensed independent tarball with lock integrity and runtime inclusion', () => {
  const root = resolve(import.meta.dirname, '..');
  const manifest = JSON.parse(readFileSync(resolve(root, 'vendor/skill-router-manifest.json'), 'utf8'));
  const bytes = readFileSync(resolve(root, 'vendor', manifest.file));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(manifest.sha256);
  expect(`sha512-${createHash('sha512').update(bytes).digest('base64')}`).toBe(manifest.integrity);
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
  expect(lock.packages['node_modules/@viniciusbuscacio/skill-router'].integrity).toBe(manifest.integrity);
  const entries = execFileSync('tar', ['-tzf', resolve(root, 'vendor', manifest.file)], { encoding: 'utf8' });
  expect(entries).toContain('package/LICENSE');
  expect(entries).toContain('package/dist/index.js');
  expect(entries).not.toMatch(/package\/(?:eval|scripts|models|cache)\//);
  expect(RUNTIME_PATHS).toContain('vendor');
  expect(SHADOW_IDENTITY).toEqual({ packageVersion: manifest.version, packageSha256: manifest.sha256, modelFingerprint: manifest.modelFingerprint });
  expect(SHADOW_MODEL_DIRECTORY).toBe(`${manifest.model.model}/${manifest.model.revision}/${manifest.model.backend}`);
  // Test-only package-internal inspection: the runtime adapter uses only the public API.
  const model = resolve(root, 'node_modules/@viniciusbuscacio/skill-router/dist/model.js');
  const fingerprint = execFileSync(process.execPath, ['--input-type=module', '-e', `import { MODEL_FINGERPRINT } from ${JSON.stringify(model)}; process.stdout.write(MODEL_FINGERPRINT);`], { encoding: 'utf8' });
  expect(JSON.parse(fingerprint)).toEqual(manifest.model);
  expect(createHash('sha256').update(fingerprint).digest('hex')).toBe(manifest.modelFingerprint);
  const pkg = JSON.parse(readFileSync(resolve(root, 'node_modules/@viniciusbuscacio/skill-router/package.json'), 'utf8'));
  expect(pkg.dependencies).toEqual({ '@huggingface/tokenizers': '0.2.0', chokidar: '4.0.3', yaml: '2.8.3' });
});
