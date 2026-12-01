/**
 * Deciding what a sound during a voice call means (docs/specs/
 * Spec-Pop-Frontend.md, "Voice calls"). A microphone hears breathing, coughs
 * and "hmm" as readily as it hears a request. Neither may cut off an answer,
 * and neither is a message. The decision is made on transcribed words, never
 * on the mere presence of sound.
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

/**
 * Single words that are a request to stop. Words people say while listening
 * ("ok", "sim", "certo") are deliberately absent.
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'para', 'pare', 'parar', 'espera', 'espere', 'pera', 'perai', 'chega', 'calma', 'nao', 'silencio',
  'stop', 'wait', 'enough', 'no',
]);

function realWords(text: string): string[] {
  return words(text).filter((word) => !FILLER.test(word));
}

/** True when the transcript is only breathing-and-listening sounds, or nothing at all. */
export function isFillerOnly(text: string): boolean {
  return realWords(text).length === 0;
}

/**
 * Whether what was heard so far should silence the answer being spoken: two
 * or more real words, or one word that asks for it.
 */
export function shouldInterrupt(text: string): boolean {
  const real = realWords(text);
  if (real.length >= 2) return true;
  return real.length === 1 && STOP_WORDS.has(real[0]!);
}
