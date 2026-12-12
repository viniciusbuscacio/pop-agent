// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChatDTO } from '@pop-agent/shared';
import { useChatStore } from './chat';
import { chatsService } from '../services/chats';
import { outbox, OutboxUnavailable } from '../services/outbox';
import { session } from '../services/session';

vi.mock('../services/chats', () => ({ chatsService: { send: vi.fn() } }));
vi.mock('../services/chat-cache', () => ({ chatCache: { get: vi.fn(async () => undefined), put: vi.fn(async () => {}), clear: vi.fn() } }));

const chat = { id: 'c', title: 'Chat', provider: 'p', model: 'm' } as ChatDTO;

beforeEach(() => {
  useChatStore.getState().reset();
  useChatStore.setState({ chats: [chat] });
  session.start('token', true);
  vi.mocked(chatsService.send).mockReset().mockResolvedValue({ runId: 'run', userMessageId: 'user' });
});

it('saves a message on the device instead of calling the server directly', async () => {
  const enqueue = vi.spyOn(outbox, 'enqueue').mockResolvedValue();
  await useChatStore.getState().deliver('c', 'hello');
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'c', namespace: 'owner', payload: expect.objectContaining({ text: 'hello' }) }));
  expect(chatsService.send).not.toHaveBeenCalled();
});

it('sends the direct way when the device cannot store the message', async () => {
  vi.spyOn(outbox, 'enqueue').mockRejectedValue(new OutboxUnavailable('blocked'));
  await useChatStore.getState().deliver('c', 'hello');
  expect(chatsService.send).toHaveBeenCalledWith('c', 'hello', [], [], 'steer', 'normal', null);
  expect(useChatStore.getState().live.c?.runId).toBe('run');
});

it('hands a recording back to the composer rather than sending it untranscribed', async () => {
  vi.spyOn(outbox, 'enqueue').mockRejectedValue(new OutboxUnavailable('blocked'));
  const voice = { name: 'voice.webm', type: 'audio/webm', dataUri: 'data:audio/webm;base64,YQ==', voice: true };
  await expect(useChatStore.getState().deliver('c', '', [], [], 'steer', 'normal', voice)).rejects.toBeInstanceOf(OutboxUnavailable);
  expect(chatsService.send).not.toHaveBeenCalled();
});
