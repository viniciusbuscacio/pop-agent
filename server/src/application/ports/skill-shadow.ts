import type { HybridCut } from '../../domain/skills/hybrid-cut.js';
import type { Skill } from '../../domain/skills/skill.js';

/**
 * The router as the source of the skills a turn announces.
 * `undefined` is not "nothing relevant" -- that is an empty array, and it is a
 * legitimate answer. `undefined` means the candidate could not answer in time
 * or cannot be trusted this turn, and the turn announces nothing.
 * Never rejects.
 */
export interface SkillRouteSelector {
  select(message: string): Promise<Skill[] | undefined>;
}
/**
 * How the candidate chooses. `top-k` always fills its slots, for measurement
 * tools. `hybrid` is what chat announces from: the library's relevant candidates,
 * then Pop's own keyword-and-meaning cut, then the limit. It may return none.
 */
export type CandidatePolicy = { type: 'top-k' } | { type: 'hybrid'; cut: HybridCut };
export interface ShadowSnapshot { revision: string; skills: Skill[] }
export interface ShadowSource {
  revision(): string;
  snapshot(): ShadowSnapshot;
}
export interface ShadowCandidate {
  initialize(snapshot: ShadowSnapshot): Promise<void>;
  query(message: string, k: number, policy?: CandidatePolicy): Promise<{ slugs: string[]; warnings: number }>;
  /** Must confirm process teardown before resolving; no replacement before then. */
  close(): Promise<void>;
}
export interface ShadowIdentity {
  packageVersion: string; packageSha256: string; modelFingerprint: string;
}
export interface ShadowDiagnostic extends ShadowIdentity {
  mode: 'active'; k: number; revision?: string; status: string;
  /** Present when the router could not answer and the turn announced nothing. */
  fallback?: 'none';
  /** Active mode: the cut this process applies, so a log line says what it was judged by. */
  cut?: HybridCut;
  timestamp: string; eventId: string; comparisonId?: string; reason?: string;
  intersectionSlugs?: string[]; legacyOnlySlugs?: string[]; candidateOnlySlugs?: string[];
  eligible?: number; legacyCount?: number; candidateCount?: number;
  legacySlugs?: string[]; candidateSlugs?: string[]; overlap?: number;
  eligibleMetadataBytes?: number; legacyMetadataBytes?: number; candidateMetadataBytes?: number;
  legacyBodyBytes?: number; candidateBodyBytes?: number;
  legacyEnvelopeBytes?: number; candidateEnvelopeBytes?: number;
  initMs?: number; queryMs?: number;
}
