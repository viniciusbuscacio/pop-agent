import { join } from 'node:path';
import { createSkillRouter, SkillRouterError, type SkillRouter } from '@viniciusbuscacio/skill-router';
import type { ShadowSnapshot } from '../../application/ports/skill-shadow.js';
import { prepareProjection } from './shadow-projection.js';

// Dedicated fork: no provider credentials inherited, no library text on stdout/stderr.
// The static model's verified bundle is required; downloads are explicitly disabled.
process.umask(0o077);
let router: SkillRouter | undefined;
let mapping = new Map<string, string>();
let busy = false;
function send(message: object): void {
  try { if (process.connected) process.send?.(message, () => undefined); } catch { /* Parent already closed. */ }
}
process.on('message', (message: { id: number; type: string; snapshot?: ShadowSnapshot; root?: string; model?: string; vault?: string; prompt?: string; k?: number; strategy?: string }) => {
  if (busy) { send({ id: message.id, ok: false }); return; }
  busy = true;
  void (async () => {
    if (message.type === 'init' && message.snapshot && message.root && message.model && !router) {
      const projection = await prepareProjection(message.root, message.model, message.snapshot, message.vault);
      mapping = new Map([...projection.mapping].map(([name, slug]) => [join(projection.directory, name, 'SKILL.md'), slug]));
      router = await createSkillRouter({ skillsDirectory: projection.directory, cache: { directory: projection.cache }, watch: false, model: { allowDownloads: false, cacheDirectory: message.model } });
      send({ id: message.id, ok: true });
    } else if (message.type === 'query' && router && typeof message.prompt === 'string' && Number.isInteger(message.k)) {
      const result = await router.route({ prompt: message.prompt, strategy: { type: message.strategy === 'relevant-top-k' ? 'relevant-top-k' : 'top-k', limit: message.k! }, output: 'paths' });
      if (!result.ok) { send({ id: message.id, ok: false, code: result.error.code === 'MODEL_UNAVAILABLE' ? 'model-unavailable' : 'candidate-unavailable' }); return; }
      const slugs = result.results.map((path) => mapping.get(path));
      if (slugs.some((slug) => !slug)) throw new Error('mapping');
      send({ id: message.id, ok: true, slugs, warnings: result.warnings.length });
    } else if (message.type === 'close') {
      await router?.close();
      router = undefined;
      send({ id: message.id, ok: true });
      process.disconnect();
    } else send({ id: message.id, ok: false });
  })().catch((error: unknown) => { send({ id: message.id, ok: false, code: error instanceof SkillRouterError && error.code === 'MODEL_UNAVAILABLE' ? 'model-unavailable' : error instanceof Error && ['invalidprojection', 'model-unavailable', 'mapping'].includes(error.message) ? error.message : 'candidate-unavailable' }); }).finally(() => { busy = false; });
});
// Parent death must not leave inference detached.
process.on('disconnect', () => process.exit(0));
