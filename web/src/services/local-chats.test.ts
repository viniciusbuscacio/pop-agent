// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChatDTO } from '@pop-agent/shared';
import { chatsService } from './chats';
import { localChats } from './local-chats';

vi.mock('./chats', () => ({ chatsService: { create: vi.fn() } }));

beforeEach(() => { localChats.clear(); vi.mocked(chatsService.create).mockReset(); });

it('starts a conversation on the device and has the server adopt it once', async () => {
  const chat = localChats.start('New chat');
  expect(chat.id).toMatch(/^chat-[A-Za-z0-9]{11}$/);
  expect(localChats.has(chat.id)).toBe(true);
  expect(JSON.parse(localStorage.getItem('pop-agent.localChats') ?? '[]')).toHaveLength(1);

  const adopted = vi.fn();
  localChats.onAdopted(adopted);
  vi.mocked(chatsService.create).mockResolvedValue({ ...chat, title: 'Chat 7' } as ChatDTO);
  await Promise.all([localChats.ensure(chat.id), localChats.ensure(chat.id)]);

  expect(chatsService.create).toHaveBeenCalledTimes(1);
  expect(chatsService.create).toHaveBeenCalledWith(chat.id, undefined);
  expect(adopted).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chat 7' }));
  expect(localChats.has(chat.id)).toBe(false);
});

it('keeps the conversation when the server is still unreachable', async () => {
  const chat = localChats.start('New chat');
  vi.mocked(chatsService.create).mockRejectedValue(new TypeError('offline'));
  await expect(localChats.ensure(chat.id)).rejects.toThrow('offline');
  await localChats.ensureAll();
  expect(localChats.has(chat.id)).toBe(true);
});
