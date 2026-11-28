import type { Message } from '../chat/chat.js';

/**
 * What the background distiller asks and how it reads the answer (docs/specs/Spec-Pop-General.md §8,
 * auto-skill fase c). Pure on purpose: the prompt and the parse are the two
 * places this feature is most likely to be wrong, and both are cheap to test
 * when they do not need a provider, a clock or a disk.
 *
 * The prompt carries the whole policy, because the policy is not enforceable
 * anywhere else:
 *
 * - **Procedures only.** A fact about the user is memory, not a skill (§8, the
 *   permanent boundary). Without the line the two systems duplicate each other
 *   and the router fills with things it cannot act on.
 * - **Nothing, when there is nothing.** The empty answer is a first-class
 *   outcome, not a failure. A distiller that must produce a skill per
 *   conversation produces noise per conversation.
 * - **The description is the routing signal**, so it is written in the words
 *   the user would type. The self-check is folded into the prompt rather than
 *   spent as a second call: the model can compare its own description against
 *   the question that opened the conversation in the same pass.
 * - **Written in the language of the conversation.** The owner reads and edits
 *   skills, and the router matches their words; a skill in another language
 *   than the one he types is harder to read and nearly impossible to find.
 *   The first version was English throughout, on the assumption that the
 *   router's multilingual semantic leg made the language irrelevant. It did
 *   not: measured on a real vault (2026-11-27), 42 of 42 distilled skills were
 *   English, the owner wrote Portuguese, and the only skills that ever matched
 *   a keyword were the five he had written himself. A skill in another
 *   language than English also carries English triggers, because technical
 *   words are typed in English whatever the sentence around them.
 */

/** A skill the model proposes; not yet checked against the vault. */
export interface SkillCandidate {
  slug: string;
  name: string;
  description: string;
  whenToUse: string;
  body: string;
  /** Stable ids of original messages that support this exact procedure. */
  evidence?: string[];
  /** The language the skill is written in, as the creator declared it (`pt`, `en`, `es`, ...). */
  language?: string;
}

/** How much of the window the model sees. A tick is one small call, not a batch. */
const MAX_MESSAGES = 40;
const MAX_CHARS_PER_MESSAGE = 1_200;

const MAX_NAME = 120;
const MAX_LINE = 500;
const MAX_BODY = 8_000;
/** Enough for a handful of skills; the cap is what keeps a tick's cost bounded. */
export const MAX_CANDIDATES = 5;

/** Opens each skill; the body runs to the next marker. */
const SKILL_MARKER = '=== CANDIDATE ===';
/** Separates the routed fields from the procedure. */
const BODY_MARKER = '--- body ---';
/** The model's way of saying it finished; its absence is how truncation is seen. */
const END_MARKER = '=== END ===';

/**
 * The markers as *read*, which is looser than the markers as written.
 *
 * A live run wrote `--- body` -- the opening dashes, the word, and no closing
 * dashes -- and the exact-match parser dropped a complete, well-formed skill on
 * the floor for it. That is the parser being brittle, not the model being
 * wrong: the line is unmistakable to any reader. The rule is now the one that
 * matters, which is that the line consists of the fence character and the
 * keyword and nothing else, so it can never collide with a line of prose.
 */
const SKILL_LINE = /^=+\s*(?:candidate|skill)\s*=*$/i;
const BODY_LINE = /^-+\s*body\s*-*$/i;
const END_LINE = /^=+\s*end\s*=*$/i;

export function hasUnresolvedRunFailure(messages: readonly Message[]): boolean {
  let lastFailure = -1;
  for (const [index, message] of messages.entries()) {
    const persistedFailure = message.notice?.kind === 'run-failure';
    const interrupted = message.role === 'assistant' && /interrupted by a server restart/i.test(message.content);
    if (persistedFailure || interrupted) lastFailure = index;
  }
  if (lastFailure < 0) return false;
  return !messages.slice(lastFailure + 1).some((message) =>
    message.role === 'assistant' &&
    message.content.trim().length > 0 &&
    !/interrupted by a server restart/i.test(message.content));
}

