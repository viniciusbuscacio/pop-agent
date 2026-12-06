import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { piAiRoot } from '../infrastructure/update/pi-runtime-protections.js';

/** Minimal package graph with the real reviewed provider sources, not a mocked verifier. */
export function writePiProtectionFixture(packageRoot: string, options: { patched?: boolean; hoisted?: boolean } = {}): void {
  const installed = piAiRoot(join(process.cwd(), 'node_modules', '@earendil-works', 'pi-coding-agent'));
  const target = options.hoisted
    ? join(packageRoot, '..', 'pi-ai')
    : join(packageRoot, 'node_modules', '@earendil-works', 'pi-ai');
  mkdirSync(join(target, 'dist'), { recursive: true });
  writeFileSync(join(target, 'package.json'), JSON.stringify({ type: 'module', exports: { '.': './dist/index.js' } }));
  writeFileSync(join(target, 'dist', 'index.js'), 'export {};\n');
  const patch = readFileSync(join(process.cwd(), 'patches', '@earendil-works+pi-ai+1.8.0.patch'), 'utf8');
  for (const relative of ['auth/oauth/github-copilot.js', 'api/openai-codex-responses.js']) {
    let source = readFileSync(join(installed, 'dist', relative), 'utf8');
    if (options.patched !== true) {
      // Reverse the checked-in patch to exercise actual upstream -> protected bytes.
      const section = patch.split('diff --git ').find(part => part.startsWith(`a/node_modules/@earendil-works/pi-ai/dist/${relative} `));
      if (section === undefined) throw new Error('Missing pi patch fixture');
      for (const hunk of section.split(/^@@.*@@.*\n/m).slice(1)) {
        const lines = hunk.split('\n').filter(line => /^[ +-]/.test(line));
        const after = lines.filter(line => line[0] !== '-').map(line => line.slice(1)).join('\n') + '\n';
        const before = lines.filter(line => line[0] !== '+').map(line => line.slice(1)).join('\n') + '\n';
        if (!source.includes(after)) throw new Error('Installed pi patch differs from fixture');
        source = source.replace(after, before);
      }
    }
    const path = join(target, 'dist', relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
}
