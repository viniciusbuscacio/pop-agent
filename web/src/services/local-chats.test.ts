// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatDTO } from '@pop-agent/shared';
import { chatsService } from './chats';
import { localChats } from './local-chats';
import { session } from './session';
import { ApiError } from './api';
import { useNotificationsStore } from '../store/notifications';

vi.mock('./chats', () => ({ chatsService: { create: vi.fn() } }));
const adopted = vi.fn();
beforeEach(() => {
  localChats.clear();
  localChats.onAdopted(adopted);
  adopted.mockReset();
  vi.mocked(chatsService.create).mockReset();
  useNotificationsStore.getState().dismiss();
});
afterEach(() => { localChats.clear(); vi.restoreAllMocks(); vi.useRealTimers(); });

function pendingCreation() {
  let finish!: (chat: ChatDTO) => void;
  vi.mocked(chatsService.create).mockReturnValue(new Promise<ChatDTO>(resolve => { finish = resolve; }));
  return (chat: ChatDTO) => finish(chat);
}

it('starts a conversation on the device and has the server adopt it once', async () => {
  const chat = localChats.start('New chat');
  expect(chat.id).toMatch(/^chat-[A-Za-z0-9]{11}$/);
  expect(localChats.has(chat.id)).toBe(true);
  expect(JSON.parse(localStorage.getItem('pop-agent.localChats') ?? '[]')).toHaveLength(1);
  vi.mocked(chatsService.create).mockResolvedValue({ ...chat, title: 'Chat 7' });
  await Promise.all([localChats.ensure(chat.id), localChats.ensure(chat.id), localChats.ensureAll()]);

  expect(chatsService.create).toHaveBeenCalledTimes(1);
  expect(chatsService.create).toHaveBeenCalledWith(chat.id, expect.any(AbortSignal));
  expect(adopted).toHaveBeenCalledTimes(1);
  expect(adopted).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chat 7' }));
  expect(localChats.has(chat.id)).toBe(false);
});

it('keeps failed adoption locally and retries the same id later', async () => {
  const chat = localChats.start('New chat');
  vi.mocked(chatsService.create).mockRejectedValue(new TypeError('offline'));
  await expect(localChats.ensure(chat.id)).rejects.toThrow('offline');
  await localChats.ensureAll();
  expect(localChats.has(chat.id)).toBe(true);
  expect(useNotificationsStore.getState().toast).toBeUndefined();
  vi.mocked(chatsService.create).mockResolvedValue(chat);
  await localChats.ensureAll();
  expect(localChats.has(chat.id)).toBe(false);
  expect(chatsService.create).toHaveBeenLastCalledWith(chat.id, expect.any(AbortSignal));
});

it('surfaces a permanent refusal with a same-id retry action', async () => {
  const chat = localChats.start('New chat');
  vi.mocked(chatsService.create).mockRejectedValue(new ApiError('refused', 'Creation refused', 403));
  await localChats.adopt(chat.id);
  expect(localChats.has(chat.id)).toBe(true);
  const toast = useNotificationsStore.getState().toast;
  expect(toast?.message).toBe('Creation refused');
  vi.mocked(chatsService.create).mockResolvedValue(chat);
  await toast?.action?.run();
  expect(localChats.has(chat.id)).toBe(false);
  expect(chatsService.create).toHaveBeenCalledTimes(2);
});

it('bounds a hung adoption and permits a later retry', async () => {
  vi.useFakeTimers();
  const chat = localChats.start('New chat');
  vi.mocked(chatsService.create).mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }));
  const adoption = localChats.adopt(chat.id);
  await vi.advanceTimersByTimeAsync(20_000);
  await adoption;
  expect(localChats.has(chat.id)).toBe(true);
  vi.mocked(chatsService.create).mockResolvedValue(chat);
  await localChats.ensure(chat.id);
  expect(adopted).toHaveBeenCalledTimes(1);
});

it('lets an outbox waiter abort without cancelling shared background adoption', async () => {
  const chat = localChats.start('New chat');
  const finish = pendingCreation();
  const background = localChats.adopt(chat.id);
  const controller = new AbortController();
  const waiting = localChats.ensure(chat.id, controller.signal);
  controller.abort();
  await expect(waiting).rejects.toThrow('Aborted');
  expect(vi.mocked(chatsService.create).mock.calls[0]?.[1]?.aborted).toBe(false);
  finish(chat);
  await background;
  expect(adopted).toHaveBeenCalledTimes(1);
});

it.each(['clear', 'pause', 'session'] as const)('discards late adoption after %s', async boundary => {
  const chat = localChats.start('New chat');
  const finish = pendingCreation();
  const background = localChats.adopt(chat.id);
  if (boundary === 'clear') localChats.clear();
  else if (boundary === 'pause') localChats.pause();
  else session.clear();
  finish(chat);
  await background;
  expect(adopted).not.toHaveBeenCalled();
  expect(localChats.has(chat.id)).toBe(boundary !== 'clear');
});

it('does not share an obsolete promise with a new sign-in, or remove its replacement', async () => {
  const chat = localChats.start('New chat');
  const finishOld = pendingCreation();
  const old = localChats.adopt(chat.id);
  session.start('new-session', false);
  const finishNew = pendingCreation();
  const current = localChats.ensure(chat.id);
  finishOld(chat);
  await old;
  const shared = localChats.ensure(chat.id);
  expect(chatsService.create).toHaveBeenCalledTimes(2);
  finishNew(chat);
  await Promise.all([current, shared]);
  expect(adopted).toHaveBeenCalledTimes(1);
});

it('stops the remainder of a background round after teardown', async () => {
  const first = localChats.start('First');
  localChats.start('Second');
  const finish = pendingCreation();
  const round = localChats.ensureAll();
  localChats.pause();
  finish(first);
  await round;
  expect(chatsService.create).toHaveBeenCalledTimes(1);
  expect(localChats.list()).toHaveLength(2);
});

it('keeps creation usable in memory when localStorage is denied', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage denied'); });
  const chat = localChats.start('New chat');
  expect(localChats.has(chat.id)).toBe(true);
  vi.mocked(chatsService.create).mockResolvedValue(chat);
  await localChats.ensure(chat.id);
  expect(adopted).toHaveBeenCalledWith(chat);
  expect(localChats.has(chat.id)).toBe(false);
});
