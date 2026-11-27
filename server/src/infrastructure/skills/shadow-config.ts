import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_ACTIVE_LIMIT, DEFAULT_HYBRID_CUT, type HybridCut } from '../../domain/skills/hybrid-cut.js';
import { SHADOW_MODEL_DIRECTORY } from './shadow-identity.js';

/**
 * The Skill Router's configuration (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * There is nothing for an operator to set. The router used to be opt-in
 * through service environment variables, with its cut and limit as more of
 * them and its model placed by hand; an installation that did none of that
 * ran a different router. Now the model ships in `vendor/static128-model`,
 * the router is on wherever the real engine runs, and the cut and limit are
 * the calibrated defaults in the domain. A cut that needs changing is a
 * change to the product, made where its measurements are written down.
 */
export interface RouterConfig {
  /** The most skills one turn announces. */
  limit: number;
  /** Keywords and meaning together; see the domain's hybrid cut. */
  cut: HybridCut;
  /** The bundled model cache: `<model>/<revision>/<backend>/` beneath it. */
  model: string;
}

/** The directory, inside a checkout, that holds the verified static128 bundle. */
export const BUNDLED_MODEL = 'vendor/static128-model';

/**
 * `undefined` when this checkout carries no model bundle -- a partial copy, or
 * a tree older than the bundle. The router then stays off and says so once;
 * chat is unaffected. The library still verifies every file's size and
 * SHA-256 before using it.
 */
export function routerConfig(checkout: string): RouterConfig | undefined {
  const model = resolve(checkout, BUNDLED_MODEL);
  if (!existsSync(join(model, SHADOW_MODEL_DIRECTORY, 'table.i8'))) return undefined;
  return { limit: DEFAULT_ACTIVE_LIMIT, cut: DEFAULT_HYBRID_CUT, model };
}
