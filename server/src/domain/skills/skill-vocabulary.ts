/**
 * How much vocabulary two routing texts share, as Jaccard over content words.
 * The distiller's dedup reads this, to tell a new skill from a copy of one it
 * already has.
 *
 * It exists because cosine alone cannot answer "is this the same skill". Over
 * the real vault (378 pairs of distinct skills, 36 pairs of known duplicates)
 * the two cosine distributions overlap between 0.895 and 0.936: `brainstorm`
 * and `planning` score 0.936 while two re-distillations of one procedure score
 * 0.895. Vocabulary does separate them -- distinct skills top out at 0.18
 * shared, duplicates sit at 0.33 median -- because two skills in one domain
 * share the domain, and two copies of one skill share the thing itself.
 */
export function vocabularyOverlap(left: string, right: string): number {
  const a = tokenize(left);
  const b = tokenize(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'the', 'to', 'of', 'in', 'on', 'for', 'is', 'are', 'be', 'do', 'does',
  'i', 'you', 'it', 'my', 'me', 'we', 'this', 'that', 'with', 'can', 'could', 'would', 'how',
  'what', 'when', 'please', 'help', 'want', 'need', 'use', 'using', 'get', 'make',
  'o', 'a', 'os', 'as', 'de', 'do', 'da', 'e', 'em', 'um', 'uma', 'para', 'por', 'que',
  'com', 'meu', 'minha', 'quero', 'preciso', 'como', 'usar', 'me', 'te',
]);

function tokenize(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return new Set(tokens.filter((token) => !STOP_WORDS.has(token)).map(stem));
}

/**
 * The crudest stemming that pays for itself: fold a trailing plural 's' so
 * "invoice" and "invoices" count as one word. Words of three letters or fewer
 * are left alone (so "is" would not become "i").
 */
function stem(token: string): string {
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) {
    return token.slice(0, -1);
  }
  return token;
}
