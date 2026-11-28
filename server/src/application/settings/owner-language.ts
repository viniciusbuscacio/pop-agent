import { detectLanguage } from '../../domain/language/owner-language.js';
import type { ChatRepo } from '../ports/chat-repo.js';
import type { Clock } from '../ports/clock.js';

/**
 * The language the owner writes in: what he chose in Settings, otherwise what
 * his recent conversations say, otherwise English.
 */
export interface OwnerLanguageDeps {
  chats: Pick<ChatRepo, 'list' | 'getMessages'>;
  /** The Settings choice; empty means "infer it". */
  chosen: () => string;
  clock: Clock;
}

/** Recent enough to follow a change of habit, long enough to cost nothing. */
const REFRESH_MS = 6 * 60 * 60_000;
const CHATS = 25;
const MESSAGES_PER_CHAT = 40;
const MAX_MESSAGE_CHARS = 600;

export class OwnerLanguage {
  private cached: { at: number; code: string | undefined } | undefined;

  constructor(private readonly deps: OwnerLanguageDeps) {}

  /** What the recent conversations say, or nothing when they do not say. */
  detected(): string | undefined {
    const now = this.deps.clock.now();
    if (this.cached !== undefined && now - this.cached.at < REFRESH_MS) return this.cached.code;
    let code: string | undefined;
    try {
      const recent = [...this.deps.chats.list({ archived: false })]
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, CHATS);
      const texts = recent.flatMap((chat) =>
        this.deps.chats
          .getMessages(chat.id, { limit: MESSAGES_PER_CHAT })
          .filter((message) => message.role === 'user')
          .map((message) => message.content.slice(0, MAX_MESSAGE_CHARS)),
      );
      code = detectLanguage(texts);
    } catch {
      code = this.cached?.code;
    }
    this.cached = { at: now, code };
    return code;
  }

  current(): string {
    const chosen = this.deps.chosen();
    return chosen !== '' ? chosen : this.detected() ?? 'en';
  }
}
