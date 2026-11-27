/**
 * The cut the independent router's candidates must clear before one is
 * injected (docs/specs/Spec-Pop-Skills-and-Tools.md, active mode).
 *
 * The owner's rule (2026-11-27) is recall first: a skill that was needed and
 * did not arrive costs more than one that arrived and was not needed. The
 * alternative this router replaces is not "the right three skills" -- it is
 * every skill on every turn. Against that, the default cut injects about
 * 7 KiB a turn, roughly a sixteenth of the vault it was calibrated on.
 *
 * Recall first is not "any shared word", though. Once the vault carried
 * triggers in the owner's language, the candidates sharing only a common word
 * (lexical 1 to 3) were read by hand and were noise throughout -- "primeiro",
 * "melhor", "local" -- 1,617 of them over 574 messages. A skill that is
 * actually wanted shares at least one uncommon word, which scores 3.4 or
 * more. So the keyword bar sits at 3: under it nothing was lost, and above it
 * every extra skill is at least about the right subject.
 *
 * A candidate passes on any of three legs:
 *
 * - keywords alone, at or above the strong bar;
 * - a weaker keyword match the meaning agrees with (`keywordMin` and
 *   `semanticZ`) -- inert while the two keyword bars are equal, as they are by
 *   default, and there for an owner who wants precision back;
 * - meaning alone, when `semanticAlone` is set. This is the only leg that
 *   finds a skill sharing no word with the message. On static128 it is right
 *   roughly one time in three: it is why "vc nao tem acesso ao meu
 *   computador?" reaches the local-access skill, and also why a question about
 *   an election once reached a football one.
 *
 * The meaning-alone bars are low on purpose (similarity 0.15, z 1). Since a
 * turn announces front matter rather than bodies, an extra candidate costs a
 * few hundred bytes once, and a missed one costs the skill. Against the gold
 * pairs with the limit of twenty this cut finds the right skill 91% of the
 * time, 87% on a conversation's first message; the stricter 0.25 / 2 finds
 * 89% and 81%.
 */
export interface HybridCut {
  /** Lexical score at or above which keywords alone select. 1 is any shared word, about 3.4 one uncommon word, about 5 two. */
  keywordStrong: number;
  /** Lexical score at or above which a match selects if the meaning agrees. Never above the strong bar. */
  keywordMin: number;
  /** How far above the vault's average similarity a `keywordMin` match must sit, in standard deviations. */
  semanticZ: number;
  /** When present, a candidate at or above both bars selects with no shared keyword at all. */
  semanticAlone?: { similarity: number; z: number };
}

export const DEFAULT_HYBRID_CUT: HybridCut = {
  keywordStrong: 3,
  keywordMin: 3,
  semanticZ: 0,
  semanticAlone: { similarity: 0.15, z: 1 },
};

/**
 * The most skills one turn announces. Twenty front matters are about 8 KiB,
 * once per conversation; the alternative the owner weighs it against is every
 * skill on every turn. On 275 real message-to-skill pairs, read with the ten
 * previous messages, the right skill was among the first 8 candidates 83% of
 * the time, among 16 91%, and among 20 95%.
 */
export const DEFAULT_ACTIVE_LIMIT = 20;

/** One candidate's signals, as the router library reports them. */
export interface CandidateSignal {
  lexical: number;
  similarity: number;
  z: number;
}

export function passesHybridCut(signal: CandidateSignal, cut: HybridCut = DEFAULT_HYBRID_CUT): boolean {
  if (![signal.lexical, signal.similarity, signal.z].every(Number.isFinite)) return false;
  if (signal.lexical >= cut.keywordStrong) return true;
  if (signal.lexical >= cut.keywordMin && signal.z >= cut.semanticZ) return true;
  const alone = cut.semanticAlone;
  return alone !== undefined && signal.similarity >= alone.similarity && signal.z >= alone.z;
}
