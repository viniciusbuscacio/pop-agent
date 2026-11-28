/**
 * Which language the owner writes in (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * The Skill Router matches words, and the built-in skills ship in English, so
 * Pop Agent has to know the owner's language to give those skills triggers he
 * would actually type. It is inferred from what he wrote rather than asked at
 * setup, shown in Settings, and correctable there.
 *
 * Inference is a count of function words. They are the most frequent words of
 * any language, nearly disjoint between languages, and present in every
 * sentence whatever its subject -- which a model-free, offline check needs.
 * Words two languages share ("que", "la") count for both and cancel out.
 */
const WORDS: Record<string, string> = {
  en: 'the and is are you that this with for not have what of to it was can do does how why my your please would should there which when but from they will just about',
  pt: 'não nao você voce vc que uma um para pra com isso está são mas como mais foi tem por os as do da em no na e o meu minha pode quero também tbm já então entao aqui sim ele ela fazer agora esse essa muito onde quando porque obrigado',
  es: 'el la los las que una un para con eso está son pero como más fue tiene por del en y mi puede quiero también ya entonces aquí sí usted hacer ahora no es lo muy hay donde cuando porque gracias',
  fr: 'le la les des que une un pour avec cela est sont mais comme plus dans et je tu vous nous pas ce cette mon peux veux aussi déjà alors ici oui faire maintenant du au où quand parce merci',
  de: 'der die das und ist sind nicht ich du sie wir mit für auf ein eine aber wie was auch schon hier ja nein kann machen jetzt zu den dem von wo wann weil danke',
  it: 'il lo la gli le che una un per con questo è sono ma come più di in e mio puoi voglio anche già allora qui sì fare adesso non del della dove quando perché grazie',
};
const SETS = Object.entries(WORDS).map(([code, words]) => [code, new Set(words.split(' '))] as const);

/** The languages inference can tell apart; Settings offers the same list. */
export const OWNER_LANGUAGES = Object.keys(WORDS);

/** Fewer function words than this is not enough text to say anything. */
const MIN_HITS = 25;
/** The winner must lead the runner-up by this factor; closer than that is a mixed corpus. */
const MIN_LEAD = 1.25;
const MAX_CHARS = 60_000;

/** The language most of these texts are written in, or nothing when they do not say. */
export function detectLanguage(texts: readonly string[]): string | undefined {
  const prose = texts
    .join('\n')
    .slice(0, MAX_CHARS)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .toLowerCase();
  const scores = new Map<string, number>(SETS.map(([code]) => [code, 0]));
  for (const token of prose.match(/\p{L}+/gu) ?? []) {
    for (const [code, set] of SETS) if (set.has(token)) scores.set(code, scores.get(code)! + 1);
  }
  const ranked = [...scores.entries()].sort((left, right) => right[1] - left[1]);
  const [first, second] = ranked;
  if (first === undefined || first[1] < MIN_HITS) return undefined;
  return second !== undefined && first[1] < second[1] * MIN_LEAD ? undefined : first[0];
}

/** A stored choice: empty for "infer it", or a two- or three-letter code. */
export function isOwnerLanguageChoice(value: string): boolean {
  return /^([a-z]{2,3})?$/.test(value);
}

const NAMES: Record<string, string> = {
  en: 'English', pt: 'Portuguese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian',
  nl: 'Dutch', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', ru: 'Russian', ar: 'Arabic',
};
/** How a prompt names a language; an unknown code is named by the code. */
export function languageName(code: string): string {
  return NAMES[code] ?? `the language with ISO 639 code "${code}"`;
}
