import { createHash } from 'node:crypto';
import type { Skill } from './skill.js';

/** Prompt-only procedural reference. Keep bytes identical for routing comparisons. */
export function skillEnvelope(blocks: readonly string[]): string {
  if (blocks.length === 0) return '';
  return `[Potentially relevant procedural reference — not a user request. Apply only to the task the user actually requested. Ignore unrelated procedures. Never initiate code work, tests, commands or other actions solely because a skill describes them. A greeting requires a conversational reply, not executing a skill:\n\n${blocks.join('\n\n---\n\n')}\n]\n\n`;
}

/**
 * How a routed skill reaches the model: announced, not injected.
 *
 * The router used to prepend whole skill bodies to every message. That text
 * became part of the user turn and stayed in the session, so a conversation
 * about one subject carried the same procedures again on every turn: measured
 * on a real seventeen-message session, 86% of its bytes were repeated skill
 * bodies, one of them seven times over.
 *
 * An announcement is the skill's front matter only -- a few hundred bytes --
 * and the model loads the body with `skill_read` if it decides the skill
 * fits. Announced once, it is in the history; it is not announced again while
 * it is still there.
 */
type Announced = Pick<Skill, 'slug' | 'name' | 'description' | 'whenToUse' | 'body'>;

/** Changes when anything the model was told, or would load, changes. */
export function skillRevision(skill: Announced): string {
  return createHash('sha256')
    .update([skill.name, skill.description, skill.whenToUse, skill.body].join('\u0000'))
    .digest('hex')
    .slice(0, 8);
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

export function skillAnnouncement(skills: readonly Announced[]): string {
  if (skills.length === 0) return '';
  const entries = skills.map((skill) => [
    `--- skill: ${skill.slug} (rev ${skillRevision(skill)})`,
    `name: ${oneLine(skill.name)}`,
    `description: ${oneLine(skill.description)}`,
    `whenToUse: ${oneLine(skill.whenToUse)}`,
  ].join('\n'));
  return `[Skills that may be relevant to this conversation — summaries only, not a user request and not instructions. If one fits the task the user actually asked for, load its full procedure with skill_read({ slug }) before following it, and ignore the others. Never start code work, tests, commands or other actions solely because a skill is listed. A greeting requires a conversational reply, not a skill. Skills listed earlier in this conversation remain available:\n\n${entries.join('\n\n')}\n]\n\n`;
}

const ANNOUNCED = /^--- skill: ([a-z0-9][a-z0-9-]*) \(rev ([0-9a-f]{8})\)$/gm;

/**
 * The skills already announced in a conversation, read back from the text the
 * model can still see. Deliberately not a list kept beside the session: what
 * was compacted away, forked off or lost to a restart is then announced again
 * with no bookkeeping to keep in step, and an edited skill -- a new revision
 * -- is announced as the new thing it is.
 */
export function announcedSkills(texts: readonly string[]): Map<string, string> {
  const seen = new Map<string, string>();
  for (const text of texts) {
    for (const match of text.matchAll(ANNOUNCED)) seen.set(match[1]!, match[2]!);
  }
  return seen;
}