export function buildDistillPrompt(
  messages: readonly Message[],
  existing: readonly { slug: string; description: string }[],
  /**
   * The user asked for a skill in so many words. Then the empty answer -- the
   * normal, encouraged outcome below -- stops being available: a request that
   * the distiller quietly decided against is a request the user never finds
   * out was dropped, and there is no screen that could show it.
   */
  requested = false,
): string {
  const transcript = messages
    .slice(-MAX_MESSAGES)
    .filter((message) => message.content.trim().length > 0)
    .map((message) => `[${message.id}] ${message.role}: ${clip(message.content.trim())}`)
    .join('\n');

  const known =
    existing.length === 0
      ? '(none yet)'
      : existing.map((skill) => `- ${skill.slug}: ${skill.description}`).join('\n');

  const mandate = requested
    ? [
        'IMPORTANT: the user explicitly requested a skill, so inspect this conversation first.',
        'The request grants priority only. Never invent missing steps or evidence; return an',
        'empty result when no complete reusable procedure is supported.',
        '',
      ]
    : [];

  return [
    'You are reading a finished conversation between a user and an assistant, looking for',
    'knowledge worth keeping as a reusable skill.',
    '',
    ...mandate,
    '',
    'A skill is PROCEDURAL: how to do something, a workflow that worked, a correction the user',
    'made that should change how the task is done next time. A fact about the user or their',
    'world (their name, their preferences, what they own, what they decided) is NOT a skill --',
    'that is memory, and another part of the system already handles it. Skip facts entirely.',
    '',
    'Rules:',
    '- If the conversation contains nothing procedural and reusable, answer with the end marker',
    '  alone. This is the normal outcome and it is always better than a vague skill.',
    '- If the procedure is incomplete -- you would not be able to follow it yourself -- answer',
    '  with the end marker alone. A half-written skill is worse than none.',
    '- Ask whether this user has a plausible need to reuse the procedure after this conversation',
    '  and its fix are complete. Theoretical reuse by somebody is not enough. Skip one-off incidents',
    '  and product fixes already incorporated into code unless a credible recurring workflow or',
    '  independent future trigger remains.',
    '- A plan, recommendation, analysis, authorization to implement, or plausible next step is not',
    '  a proven procedure. Require evidence that the work actually completed or that the user',
    '  directly supplied a stable procedure. A failed/interrupted attempt is never success.',
    '- One conversation may yield several skills, one per distinct procedure. Do not merge two',
    `  unrelated procedures into one skill. At most ${String(MAX_CANDIDATES)}.`,
    '- Do not repeat a skill that already exists (listed below). Only propose one that overlaps',
    '  if you would genuinely rewrite it to be better.',
    '- Write the whole skill -- name, description, whenToUse and the procedure -- in the language',
    '  the user wrote in. The user reads and edits these, and finds them again by their own words.',
    '  Keep commands, file names, code and product names exactly as they are.',
    '',
    'The "whenToUse" line is what a router matches a future message against, so write it as the',
    'situations that should bring this skill back, in the words a user would actually type.',
    'Before answering, check it yourself: if the question that opened this conversation would not',
    'match your own whenToUse, rewrite it until it would.',
    '',
    'The router matches words, and words do not match across languages: "francês" never matches',
    '"French". So when the user did not write in English, end whenToUse with "English:" and the',
    'same triggers in English, because technical words are often typed in English -- for example:',
    'whenToUse: Quando alguém pedir para corrigir um exercício de francês ou estudar conjugação.',
    'English: correct a French exercise, verb conjugation.',
    'Keep the whole whenToUse on one line and under 450 characters. When the user wrote in English,',
    'add nothing.',
    '',
    'Answer in exactly this format, and nothing else:',
    '',
    SKILL_MARKER,
    'slug: lowercase-dashed-id',
    'name: Short name',
    'description: One line saying what this skill does',
    'whenToUse: The situations that should bring it back',
    'language: the two-letter code of the language you wrote it in, such as pt, en or es',
    'evidence: message-id-1,message-id-2',
    BODY_MARKER,
    'The procedure itself, as markdown. Any characters at all are fine here:',
    'quotes, braces, backticks, shell commands, newlines. Nothing needs escaping.',
    END_MARKER,
    '',
    `Repeat the "${SKILL_MARKER}" block once per skill, then close with "${END_MARKER}" exactly once.`,
    `If there is nothing to learn, answer with "${END_MARKER}" and nothing before it.`,
    '',
    'Skills that already exist:',
    known,
    '',
    'Conversation:',
    transcript,
  ].join('\n');
}

