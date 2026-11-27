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
/** `top-k` always fills its slots; `relevant-top-k` applies the library's eligibility gates and may return none. */
export type CandidateStrategy = 'top-k' | 'relevant-top-k';
export interface ShadowSnapshot { revision: string; skills: Skill[] }
export interface ShadowSource {
  revision(): string;
  snapshot(): ShadowSnapshot;
}
export interface ShadowCandidate {
  initialize(snapshot: ShadowSnapshot): Promise<void>;
  query(message: string, k: number, strategy?: CandidateStrategy): Promise<{ slugs: string[]; warnings: number }>;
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
  timestamp: string; eventId: string; comparisonId?: string; reason?: string;
  intersectionSlugs?: string[]; legacyOnlySlugs?: string[]; candidateOnlySlugs?: string[];
  eligible?: number; legacyCount?: number; candidateCount?: number;
  legacySlugs?: string[]; candidateSlugs?: string[]; overlap?: number;
  eligibleMetadataBytes?: number; legacyMetadataBytes?: number; candidateMetadataBytes?: number;
  legacyBodyBytes?: number; candidateBodyBytes?: number;
  legacyEnvelopeBytes?: number; candidateEnvelopeBytes?: number;
  initMs?: number; queryMs?: number;
}
