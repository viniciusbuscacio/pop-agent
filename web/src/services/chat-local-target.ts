import { chatsService } from './chats';
import { localChats } from './local-chats';
import { session } from './session';
import { t } from '../i18n';

type Target = { machineId: string | null };
const confirmed = new Map<string, Target>();
let generation = -1;
function snapshots() {
  if (generation !== session.generation()) { confirmed.clear(); generation = session.generation(); }
  return confirmed;
}
// An unconfirmed client may propose server-only, but the server must compare it
// with the durable preference before accepting. Never infer a local machine.
export async function expectedChatTarget(chatId: string): Promise<string | null> {
  return ((await pendingTargetChange(chatId)) ?? snapshots().get(chatId))?.machineId ?? null;
}
const writes = new Map<string, Promise<Target>>();
const key = (chatId: string) => `${session.generation()}:${chatId}`;

/** A send initiated just after a selection must not overtake its PUT. */
export function pendingTargetChange(chatId: string): Promise<Target> | undefined {
  return writes.get(key(chatId));
}

export async function readChatTarget(chatId: string, signal: AbortSignal): Promise<Target> {
  // A chat may have just been opened locally, or reopened while a write is pending.
  const pending = pendingTargetChange(chatId);
  if (pending) await pending.catch(() => undefined);
  if (localChats.has(chatId)) return { machineId: null };
  const id = key(chatId);
  const result = await chatsService.localTarget(chatId, signal);
  if (!signal.aborted && id === key(chatId)) snapshots().set(chatId, result);
  return result;
}

export function changeChatTarget(chatId: string, machineId: string | null): Promise<Target> {
  const id = key(chatId);
  if (writes.has(id)) return Promise.reject(new Error(t('chat.target.saving')));
  const request = (async () => {
    await localChats.ensure(chatId);
    if (id !== key(chatId)) throw new DOMException('Session ended', 'AbortError');
    const target = await chatsService.setLocalTarget(chatId, machineId);
    if (id !== key(chatId)) throw new DOMException('Session ended', 'AbortError');
    snapshots().set(chatId, target);
    return target;
  })().finally(() => writes.delete(id));
  writes.set(id, request);
  return request;
}