/** What the parse found, and whether the answer was cut off mid-sentence. */
export interface DistillAnswer {
  candidates: SkillCandidate[];
  /**
   * The answer never reached its end marker: the model ran out of budget while
   * writing. Load-bearing -- the caller keeps its watermark and asks again.
   */
  truncated: boolean;
  /** Skill markers seen, including blocks rejected for missing fields. */
  blocksSeen: number;
  /** Blocks that did not contain a complete valid candidate. */
  invalidBlocks: number;
  /** The model deliberately returned only the end marker. */
  explicitEmpty: boolean;
}

/**
 * Reads the answer back.
 *
 * The format is markers and lines, not JSON, and that is the whole point. Two
 * live runs were lost to JSON, in two different ways. The first: a reasoning
 * model spent its budget thinking and the array stopped mid-field, so a whole
 * parse rejected everything and a good skill went in the bin. The second was
 * worse, because it looked like success -- the model wrote a shell command into
 * the body, `--data '{"purge_all":true}'`, without escaping the quotes, and
 * produced a document that was complete, plausible and invalid.
 *
 * Neither is the model being careless. Asking for a markdown procedure *inside*
 * a JSON string means every quote, brace and newline in the payload has to
 * survive an escaping pass, and procedures are made of exactly those
 * characters. So the payload is not escaped at all: the fields are `key: value`
 * lines, the body is everything between the body marker and the next skill, and
 * the only reserved strings are three markers no procedure will contain.
 *
 * Strict about fields: a block missing one is dropped rather than repaired,
 * because a skill with an invented name is worse than one fewer skill. A block
 * still open when the text runs out is dropped too -- that is exactly the case
 * that must not be mistaken for a finished one -- and `truncated` tells the
 * caller to come back for it.
 */
export function parseDistillAnswer(answer: string): DistillAnswer {
  const candidates: SkillCandidate[] = [];
  const taken = new Set<string>();

  let fields: Map<string, string> | undefined;
  let body: string[] | undefined;
  let ended = false;
  let blocksSeen = 0;
  let invalidBlocks = 0;

  const flush = (): void => {
    const open = fields;
    const text = body;
    fields = undefined;
    body = undefined;
    if (open === undefined) return;
    const candidate = toCandidate({
      slug: open.get('slug') ?? '',
      name: open.get('name') ?? '',
      description: open.get('description') ?? '',
      whenToUse: open.get('whenToUse') ?? '',
      evidence: open.get('evidence') ?? '',
      language: open.get('language') ?? '',
      body: (text ?? []).join('\n').trim(),
    });
    if (candidate === undefined) {
      invalidBlocks += 1;
      return;
    }
    if (taken.has(candidate.slug)) return;
    taken.add(candidate.slug);
    candidates.push(candidate);
  };

  for (const line of answer.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (SKILL_LINE.test(trimmed)) {
      flush();
      blocksSeen += 1;
      fields = new Map();
      continue;
    }
    if (END_LINE.test(trimmed)) {
      flush();
      ended = true;
      break;
    }
    if (fields === undefined) continue; // preamble the model wrapped it in

    if (body !== undefined) {
      body.push(line);
      continue;
    }
    if (BODY_LINE.test(trimmed)) {
      body = [];
      continue;
    }
    const match = /^(slug|name|description|whentouse|evidence|language)\s*:\s*(.*)$/i.exec(trimmed);
    if (match?.[1] !== undefined) {
      fields.set(normaliseKey(match[1]), (match[2] ?? '').trim());
    }
  }

  return {
    candidates: candidates.slice(0, MAX_CANDIDATES),
    truncated: !ended,
    blocksSeen,
    invalidBlocks,
    explicitEmpty: ended && blocksSeen === 0,
  };
}

