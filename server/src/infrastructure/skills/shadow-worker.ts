import { join } from 'node:path';
import { createSkillRouter, SkillRouterError, type SkillRouter } from '@viniciusbuscacio/skill-router';
import type { CandidatePolicy, ShadowSnapshot } from '../../application/ports/skill-shadow.js';
import { passesHybridCut, type HybridCut } from '../../domain/skills/hybrid-cut.js';
import { prepareProjection } from './shadow-projection.js';

// Dedicated fork: no provider credentials inherited, no library text on stdout/stderr.
// The static model's verified bundle is required; downloads are explicitly disabled.
process.umask(0o077);
let router: SkillRouter | undefined;
let mapping = new Map<string, string>();
let busy = false;
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
function send(message: object): void {
  try { if (process.connected) process.send?.(message, () => undefined); } catch { /* Parent already closed. */ }
}
process.on('message', (message: { id: number; type: string; snapshot?: ShadowSnapshot; root?: string; model?: string; vault?: string; cut?: HybridCut; prompt?: string; history?: string[]; related?: string[]; k?: number; policy?: CandidatePolicy; texts?: string[] }) => {
  if (busy) { send({ id: message.id, ok: false }); return; }
  busy = true;
  void (async () => {
    if (message.type === 'init' && message.snapshot && message.root && message.model && !router) {
      const projection = await prepareProjection(message.root, message.model, message.snapshot, message.vault);
      mapping = new Map([...projection.mapping].map(([name, slug]) => [join(projection.directory, name, 'SKILL.md'), slug]));
      // The library decides which candidates are "relevant" before Pop's cut sees
      // any of them, so its gates are opened exactly as far as that cut can
      // reach: the lower keyword bar, and the meaning-alone bars when that leg
      // is on. Left at their defaults, a candidate with no shared keyword could
      // never arrive to be judged.
      const cut = message.cut;
      const thresholds = cut === undefined ? undefined : {
        lexical: Math.min(cut.keywordStrong, cut.keywordMin),
        ...(cut.semanticAlone === undefined ? {} : { semantic: cut.semanticAlone.similarity, z: cut.semanticAlone.z }),
      };
      router = await createSkillRouter({ skillsDirectory: projection.directory, cache: { directory: projection.cache }, watch: false, model: { allowDownloads: false, cacheDirectory: message.model }, ...(thresholds === undefined ? {} : { thresholds }) });
      send({ id: message.id, ok: true });
    } else if (message.type === 'query' && router && typeof message.prompt === 'string' && Number.isInteger(message.k)) {
      const hybrid = message.policy?.type === 'hybrid' ? message.policy.cut : undefined;
      // Hybrid asks the library for everything it considers relevant -- which also
      // applies its rule that a purely social message selects nothing -- and then
      // applies Pop's cut to each candidate's own signals before the limit.
      const result = hybrid === undefined
        ? await router.route({ prompt: message.prompt, strategy: { type: 'top-k', limit: message.k! }, output: 'paths' })
        // The library weighs the conversation itself: the message ten, each
        // earlier one a point less, the message also searched alone, and each
        // related text on its own, interleaved.
        : await router.route({ prompt: message.prompt, history: strings(message.history), related: strings(message.related), strategy: { type: 'relevant' }, output: 'paths', diagnostics: true });
      if (!result.ok) { send({ id: message.id, ok: false, code: result.error.code === 'MODEL_UNAVAILABLE' ? 'model-unavailable' : 'candidate-unavailable' }); return; }
      let paths = result.results;
      if (hybrid !== undefined) {
        const signals = new Map((result.diagnostics ?? []).map((entry) => [entry.path, entry]));
        if (paths.some((path) => !signals.has(path))) throw new Error('mapping');
        paths = paths.filter((path) => passesHybridCut(signals.get(path)!, hybrid)).slice(0, message.k!);
      }
      const slugs = paths.map((path) => mapping.get(path));
      if (slugs.some((slug) => !slug)) throw new Error('mapping');
      send({ id: message.id, ok: true, slugs, warnings: result.warnings.length });
    } else if (message.type === 'embed' && router && Array.isArray(message.texts)) {
      // The same model the router ranks with, for comparing texts with each
      // other; a host that recognises duplicate skills needs no second model.
      send({ id: message.id, ok: true, vectors: await router.embed(strings(message.texts)) });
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
