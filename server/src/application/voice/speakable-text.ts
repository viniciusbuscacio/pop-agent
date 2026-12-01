/**
 * Turns an answer written for the screen into words worth saying (docs/specs/
 * Spec-Pop-Frontend.md, "Voice calls"). Markdown read aloud is noise, a code
 * block read aloud is worse, and a long answer belongs on the screen: the
 * voice says the beginning and points there for the rest.
 */

export const MAX_SPOKEN_CHARS = 900;

export interface SpeakableText {
  text: string;
  /** True when the answer was shortened or had parts only the screen can show. */
  partial: boolean;
}

export function speakableText(markdown: string, maxChars: number = MAX_SPOKEN_CHARS): SpeakableText {
  let partial = false;
  let text = markdown.replace(/\r\n?/g, '\n');

  // Fenced code and tables are for reading, not listening.
  text = text.replace(/```[\s\S]*?(?:```|$)/g, () => {
    partial = true;
    return '\n';
  });
  text = text.replace(/^[ \t]*\|.*\|[ \t]*$/gm, () => {
    partial = true;
    return '';
  });

  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, () => {
      partial = true;
      return '';
    })
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*(\d+)[.)][ \t]+/gm, '$1. ')
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1');

  // A heading or list item without its own full stop still ends a thought.
  text = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => (/[.!?:;,…]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (text.length > maxChars) {
    partial = true;
    const head = text.slice(0, maxChars);
    // Prefer the last whole sentence; fall back to the last whole word.
    const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
    const cut = sentence >= maxChars / 2 ? sentence + 1 : head.lastIndexOf(' ');
    text = head.slice(0, cut > 0 ? cut : maxChars).trim();
  }
  return { text, partial };
}

/** A conservative speaking rate, for when the real duration of a text is not known. */
const SPEECH_CHARS_PER_SECOND = 12;

/**
 * What is left to say of a text whose playback was cut, starting again at the
 * beginning of the sentence that was being spoken. Repeating half a sentence
 * is fine; skipping one is not, so every estimate errs towards repeating.
 * `fraction` is how much had played; without it the time played is used.
 */
export function remainingSpeech(text: string, played: { fraction?: number; playedMs: number }): string {
  if (text.length === 0) return '';
  const fraction = played.fraction ?? ((played.playedMs / 1000) * SPEECH_CHARS_PER_SECOND) / text.length;
  if (fraction >= 0.97) return '';
  const position = Math.floor(Math.max(0, fraction - 0.04) * text.length);
  let start = 0;
  const boundary = /[.!?…:;]\s+/g;
  for (let match = boundary.exec(text); match !== null; match = boundary.exec(text)) {
    const next = match.index + match[0].length;
    if (next > position) break;
    start = next;
  }
  return text.slice(start).trim();
}

/** Lowercase words only, so two renderings of the same sentence compare equal. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Whether what the microphone picked up is the call's own voice coming back
 * through a loudspeaker. Echo cancellation in the browser is the real defence;
 * this is the guard that keeps a leak from becoming a loop in which Pop Agent
 * answers itself and bills the owner for it.
 */
export function isEchoOf(heard: string, spoken: string, minWords = 3): boolean {
  const heardWords = words(heard);
  if (heardWords.length < minWords) return false;
  const spokenText = ` ${words(spoken).join(' ')} `;
  if (spokenText.includes(` ${heardWords.join(' ')} `)) return true;
  const spokenSet = new Set(words(spoken));
  const shared = heardWords.filter((word) => spokenSet.has(word)).length;
  return heardWords.length >= 5 && shared / heardWords.length >= 0.85;
}
