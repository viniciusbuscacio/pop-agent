import { isAbsolute, resolve, sep } from 'node:path';
export function shadowConfig(env: NodeJS.ProcessEnv, excludedRoots: readonly string[] = []): { mode: 'shadow'; k: number; model: string } | undefined {
  const mode = env['POP_AGENT_SKILL_ROUTER_MODE'] ?? 'off';
  if (mode === 'off') return undefined;
  if (mode !== 'shadow') throw new Error('invalid-shadow-config');
  const value = env['POP_AGENT_SKILL_ROUTER_K'] ?? '20';
  const k = Number(value);
  const model = env['POP_AGENT_SKILL_ROUTER_MODEL_CACHE'];
  if (!/^\d+$/.test(value) || !Number.isInteger(k) || k < 1 || k > 100 || !model || !isAbsolute(model)) throw new Error('invalid-shadow-config');
  const canonical = resolve(model);
  for (const root of excludedRoots.map((path) => resolve(path))) {
    if (canonical === root || canonical.startsWith(`${root}${sep}`) || root.startsWith(`${canonical}${sep}`)) throw new Error('invalid-shadow-config');
  }
  return { mode, k, model: canonical };
}