/** `whenToUse` may arrive as `whentouse` or `WhenToUse`; keys match either way. */
function normaliseKey(raw: string): string {
  return raw.toLowerCase() === 'whentouse' ? 'whenToUse' : raw.toLowerCase();
}

/** The text a candidate is routed on; the same shape the router embeds. */
export function candidateRoutingText(candidate: SkillCandidate): string {
  return `${candidate.name}. ${candidate.description}. ${candidate.whenToUse}`;
}

/**
 * A line containing a credential label/value is replaced, not trimmed around -- the
 * same rule `skill_write` applies in fase (b), for the same reason: a skill
 * body is distilled from a conversation, conversations contain pasted keys, and
 * this text is going to be replayed into future prompts. Whole line, because a
 * key is worth nothing without the name beside it and guessing where the value
 * starts is how a scrubber leaks half a token.
 */
// A technical mention (passwordPlease, token handling, password rotation) is
// not a credential. Require an assignment or a natural-language value marker.
// Keep labels with an empty assignment conservative: the value may follow on
// another line. Quoted JSON keys and environment-variable suffixes also match.
const SECRET_LINE = /(?:password|passphrase|token|secret|senha|credential|credencial|(?:api[_ -]?)?key)\b["'`]?\s*(?:[:=]|(?:is|é)\s+\S)/i;
const SECRET_ARGUMENT = /--(?:password|passphrase|token|secret|senha|api[-_]key)(?:=|\s+)\S/i;

/**
 * The secrets that carry no label. `SECRET_LINE` has a word to hold on to; a
 * key pasted bare -- `sk-proj-...`, `ghp_...`, an AWS id -- has none, and a
 * conversation full of pasted keys is exactly the conversation worth
 * distilling. The list is the formats recognizable by shape alone, which is
 * what lets a git hash or a uuid pass: better one clean line stand than a
 * skill gutted by redactions.
 */
const BARE_TOKEN = new RegExp(
  [
    '(?:sk|pk|ghp|gho|ghu|ghs|ghr|glpat|xoxb|xoxp|xoxa|xoxr|xoxs)[-_][A-Za-z0-9][A-Za-z0-9-]{15,}',
    'github_pat_[A-Za-z0-9_]{20,}',
    'AKIA[0-9A-Z]{16}',
    'AIza[0-9A-Za-z_-]{35}',
    'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{5,}',
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
  ].join('|'),
);

export const REDACTED_SECRET = '[redacted secret]';

export function scrubCandidate(candidate: SkillCandidate): SkillCandidate {
  return {
    ...candidate,
    name: scrubLine(candidate.name),
    description: scrubLine(candidate.description),
    whenToUse: scrubLine(candidate.whenToUse),
    body: candidate.body.split('\n').map(scrubLine).join('\n'),
  };
}

/** One line with anything that looks like a credential replaced. */
function scrubLine(line: string): string {
  return SECRET_LINE.test(line) || SECRET_ARGUMENT.test(line) || BARE_TOKEN.test(line) ? REDACTED_SECRET : line;
}

/** A scrubbed routing field cannot identify when the skill should be selected. */
export function hasUsableRouting(candidate: SkillCandidate): boolean {
  return [candidate.name, candidate.description, candidate.whenToUse]
    .every((field) => field.trim().length > 0 && !field.includes(REDACTED_SECRET));
}

function toCandidate(entry: unknown): SkillCandidate | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const record = entry as Record<string, unknown>;

  const slug = slugify(read(record, 'slug'));
  const name = read(record, 'name').slice(0, MAX_NAME);
  const description = read(record, 'description').slice(0, MAX_LINE);
  const whenToUse = read(record, 'whenToUse').slice(0, MAX_LINE);
  const body = read(record, 'body').slice(0, MAX_BODY);
  const evidence = read(record, 'evidence')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value))
    .slice(0, 20);

  const language = languageCode(read(record, 'language'));

  if (slug.length === 0 || name.length === 0 || description.length === 0 || body.length === 0) {
    return undefined;
  }
  // An empty whenToUse falls back to the description, exactly as the vault does
  // for an Agent Skills file that only carries the standard's two fields.
  return {
    slug,
    name,
    description,
    whenToUse: whenToUse.length > 0 ? whenToUse : description,
    body,
    ...(evidence.length === 0 ? {} : { evidence }),
    ...(language === undefined ? {} : { language }),
  };
}

