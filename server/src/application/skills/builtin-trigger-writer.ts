import { buildBuiltinTriggersPrompt, parseBuiltinTriggers } from '../../domain/skills/builtin-triggers.js';
import type { MaintenanceJob } from '../ports/maintenance-job.js';
import type { OwnerTriggersStore } from '../ports/owner-triggers-store.js';
import type { SkillsRepo } from '../ports/skills-repo.js';

/**
 * Keeps the built-in skills reachable in the owner's language
 * (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * Whenever a routable built-in has no triggers in the owner's language, the
 * service model is asked for them and they are stored beside the vault. It
 * costs one small completion when something is missing -- a fresh install, a
 * release that adds a built-in, a change of language -- and nothing otherwise.
 * An owner who writes English needs none, and none are written.
 *
 * Triggers already in the file are kept: they may be the owner's own. They are
 * replaced only when the file says they were written for another language.
 */
export interface BuiltinTriggerWriterDeps {
  skills: Pick<SkillsRepo, 'all'>;
  store: OwnerTriggersStore;
  language: () => string;
  complete: (request: { prompt: string; maxTokens: number }) => Promise<string>;
  onJournal?: (line: string) => void;
}

const EVERY_MS = 60 * 60_000;
const MAX_TOKENS = 3_000;

export class BuiltinTriggerWriter implements MaintenanceJob {
  readonly name = 'builtin-triggers';
  readonly everyMs = EVERY_MS;

  constructor(private readonly deps: BuiltinTriggerWriterDeps) {}

  async run(): Promise<void> {
    const language = this.deps.language();
    if (language === 'en') return;

    const stored = this.deps.store.document();
    const otherLanguage = stored.language !== undefined && stored.language !== language;
    const kept = otherLanguage ? {} : stored.triggers;
    const missing = this.deps.skills
      .all()
      .filter((skill) => skill.source === 'builtin' && skill.pinned !== true && skill.enabled !== false)
      .filter((skill) => kept[skill.slug] === undefined);
    if (missing.length === 0) {
      // A hand-written file is adopted as being in the owner's language.
      if (stored.language === undefined && Object.keys(stored.triggers).length > 0) this.deps.store.write({ language, triggers: stored.triggers });
      return;
    }

    let answer: string;
    try {
      answer = await this.deps.complete({ prompt: buildBuiltinTriggersPrompt(language, missing), maxTokens: MAX_TOKENS });
    } catch (error) {
      this.deps.onJournal?.(`pop builtin triggers: language=${language} missing=${String(missing.length)} failed=${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}`);
      return;
    }
    const written = parseBuiltinTriggers(answer, missing.map((skill) => skill.slug));
    this.deps.onJournal?.(`pop builtin triggers: language=${language} missing=${String(missing.length)} written=${String(written.size)}`);
    if (written.size === 0) return;
    this.deps.store.write({ language, triggers: { ...kept, ...Object.fromEntries(written) } });
  }
}
