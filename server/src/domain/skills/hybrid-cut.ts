/**
 * The cut the independent router's candidates must clear before one is
 * injected (docs/specs/Spec-Pop-Skills-and-Tools.md, active mode). Keywords and
 * meaning are read together, because neither is enough alone on this model:
 *
 * - Two or more shared keywords are a match on their own.
 * - A single shared keyword is a coincidence about three times in four --
 *   "casa" in a message about a server reaching a home-network skill -- so it
 *   counts only when the meaning agrees.
 * - Meaning alone never selects. The static128 similarities for this kind of
 *   short message sit between 0 and 0.3, and the best-looking semantic-only
 *   candidate for "oi" was a French grammar tutor.
 *
 * Calibrated on 574 real messages against 57 skills (2026-11-27). In the
 * single-keyword band the semantic test kept 123 of 372 candidates; read by
 * hand, about nine in ten of the ones it dropped were noise, against about
 * half of the ones it kept. It is a filter, not a relevance guarantee.
 */
export interface HybridCut {
  /** Lexical score at or above which keywords alone select. About two shared keywords. */
  keywordStrong: number;
  /** Lexical score below which nothing selects. About one shared, uncommon keyword. */
  keywordMin: number;
  /** How far above the vault's average similarity a single-keyword match must sit, in standard deviations. */
  semanticZ: number;
}

export const DEFAULT_HYBRID_CUT: HybridCut = { keywordStrong: 5, keywordMin: 4, semanticZ: 1 };

/** One candidate's signals, as the router library reports them. */
export interface CandidateSignal {
  lexical: number;
  z: number;
}

export function passesHybridCut(signal: CandidateSignal, cut: HybridCut = DEFAULT_HYBRID_CUT): boolean {
  if (!Number.isFinite(signal.lexical) || !Number.isFinite(signal.z)) return false;
  if (signal.lexical >= cut.keywordStrong) return true;
  return signal.lexical >= cut.keywordMin && signal.z >= cut.semanticZ;
}
