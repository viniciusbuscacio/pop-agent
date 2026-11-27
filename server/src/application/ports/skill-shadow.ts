import type { HybridCut } from '../../domain/skills/hybrid-cut.js';
import type { Skill } from '../../domain/skills/skill.js';

export interface SkillRouteComparison {
  capture(): string | undefined;
  submit(input: { message: string; revision: string | undefined; selected: readonly Skill[] }): void | Promise<void>;
}
/**
 * The independent router as the source of this turn's skills (active mode).
 * `undefined` is not "nothing relevant" -- that is an empty array, and it is a
 * legitimate answer. `undefined` means the candidate could not answer in time
 * or cannot be trusted this turn, and the shared router must route instead.
 * Never rejects.
 */
export interface SkillRouteSelector {
  select(message: string): Promise<Skill[] | undefined>;
}
/**
 * How the candidate chooses. `top-k` always fills its slots and is what shadow
 * compares. `hybrid` is what active injects: the library's relevant candidates,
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
  mode: 'shadow' | 'active'; k: number; revision?: string; status: string;
  /** Present when an active-mode turn was routed by the shared router instead. */
  fallback?: 'legacy';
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
