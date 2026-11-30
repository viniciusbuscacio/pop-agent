// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startOutbox } from './outbox-sync';
import { useChatStore } from '../store/chat';
import { localChats } from './local-chats';
import { chatsService } from './chats';
import { healthMonitor } from './health';
import { session } from './session';

vi.mock('./outbox', () => ({
  outboxOwner: () => 'owner',
  outbox: { start: () => () => undefined, snapshot: () => [], subscribe: () => () => undefined },
  OutboxUnavailable: class extends Error {}, DELIVERY_WINDOW_MS: 1,
}));
vi.mock('./chats', () => ({ chatsService: { create: vi.fn() } }));
vi.mock('./health', () => ({ healthMonitor: { getState: vi.fn(), subscribe: vi.fn() } }));
let healthChanged = () => {};
let stop = () => {};
beforeEach(() => {
  session.start('token', false);
  localChats.clear();
  useChatStore.getState().reset();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.mocked(healthMonitor.getState).mockReturnValue({ kind: 'ok' });
  vi.mocked(healthMonitor.subscribe).mockImplementation(listener => { healthChanged = listener; return () => undefined; });
  vi.mocked(chatsService.create).mockReset();
});
afterEach(() => { stop(); localChats.clear(); session.clear(); vi.restoreAllMocks(); });

it('adopts a new online chat without waiting for health to change', async () => {
  stop = startOutbox();
  let finish!: (value: Awaited<ReturnType<typeof chatsService.create>>) => void;
  vi.mocked(chatsService.create).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const chat = await useChatStore.getState().createChat();
  expect(localChats.has(chat.id)).toBe(true);
  expect(useChatStore.getState().messages[chat.id]).toEqual([]);
  finish({ ...chat, title: 'Chat 1' });
  await localChats.ensure(chat.id);
  expect(useChatStore.getState().chats).toEqual([{ ...chat, title: 'Chat 1' }]);
  expect(chatsService.create).toHaveBeenCalledTimes(1);
});

it('adopts an offline-created chat on health recovery, retaining its id', async () => {
  vi.mocked(healthMonitor.getState).mockReturnValue({ kind: 'offline' });
  stop = startOutbox();
  const chat = await useChatStore.getState().createChat();
  expect(chatsService.create).not.toHaveBeenCalled();
  vi.mocked(chatsService.create).mockResolvedValue({ ...chat, title: 'Chat 1' });
  vi.mocked(healthMonitor.getState).mockReturnValue({ kind: 'ok' });
  healthChanged();
  await localChats.ensure(chat.id);
  expect(useChatStore.getState().chats[0]).toMatchObject({ id: chat.id, title: 'Chat 1' });
  expect(chatsService.create).toHaveBeenCalledTimes(1);
});

it('discards a late response after synchronization teardown without discarding the local retry', async () => {
  stop = startOutbox();
  let finish!: (value: Awaited<ReturnType<typeof chatsService.create>>) => void;
  vi.mocked(chatsService.create).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const chat = await useChatStore.getState().createChat();
  const adoption = localChats.adopt(chat.id);
  stop();
  useChatStore.getState().reset();
  finish({ ...chat, title: 'Chat 1' });
  await adoption;
  expect(useChatStore.getState().chats).toEqual([]);
  expect(localChats.has(chat.id)).toBe(true);
});

it('honors an archived chat returned by an idempotent retry', async () => {
  const chat = localChats.start('New chat');
  vi.mocked(chatsService.create).mockResolvedValue({ ...chat, title: 'Chat 1', archived: true });
  stop = startOutbox();
  await localChats.ensure(chat.id);
  expect(useChatStore.getState().chats).toEqual([]);
  expect(useChatStore.getState().archived[0]).toMatchObject({ id: chat.id, archived: true });
});
