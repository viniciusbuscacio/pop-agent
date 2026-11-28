import { languageName } from '../language/owner-language.js';
import { sanitize } from '../safety/sanitize.js';
import type { Skill } from './skill.js';

/**
 * Triggers for the built-in skills in the owner's language, written by the
 * service model (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * The built-ins ship in English and the router matches words. The triggers
 * were first written by hand for one owner; a fresh install had none, and
 * its built-ins were as unreachable as his had been.
 */
export const MAX_TRIGGER_CHARS = 400;

export function buildBuiltinTriggersPrompt(language: string, skills: readonly Skill[]): string {
  return [
    `A keyword router decides which skills an assistant is shown. It matches the words a user types against each skill's text. The skills below are written in English, but this user writes in ${languageName(language)}, so their messages share no words with them.`,
    `For each skill, write the triggers in ${languageName(language)}: 8 to 14 short words or phrases this user would actually type when they need it, separated by commas. Use everyday wording, including informal forms; keep product names and technical terms people do not translate.`,
    '',
    'Answer with exactly one line per skill and nothing else, in this format:',
    'skill-id: trigger, trigger, trigger',
    '',
    'The skills:',
    ...skills.map((skill) => `- ${skill.slug}: ${oneLine(`${skill.name}. ${skill.description} ${skill.whenToUse}`).slice(0, 500)}`),
  ].join('\n');
}

/** The triggers the answer gives for the skills that were asked about; anything else is ignored. */
export function parseBuiltinTriggers(answer: string, asked: readonly string[]): Map<string, string> {
  const wanted = new Set(asked);
  const triggers = new Map<string, string>();
  for (const line of answer.split('\n')) {
    const match = /^[\s\-*`]*([a-z0-9][a-z0-9-]{0,63})[`*]*\s*:\s*(.+)$/.exec(line);
    const slug = match?.[1];
    if (slug === undefined || !wanted.has(slug) || triggers.has(slug)) continue;
    const text = cleanTrigger(match?.[2] ?? '');
    if (text !== undefined) triggers.set(slug, text);
  }
  return triggers;
}

/**
 * One bounded line that the sanitizer finds nothing in, or nothing. The text
 * is shown to the model beside a trusted skill, so it is held to the same
 * standard as anything else a model wrote.
 */
export function cleanTrigger(value: string): string | undefined {
  const text = oneLine(value).replace(/^["'`]+|["'`]+$/g, '').slice(0, MAX_TRIGGER_CHARS).trim();
  if (text.length < 3 || sanitize(text).riskLevel !== 'low') return undefined;
  return text;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
