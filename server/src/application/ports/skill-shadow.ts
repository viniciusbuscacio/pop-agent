import type { Skill } from '../../domain/skills/skill.js';

export interface SkillRouteComparison {
  capture(): string | undefined;
  submit(input: { message: string; revision: string | undefined; selected: readonly Skill[] }): void | Promise<void>;
}
export interface ShadowSnapshot { revision: string; skills: Skill[] }
export interface ShadowSource {
  revision(): string;
  snapshot(): ShadowSnapshot;
}
export interface ShadowCandidate {
  initialize(snapshot: ShadowSnapshot): Promise<void>;
  query(message: string, k: number): Promise<{ slugs: string[]; warnings: number }>;
  /** Must confirm process teardown before resolving; no replacement before then. */
  close(): Promise<void>;
}
export interface ShadowIdentity {
  packageVersion: string; packageSha256: string; modelFingerprint: string;
}
export interface ShadowDiagnostic extends ShadowIdentity {
  mode: 'shadow'; k: number; revision?: string; status: string;
  timestamp: string; eventId: string; comparisonId?: string; reason?: string;
  intersectionSlugs?: string[]; legacyOnlySlugs?: string[]; candidateOnlySlugs?: string[];
  eligible?: number; legacyCount?: number; candidateCount?: number;
  legacySlugs?: string[]; candidateSlugs?: string[]; overlap?: number;
  eligibleMetadataBytes?: number; legacyMetadataBytes?: number; candidateMetadataBytes?: number;
  legacyBodyBytes?: number; candidateBodyBytes?: number;
  legacyEnvelopeBytes?: number; candidateEnvelopeBytes?: number;
  initMs?: number; queryMs?: number;
}
