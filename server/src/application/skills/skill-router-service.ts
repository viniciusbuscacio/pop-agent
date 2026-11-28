import type { SkillRouteSelector } from '../ports/skill-shadow.js';
import { routingQuery } from '../../domain/skills/routing-query.js';
import type { Skill } from '../../domain/skills/skill.js';
import type { Embedder } from '../ports/embedder.js';
import type { SkillVectorsRepo } from '../ports/skill-vectors-repo.js';
import type { SkillsRepo, SkillArchiveRepo } from '../ports/skills-repo.js';

/**
 * The Skill Router as chat sees it, and the keeper of the skill vector index
 * (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * There is one router: the selector, which runs the vendored skill-router
 * library in its own process. This service used to carry a second selection
 * of its own and fall back to it; that is gone. When the selector cannot
 * answer a turn, the turn announces nothing, and the skills stay reachable
 * through `skills_list` and `skill_read`.
 *
 * The vector index is a separate job that happens to live here. It holds one
 * embedding per skill, of its name + description + whenToUse, and the
 * distiller reads it to tell a new skill from a duplicate. The cache is
 * two-level: a Map for the process, and `vectors` for the disk, so a vector is
 * computed once and outlives the process; a skill whose routing text changed
 * no longer matches its stored signature, so it -- and only it -- is
 * recomputed.
 */
export interface SkillRouterDeps {
  skills: SkillsRepo;
  /** The router. Absent with the scripted engine and in tools: nothing is selected. */
  selector?: SkillRouteSelector;
  archive?: Pick<SkillArchiveRepo, 'archived'>;
  embedder?: Embedder;
  /** Where vectors survive a restart. Without it the cache is per-process. */
  vectors?: SkillVectorsRepo;
}

export class SkillRouterService {
  private readonly cache = new Map<string, { signature: string; vector: Float32Array }>();
  private hydrated = false;

  constructor(private readonly deps: SkillRouterDeps) {}

  /**
   * The skills worth announcing for this message, best first, read together
   * with what the owner said just before it and with texts that name the
   * conversation's subject, such as its title (see {@link routingQuery}).
   *
   * Nothing is counted here. A skill is used when the model opens it, and
   * `skill_read` records that; being offered is not being used.
   */
  async select(message: string, previous: readonly string[] = [], related: readonly string[] = []): Promise<Skill[]> {
    const selector = this.deps.selector;
    let chosen: Skill[] = [];
    if (selector !== undefined) {
      try { chosen = (await selector.select(routingQuery(message, previous, related))) ?? []; } catch { chosen = []; }
    }
    // The index used to be kept current as a side effect of routing every
    // turn. Keep doing that, off the reply path: a cached vault costs no
    // embedding at all.
    void this.indexVault().catch(() => undefined);
    return chosen;
  }

  /**
   * Brings the vector index up to date with the vault, archive included: the
   * archive is never routed, but a skill that was archived must still be
   * recognised as a duplicate when it is distilled again.
   */
  async indexVault(): Promise<void> {
    if (this.deps.embedder === undefined) return;
    await this.skillVectors([...this.deps.skills.all(), ...(this.deps.archive?.archived() ?? [])]);
  }

  /** A vector per skill, computed once and reused until its text changes. */
  private async skillVectors(skills: Skill[]): Promise<(Float32Array | undefined)[]> {
    const embedder = this.deps.embedder;
    if (embedder === undefined) return skills.map(() => undefined);
    this.hydrate(skills);

    const missing: { index: number; text: string }[] = [];
    const result: (Float32Array | undefined)[] = skills.map((skill, index) => {
      const signature = routingText(skill);
      const cached = this.cache.get(skill.slug);
      if (cached !== undefined && cached.signature === signature) return cached.vector;
      missing.push({ index, text: signature });
      return undefined;
    });

    if (missing.length > 0) {
      const vectors = await embedder.embed(missing.map((entry) => entry.text), 'passage').catch(() => []);
      missing.forEach((entry, i) => {
        const vector = vectors[i];
        if (vector === undefined) return;
        const slug = skills[entry.index]!.slug;
        result[entry.index] = vector;
        this.cache.set(slug, { signature: entry.text, vector });
        this.deps.vectors?.save(slug, entry.text, vector);
      });
    }

    return result;
  }

  /**
   * Loads the stored vectors into the process cache, once per process. A vector
   * whose length disagrees with the embedder is dropped rather than compared:
   * the model changed under it, and its numbers no longer mean anything next to
   * the new model's. Same for a vector whose skill is gone -- deleting a skill
   * is a file leaving a folder, so nothing else would ever collect these.
   */
  private hydrate(skills: readonly Skill[]): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const store = this.deps.vectors;
    const embedder = this.deps.embedder;
    if (store === undefined || embedder === undefined) return;

    const live = new Set(skills.map((skill) => skill.slug));
    let dropped = false;
    for (const stored of store.all()) {
      if (!live.has(stored.slug) || stored.vector.length !== embedder.dimension) {
        dropped = true;
        continue;
      }
      this.cache.set(stored.slug, { signature: stored.signature, vector: stored.vector });
    }
    if (dropped) store.keepOnly([...this.cache.keys()]);
  }
}

function routingText(skill: Skill): string {
  return `${skill.name}. ${skill.description}. ${skill.whenToUse}`;
}
