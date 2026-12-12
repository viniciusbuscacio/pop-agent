import type { ClientAppearance } from '../../domain/chat/chat.js';
import type { EventSink } from '../ports/event-sink.js';

/**
 * Which device a conversation was last written from, and what it looks like
 * (docs/specs/Spec-Pop-Style-Guide.md, "Design-system authority").
 *
 * Appearance belongs to each device and is never stored on the server. This
 * is only the last report per conversation, kept in memory, so that when the
 * owner says "switch to the dark theme" the change goes to the device they
 * said it from -- and to no other.
 */

const MAX_CHATS = 500;
export const APPEARANCE_THEMES = ['pop', 'graphite', 'clay', 'midnight', 'forest', 'charcoal-indigo'] as const;

export interface AppearanceChange {
  theme?: string;
  mode?: 'system' | 'light' | 'dark';
}

export type AppearanceChangeResult =
  | { ok: true; theme: string; choice: 'system' | 'light' | 'dark' }
  | { ok: false; reason: 'unknown_device' | 'unknown_theme' };

export class ClientAppearanceRegistry {
  private readonly byChat = new Map<string, ClientAppearance>();

  constructor(private readonly deps: { sink: EventSink }) {}

  /** Records what the device that just wrote in this chat reported; nothing clears it. */
  note(chatId: string, appearance: ClientAppearance | undefined): void {
    // A client that reports no appearance (the terminal, a script) has none
    // to change: the last device that did is no longer the one being talked to.
    this.byChat.delete(chatId);
    if (appearance === undefined) return;
    this.byChat.set(chatId, appearance);
    if (this.byChat.size > MAX_CHATS) {
      const oldest = this.byChat.keys().next().value;
      if (oldest !== undefined) this.byChat.delete(oldest);
    }
  }

  current(chatId: string): ClientAppearance | undefined {
    return this.byChat.get(chatId);
  }

  /** Asks that one device to change. It applies and remembers the change itself. */
  change(chatId: string, change: AppearanceChange): AppearanceChangeResult {
    const current = this.byChat.get(chatId);
    if (current === undefined) return { ok: false, reason: 'unknown_device' };
    if (change.theme !== undefined && !APPEARANCE_THEMES.some((theme) => theme === change.theme)) return { ok: false, reason: 'unknown_theme' };
    const theme = change.theme ?? current.theme;
    const choice = change.mode ?? current.choice;
    this.deps.sink.emit({
      kind: 'appearance-change',
      target: current.target,
      ...(change.theme === undefined ? {} : { theme: change.theme }),
      ...(change.mode === undefined ? {} : { mode: change.mode }),
    });
    // "System" resolves on the device; until it reports again, keep what was on screen.
    this.byChat.set(chatId, { ...current, theme, choice, mode: choice === 'system' ? current.mode : choice });
    return { ok: true, theme, choice };
  }
}