function read(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The vault's slug rule, applied rather than checked: models write "Deploy the
 * Blog" and "deploy_blog" about as often as they write the id that was asked
 * for, and rejecting the candidate over its punctuation would throw away the
 * procedure with it.
 */
export function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 49);
}

function clip(text: string): string {
  return text.length <= MAX_CHARS_PER_MESSAGE ? text : `${text.slice(0, MAX_CHARS_PER_MESSAGE)}…`;
}

/** A language tag as a model writes it ("pt", "PT-BR", "Portuguese (pt)"), reduced to its primary subtag. */
export function languageCode(value: string): string | undefined {
  const match = /\b([a-z]{2,3})(?:[-_][a-z]{2,4})?\b/i.exec(value.trim());
  const code = match?.[1]?.toLowerCase();
  // A word like "Portuguese" also starts with letters; only a short tag is a code.
  return code !== undefined && value.trim().length <= 12 ? code : undefined;
}

/**
 * The languages the deterministic injection patterns read (domain/safety).
 * A skill in any other language is still reviewed by the model, but nothing
 * deterministic has read it for instructions, and the journal says so.
 */
const DETERMINISTIC_COVERAGE = new Set(['en', 'pt']);
export function hasDeterministicCoverage(language: string | undefined): boolean {
  return DETERMINISTIC_COVERAGE.has(language ?? 'en');
}

/**
 * Asked once, when the router could not find a new skill from the very
 * conversation it was distilled from. Only the trigger line is rewritten: the
 * procedure was already judged, and what failed is how it is found.
 */
export function buildTriggerRewritePrompt(candidate: SkillCandidate, userMessages: readonly string[]): string {
  return [
    'A skill was written from a conversation, but a keyword router could not find it again when',
    'given the user\'s own messages from that same conversation. The router matches words: it only',
    'finds a skill whose name, description or whenToUse shares uncommon words with what the user',
    'typed. Rewrite the whenToUse line so that it uses the words this user actually used.',
    'Keep the language the skill is written in. If that is not English, end the line with',
    '"English:" and the same triggers in English. One line, under 450 characters.',
    '',
    'Answer with exactly one line and nothing else:',
    'whenToUse: the rewritten line',
    '',
    'The skill:',
    `name: ${candidate.name}`,
    `description: ${candidate.description}`,
    `whenToUse: ${candidate.whenToUse}`,
    '',
    'What the user typed in that conversation:',
    ...userMessages.slice(0, 12).map((text) => `- ${scrubLine(text.replace(/\s+/g, ' ').slice(0, 300))}`),
  ].join('\n');
}

/** The rewritten trigger line, or nothing if the answer does not carry one. */
export function parseTriggerRewrite(answer: string): string | undefined {
  for (const line of answer.split('\n')) {
    const match = /^[*_#\s]*when\s*to\s*use[*_\s]*[:-]\s*(.+)$/i.exec(line.trim());
    const text = match?.[1]?.replace(/^[\s*_"'`]+|[\s*_"'`]+$/g, '').slice(0, MAX_LINE);
    if (text !== undefined && text.length >= 10) return text;
  }
  return undefined;
}
