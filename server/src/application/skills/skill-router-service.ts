import type { SkillRouteComparison, SkillRouteSelector } from '../ports/skill-shadow.js';
import { routingQuery } from '../../domain/skills/routing-query.js';
import { selectSkills } from '../../domain/skills/skill-router.js';
import type { SelectedSkill, Skill } from '../../domain/skills/skill.js';
import type { Embedder } from '../ports/embedder.js';
import type { Clock } from '../ports/clock.js';
import type { SkillUsageRepo } from '../ports/skill-usage-repo.js';
import type { SkillVectorsRepo } from '../ports/skill-vectors-repo.js';
import type { SkillsRepo, SkillArchiveRepo } from '../ports/skills-repo.js';

/**
 * The Skill Router with its embedding cache (docs/specs/Spec-Pop-General.md §8). It keeps a vector
 * per skill (of its name + description + whenToUse), so routing costs one
 * embedding of the message rather than one per skill per turn.
 *
 * The cache is two-level: a Map for the process, and `vectors` for the disk.
 * Without the repo the vault is re-embedded on the first message after every
 * restart -- correct, but it made the first answer of a session wait on work
 * that had already been done. With it, a vector is computed once and outlives
 * the process; a skill whose routing text changed no longer matches its stored
 * signature, so it -- and only it -- is recomputed.
 */

/** One routed skill as the log sees it: slugs and scores, never the message. */
export interface RoutedSkill {
  slug: string;
  /** The fused rank score that ordered the selection. */
  score: number;
  /** The lexical component, on the IDF scale the `minScore` bar uses. */
  lexical: number;
  /** The cosine component, when this skill had a vector. */
  similarity?: number;
}

export interface SkillRouterDeps {
  skills: SkillsRepo;
  comparison?: SkillRouteComparison;
  /**
   * Active mode: the independent router chooses the turn's skills and this
   * service routes only when it hands the turn back. Not combined with
   * `comparison` -- a deployment is in one mode.
   */
  selector?: SkillRouteSelector;
  archive?: Pick<SkillArchiveRepo, 'archived'>;
  embedder?: Embedder;
  /** Where vectors survive a restart. Without it the cache is per-process. */
  vectors?: SkillVectorsRepo;
  /**
   * Counted only by the older {@link SkillRouterService.route} contract. In
   * chat a use is the model opening a skill, recorded by `skill_read`.
   */
  usage?: SkillUsageRepo;
  clock?: Clock;
  /**
   * Every selection goes here so thresholds are tuned from logged
   * distributions, not guessed (docs/specs/Spec-Pop-General.md §8). Both components are reported,
   * not just the fused score: the bars are set on the components.
   */
  onRoute?: (selection: RoutedSkill[]) => void;
}

export class SkillRouterService {
  private readonly cache = new Map<string, { signature: string; vector: Float32Array }>();
  private hydrated = false;

  constructor(private readonly deps: SkillRouterDeps) {}

  /**
   * The skills worth announcing for this message, best first, read together
   * with what the owner said just before it (see {@link routingQuery}).
   *
   * Nothing is counted here. A skill is used when the model opens it, and
   * `skill_read` records that; being offered is not being used, and counting
   * offers is what let a skill the router showed on every turn look popular.
   */
  select(message: string, previous: readonly string[] = []): Promise<Skill[]> {
    return this.choose(routingQuery(message, previous), false);
  }

  /**
   * The bodies of the skills relevant to this message, counted as used. The
   * older contract, kept for the comparison experiment and its tools: chat no
   * longer injects bodies, it announces what {@link select} returns.
   */
  async route(message: string): Promise<string[]> {
    return (await this.choose(message, true)).map((skill) => skill.body);
  }

  private async choose(message: string, counted: boolean): Promise<Skill[]> {
    // The index covers the whole vault; the filter is applied to the
    // *selection*, not to the indexing. Pinned skills never compete for a
    // per-turn slot because they are already in the session system prompt.
    // The index still covers every active vault entry so dedup sees the same
    // knowledge the router can use.
    const chosen = await this.selected(message, counted);
    if (chosen !== undefined) return chosen;

    let revision: string | undefined;
    try { revision = this.deps.comparison?.capture(); } catch { /* Comparison cannot affect routing. */ }
    const vault = this.deps.skills.all();
    if (vault.length === 0) {
      this.compare(message, revision, []);
      return [];
    }

    const embedder = this.deps.embedder;
    let selected: SelectedSkill[];
    if (embedder === undefined) {
      selected = selectSkills(message, vault.filter(routable));
    } else {
      const vectors = await this.skillVectors([...vault, ...(this.deps.archive?.archived() ?? [])]);
      const candidates = vault
        .map((skill, index) => ({ skill, vector: vectors[index] }))
        .filter((entry) => routable(entry.skill));
      const [messageVector] = await embedder.embed([message], 'query').catch(() => []);
      selected = selectSkills(message, candidates.map((entry) => entry.skill), {
        ...(messageVector === undefined ? {} : { messageVector }),
        skillVectors: candidates.map((entry) => entry.vector),
      });
    }

    if (counted) this.count(selected.map((entry) => entry.skill));

    this.deps.onRoute?.(
      selected.map((entry) => ({
        slug: entry.skill.slug,
        score: entry.score,
        lexical: entry.lexical,
        ...(entry.similarity === undefined ? {} : { similarity: entry.similarity }),
      })),
    );
    this.compare(message, revision, selected.map((entry) => entry.skill));
    return selected.map((entry) => entry.skill);
  }

  private count(skills: readonly Skill[]): void {
    if (skills.length === 0) return;
    const at = new Date(this.deps.clock?.now() ?? Date.now()).toISOString();
    this.deps.usage?.record(skills.map((skill) => skill.slug), at);
  }

  /**
   * The active selector's answer for this turn. `undefined` sends the turn to
   * the shared selection, which is only ever run once the fallback is
   * committed, never speculatively.
   */
  private async selected(message: string, counted: boolean): Promise<Skill[] | undefined> {
    const selector = this.deps.selector;
    if (selector === undefined) return undefined;
    let chosen: Skill[] | undefined;
    try { chosen = await selector.select(message); } catch { chosen = undefined; }
    if (chosen === undefined) return undefined;
    if (counted) this.count(chosen);
    // The vector table is also the distiller's dedup index, and until now it
    // was kept current as a side effect of routing every turn. Keep doing
    // that, off the reply path: a cached vault costs no embedding at all.
    if (this.deps.embedder !== undefined) {
      void this.skillVectors([...this.deps.skills.all(), ...(this.deps.archive?.archived() ?? [])]).catch(() => undefined);
    }
    return chosen;
  }

  private compare(message: string, revision: string | undefined, selected: Skill[]): void {
    try { void Promise.resolve(this.deps.comparison?.submit({ message, revision, selected })).catch(() => undefined); } catch { /* Best effort only. */ }
  }

  /** A vector per skill in the vault, computed once and reused until its text changes. */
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

/**
 * Whether a skill may take one of this turn's slots. Not whether it is indexed:
 * everything in the vault is indexed, because the vector table is also what the
 * distiller dedups against.
 */
function routable(skill: Skill): boolean {
  return skill.pinned !== true && skill.enabled !== false;
}

function routingText(skill: Skill): string {
  return `${skill.name}. ${skill.description}. ${skill.whenToUse}`;
}
