import type { ChatDTO } from '@pop-agent/shared';
import { chatsService } from './chats';
import { ApiError } from './api';
import { session } from './session';
import { useNotificationsStore } from '../store/notifications';
import { t } from '../i18n';

/** Locally started conversations keep their id when the server adopts them. */
const KEY = 'pop-agent.localChats';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const creating = new Map<string, { generation: number; promise: Promise<void>; controller: AbortController }>();
let lifetime = 0;
let adopted: (chat: ChatDTO) => void = () => undefined;

function read(): ChatDTO[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed as ChatDTO[] : [];
  } catch { return []; }
}
function write(chats: ChatDTO[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(chats)); } catch { /* memory only this session */ }
}
let cache: ChatDTO[] | undefined;
const all = (): ChatDTO[] => (cache ??= read());

/** One caller's deadline must not cancel adoption shared with another caller. */
function waitFor(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export const localChats = {
  list: (): ChatDTO[] => all(),
  has: (id: string): boolean => all().some(chat => chat.id === id),
  onAdopted(listener: (chat: ChatDTO) => void): void { adopted = listener; },
  start(title: string): ChatDTO {
    const random = crypto.getRandomValues(new Uint8Array(11));
    // 62 does not divide 256; the tiny bias is irrelevant for an id nobody guesses.
    const id = `chat-${Array.from(random, byte => ALPHABET[byte % ALPHABET.length]).join('')}`;
    const now = new Date().toISOString();
    const chat: ChatDTO = { id, title, model: '', provider: '', archived: false, pinned: false, executionMode: 'normal', createdAt: now, updatedAt: now, preview: '' };
    cache = [...all(), chat]; write(cache);
    return chat;
  },
  /** An authoritative snapshot/event already owns this id, including deletion. */
  forget(id: string): void {
    if (!localChats.has(id)) return;
    cache = all().filter(entry => entry.id !== id); write(cache);
  },
  /** Creates once per id/session, including completion effects. Safe to repeat. */
  async ensure(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const generation = session.generation();
    const started = lifetime;
    let pending = creating.get(id);
    if (pending && pending.generation !== generation) {
      pending.controller.abort();
      creating.delete(id);
      pending = undefined;
    }
    if (!pending) {
      if (!localChats.has(id)) return;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const current = () => generation === session.generation() && !controller.signal.aborted;
      const promise = chatsService.create(id, controller.signal).then(chat => {
        if (!current()) throw new DOMException('Session ended', 'AbortError');
        // SSE (possibly followed by rename/archive/delete) may beat this reply.
        if (localChats.has(id)) {
          localChats.forget(id);
          adopted(chat);
        }
      }).catch((error: unknown) => {
        if (current() && error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)) {
          useNotificationsStore.getState().notify(error.message, {
            label: t('chat.tryAgain'), run: () => {
              if (generation === session.generation()) return localChats.adopt(id);
            },
          });
        }
        throw error;
      }).finally(() => {
        clearTimeout(timer);
        if (creating.get(id)?.promise === promise) creating.delete(id);
      });
      pending = { generation, promise, controller };
      creating.set(id, pending);
    }
    await waitFor(pending.promise, signal);
    if (generation !== session.generation() || started !== lifetime) throw new DOMException('Session ended', 'AbortError');
  },
  /** Background failure retains the local record; permanent refusals get a retry notice. */
  async adopt(id: string): Promise<void> {
    await localChats.ensure(id).catch(() => undefined);
  },
  async ensureAll(): Promise<void> {
    const generation = session.generation();
    const started = lifetime;
    for (const chat of [...all()]) {
      await localChats.adopt(chat.id);
      if (generation !== session.generation() || started !== lifetime) return;
    }
  },
  pause(): void {
    lifetime++;
    for (const pending of creating.values()) pending.controller.abort();
    creating.clear();
  },
  clear(): void { localChats.pause(); cache = []; write(cache); },
};
