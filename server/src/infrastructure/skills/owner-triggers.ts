import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { OwnerTriggersDocument, OwnerTriggersStore } from '../../application/ports/owner-triggers-store.js';
import { sanitize } from '../../domain/safety/sanitize.js';

/**
 * Extra routing triggers for built-in skills, in the owner's language
 * (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * The router matches words, and the built-in skills ship in English. For an
 * owner who writes in another language they were close to unreachable: on a
 * labelled sample of real Portuguese messages, 58 of 60 expected skills were
 * built-ins and 23 of the 25 misses were theirs; `web-research` was missed
 * eleven times in fourteen. Their files cannot simply be edited -- a built-in
 * the owner touched stops following the shipped version -- so the triggers
 * live in one file beside the vault and are added to the routing text only.
 *
 * `skill-triggers.json` in the data directory:
 * `{ "language": "pt", "triggers": { "web-research": "pesquisar na internet, buscar preços" } }`
 *
 * The owner may write it by hand; otherwise the server writes it from the
 * service model for the language the owner writes in.
 *
 * It is read as untrusted text, because what it holds is shown to the model:
 * bounded, single-line, and dropped whole if the sanitizer finds anything in
 * it. A missing or malformed file means no extra triggers, never an error.
 */
const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 200;
const MAX_TRIGGER_CHARS = 400;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class OwnerTriggers implements OwnerTriggersStore {
  private loaded: { stamp: string; triggers: Map<string, string>; language?: string } = { stamp: 'none', triggers: new Map() };

  constructor(private readonly path: string) {}

  /** Changes when the file does; folded into the vault revision so the router reloads. */
  stamp(): string {
    try {
      const stat = statSync(this.path, { bigint: true });
      return stat.isFile() ? `${String(stat.ino)}:${String(stat.size)}:${String(stat.mtimeNs)}` : 'none';
    } catch {
      return 'none';
    }
  }

  /** The owner-language triggers for one skill, if any. */
  for(slug: string): string | undefined {
    return this.read().get(slug);
  }

  /** The file as it reads now: only what passed the same checks as `for`. */
  document(): OwnerTriggersDocument {
    const triggers = Object.fromEntries(this.read());
    return this.loaded.language === undefined ? { triggers } : { language: this.loaded.language, triggers };
  }

  /** Replaces the file atomically; a reader sees the old document or the new one. */
  write(document: OwnerTriggersDocument): void {
    const temporary = `${this.path}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.path);
  }

  private read(): Map<string, string> {
    const stamp = this.stamp();
    if (stamp === this.loaded.stamp) return this.loaded.triggers;
    const triggers = new Map<string, string>();
    let language: string | undefined;
    if (stamp !== 'none') {
      try {
        const raw = readFileSync(this.path);
        if (raw.byteLength <= MAX_BYTES) {
          const parsed = JSON.parse(raw.toString('utf8')) as { triggers?: unknown; language?: unknown };
          if (typeof parsed.language === 'string' && /^[a-z]{2,3}$/.test(parsed.language)) language = parsed.language;
          const entries = parsed.triggers !== null && typeof parsed.triggers === 'object' && !Array.isArray(parsed.triggers)
            ? Object.entries(parsed.triggers as Record<string, unknown>).slice(0, MAX_ENTRIES)
            : [];
          for (const [slug, value] of entries) {
            if (!SLUG.test(slug) || typeof value !== 'string') continue;
            const text = value.replace(/\s+/g, ' ').trim().slice(0, MAX_TRIGGER_CHARS);
            if (text.length === 0 || sanitize(text).riskLevel !== 'low') continue;
            triggers.set(slug, text);
          }
        }
      } catch {
        // No extra triggers.
      }
    }
    this.loaded = { stamp, triggers, ...(language === undefined ? {} : { language }) };
    return triggers;
  }
}
