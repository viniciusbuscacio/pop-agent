/**
 * Telling a sound from something said (docs/specs/Spec-Pop-Frontend.md,
 * "Voice calls"). A microphone hears breathing, coughs and "hmm" as readily
 * as it hears a request, and none of those is a message.
 */

/** Lowercase, unaccented Latin words; everything else is not a word here. */
function words(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .match(/[\p{Script=Latin}\p{N}]+/gu) ?? []
  );
}

/**
 * Sounds people make while listening or breathing: hum, hmm, mm, ah, ahn, uh,
 * eh, hã. "Uhum" is deliberately not one of them: it means yes.
 */
const FILLER = /^(?:h+u+m+|h+m+|m{2,}|a+h+n*|a+n+|u+h+|e+h+|h+a+n*)$/;

/** True when the transcript is only breathing-and-listening sounds, or nothing at all. */
export function isFillerOnly(text: string): boolean {
  return words(text).every((word) => FILLER.test(word));
}

/**
 * Whether a short utterance is the tail of what the call just said, still
 * ringing in the room when the microphone reopened: every word of it is a
 * word of that text. Longer utterances are judged by the general echo guard.
 */
export function isEchoTail(heard: string, spoken: string): boolean {
  const heardWords = words(heard);
  if (heardWords.length === 0 || heardWords.length > 4) return false;
  const spokenWords = new Set(words(spoken));
  return heardWords.every((word) => spokenWords.has(word));
}
