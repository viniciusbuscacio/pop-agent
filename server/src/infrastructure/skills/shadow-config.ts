import { isAbsolute, resolve, sep } from 'node:path';
import { DEFAULT_ACTIVE_LIMIT, DEFAULT_HYBRID_CUT, type HybridCut } from '../../domain/skills/hybrid-cut.js';

export interface ShadowConfig {
  mode: 'shadow' | 'active';
  /** Shadow comparison width: explicit top-k, always filled. */
  k: number;
  /** Active injection ceiling: at most this many relevant skills per turn. */
  limit: number;
  /** Active injection cut: keywords and meaning together. */
  cut: HybridCut;
  model: string;
}

export function shadowConfig(env: NodeJS.ProcessEnv, excludedRoots: readonly string[] = []): ShadowConfig | undefined {
  const mode = env['POP_AGENT_SKILL_ROUTER_MODE'] ?? 'off';
  if (mode === 'off') return undefined;
  if (mode !== 'shadow' && mode !== 'active') throw new Error('invalid-shadow-config');
  const k = bounded(env['POP_AGENT_SKILL_ROUTER_K'] ?? '20', 100);
  // Injected bodies are prompt the model pays for on every turn, so the active
  // ceiling is its own, much smaller number than the comparison width.
  const limit = bounded(env['POP_AGENT_SKILL_ROUTER_ACTIVE_LIMIT'] ?? String(DEFAULT_ACTIVE_LIMIT), 20);
  const cut: HybridCut = {
    keywordStrong: decimal(env['POP_AGENT_SKILL_ROUTER_ACTIVE_KEYWORD_STRONG'], DEFAULT_HYBRID_CUT.keywordStrong, 0, 1_000),
    keywordMin: decimal(env['POP_AGENT_SKILL_ROUTER_ACTIVE_KEYWORD_MIN'], DEFAULT_HYBRID_CUT.keywordMin, 0, 1_000),
    semanticZ: decimal(env['POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_Z'], DEFAULT_HYBRID_CUT.semanticZ, -10, 10),
  };
  // `off` removes the leg; a number replaces its bar. Unset keeps the default leg.
  const aloneSimilarity = env['POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_ALONE_SIMILARITY'];
  if (aloneSimilarity !== 'off') {
    cut.semanticAlone = {
      similarity: decimal(aloneSimilarity, DEFAULT_HYBRID_CUT.semanticAlone?.similarity ?? 0.25, -1, 1),
      z: decimal(env['POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_ALONE_Z'], DEFAULT_HYBRID_CUT.semanticAlone?.z ?? 2, 0, 10),
    };
  }
  // The single-keyword bar above the strong one would make the strong one unreachable noise.
  if (cut.keywordMin > cut.keywordStrong) throw new Error('invalid-shadow-config');
  const model = env['POP_AGENT_SKILL_ROUTER_MODEL_CACHE'];
  if (!model || !isAbsolute(model)) throw new Error('invalid-shadow-config');
  const canonical = resolve(model);
  for (const root of excludedRoots.map((path) => resolve(path))) {
    if (canonical === root || canonical.startsWith(`${root}${sep}`) || root.startsWith(`${canonical}${sep}`)) throw new Error('invalid-shadow-config');
  }
  return { mode, k, limit, cut, model: canonical };
}

function bounded(value: string, maximum: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < 1 || number > maximum) throw new Error('invalid-shadow-config');
  return number;
}

function decimal(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!/^-?\d+(\.\d+)?$/.test(value) || !Number.isFinite(number) || number < minimum || number > maximum) throw new Error('invalid-shadow-config');
  return number;
}
