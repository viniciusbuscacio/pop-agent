import type { ChatDTO } from '@pop-agent/shared';
import { chatsService } from './chats';

/**
 * Conversations started while the server was unreachable. The id is made here
 * and the server adopts it later, so messages saved for the conversation never
 * need re-addressing. Kept in localStorage: a handful of small records that
 * must survive a reload in the lift.
 */
const KEY = 'pop-agent.localChats';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const creating = new Map<string, Promise<ChatDTO>>();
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
  /** Creates the conversation on the server under its local id; safe to repeat. */
  async ensure(id: string, signal?: AbortSignal): Promise<void> {
    if (!localChats.has(id)) return;
    let pending = creating.get(id);
    if (pending === undefined) {
      pending = chatsService.create(id, signal).finally(() => creating.delete(id));
      creating.set(id, pending);
    }
    const chat = await pending;
    cache = all().filter(entry => entry.id !== id); write(cache);
    adopted(chat);
  },
  async ensureAll(): Promise<void> {
    for (const chat of [...all()]) await localChats.ensure(chat.id).catch(() => undefined);
  },
  clear(): void { cache = []; write(cache); },
};
