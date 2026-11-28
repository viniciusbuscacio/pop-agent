import { createHash } from 'node:crypto';
import type { HybridCut } from '../../domain/skills/hybrid-cut.js';
import type { SkillCandidate } from '../../domain/skills/distillation.js';
import type { RoutingQuery } from '../../domain/skills/routing-query.js';
import { skillRevision } from '../../domain/skills/skill-envelope.js';
import type { ShadowCandidate, ShadowSource } from '../ports/skill-shadow.js';

/**
 * Asks the real router whether a skill that is about to be published can be
 * found (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * The creator used to be asked to check its own trigger line: "would the
 * question that opened this conversation match it?" A model answering for a
 * word-matching router said yes to forty-two English skills that no
 * Portuguese message could ever reach. The router is the only thing that
 * knows what the router finds, so it is asked -- on the vault as it would be
 * with the candidate in it, with the messages of the conversation the skill
 * came from.
 *
 * It is asked a stricter question than chat asks. Chat's cut is generous on
 * purpose (a false positive costs one header, a miss costs the answer) and
 * admits up to twenty skills on meaning alone, so "selected" proves little:
 * measured on 75 source conversations of a real vault (2026-11-28), chat's
 * cut also selected a skill from an unrelated conversation 39% of the time.
 * Requiring a keyword match and a place among the first five kept 73 of the
 * 75 real pairs and let 6% of the unrelated ones through.
 *
 * A separate router process, started for the check and closed after it: the
 * live one serves chat and holds the vault without the candidate.
 */
export interface SkillRoundTripDeps {
  source: ShadowSource;
  /** A fresh, unstarted router with its own private directory. */
  create: () => ShadowCandidate;
  /** Chat's cut; the round trip keeps its keyword leg and drops meaning-alone. */
  cut: HybridCut;
}

/** The candidate must be among this many first answers. */
export const ROUND_TRIP_TOP = 5;

export class SkillRoundTrip {
  constructor(private readonly deps: SkillRoundTripDeps) {}

  /**
   * `true` when at least one of the queries finds the candidate by keyword among the first few, `false`
   * when none does, and `undefined` when the router could not be asked -- in
   * which case the caller must not hold the skill back for it.
   */
  async reachable(candidate: SkillCandidate, queries: readonly RoutingQuery[]): Promise<boolean | undefined> {
    if (queries.length === 0) return undefined;
    const router = this.deps.create();
    try {
      const vault = this.deps.source.snapshot();
      const skills = [
        ...vault.skills.filter((skill) => skill.slug !== candidate.slug),
        { slug: candidate.slug, name: candidate.name, description: candidate.description, whenToUse: candidate.whenToUse, body: candidate.body, source: 'auto' as const },
      ];
      const revision = createHash('sha256').update(`${vault.revision}:${candidate.slug}:${skillRevision(candidate)}`).digest('hex');
      await router.initialize({ revision, skills });
      const { keywordStrong, keywordMin, semanticZ } = this.deps.cut;
      const cut: HybridCut = { keywordStrong, keywordMin, semanticZ };
      for (const query of queries) {
        const answer = await router.query(query, ROUND_TRIP_TOP, { type: 'hybrid', cut });
        if (answer.slugs.includes(candidate.slug)) return true;
      }
      return false;
    } catch {
      return undefined;
    } finally {
      try { await router.close(); } catch { /* The check is over either way. */ }
    }
  }
}
