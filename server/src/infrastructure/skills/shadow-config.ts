import { isAbsolute, resolve, sep } from 'node:path';

export interface ShadowConfig {
  mode: 'shadow' | 'active';
  /** Shadow comparison width: explicit top-k, always filled. */
  k: number;
  /** Active injection ceiling: at most this many relevant skills per turn. */
  limit: number;
  model: string;
}

export function shadowConfig(env: NodeJS.ProcessEnv, excludedRoots: readonly string[] = []): ShadowConfig | undefined {
  const mode = env['POP_AGENT_SKILL_ROUTER_MODE'] ?? 'off';
  if (mode === 'off') return undefined;
  if (mode !== 'shadow' && mode !== 'active') throw new Error('invalid-shadow-config');
  const k = bounded(env['POP_AGENT_SKILL_ROUTER_K'] ?? '20', 100);
  // Injected bodies are prompt the model pays for on every turn, so the active
  // ceiling is its own, much smaller number than the comparison width.
  const limit = bounded(env['POP_AGENT_SKILL_ROUTER_ACTIVE_LIMIT'] ?? '5', 20);
  const model = env['POP_AGENT_SKILL_ROUTER_MODEL_CACHE'];
  if (!model || !isAbsolute(model)) throw new Error('invalid-shadow-config');
  const canonical = resolve(model);
  for (const root of excludedRoots.map((path) => resolve(path))) {
    if (canonical === root || canonical.startsWith(`${root}${sep}`) || root.startsWith(`${canonical}${sep}`)) throw new Error('invalid-shadow-config');
  }
  return { mode, k, limit, model: canonical };
}

function bounded(value: string, maximum: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < 1 || number > maximum) throw new Error('invalid-shadow-config');
  return number;
}
