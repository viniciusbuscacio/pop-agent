// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChatDTO } from '@pop-agent/shared';
import { useChatStore } from './chat';
import { chatsService } from '../services/chats';
import * as sidebar from '../services/sidebar-context';
import { outbox, OutboxUnavailable } from '../services/outbox';
import { selectLocalConnection } from '../services/local-connection-selection';
import { session } from '../services/session';

vi.mock('../services/chats', () => ({ chatsService: { send: vi.fn() } }));
vi.mock('../services/chat-cache', () => ({ chatCache: { get: vi.fn(async () => undefined), put: vi.fn(async () => {}), clear: vi.fn() } }));

const chat = { id: 'c', title: 'Chat', provider: 'p', model: 'm' } as ChatDTO;

beforeEach(() => {
  localStorage.clear();
  useChatStore.getState().reset();
  useChatStore.setState({ chats: [chat] });
  session.start('token', true);
  vi.mocked(chatsService.send).mockReset().mockResolvedValue({ runId: 'run', userMessageId: 'user' });
});

it('saves a message on the device instead of calling the server directly', async () => {
  const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows Chrome/125 Safari/537.36 Edg/125');
  selectLocalConnection('work-computer');
  const enqueue = vi.spyOn(outbox, 'enqueue').mockResolvedValue();
  await useChatStore.getState().deliver('c', 'hello');
  agent.mockRestore();
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
    chatId: 'c', namespace: 'owner', localConnection: 'work-computer',
    client: expect.objectContaining({ browserFamily: 'edge' }), payload: expect.objectContaining({ text: 'hello' }),
  }));
  expect(chatsService.send).not.toHaveBeenCalled();
});

it.each([null, 'first-computer'])('keeps the captured route (%s) on direct fallback', async (captured) => {
  selectLocalConnection(captured ?? undefined);
  vi.spyOn(outbox, 'enqueue').mockImplementation(async () => {
    selectLocalConnection('new-choice');
    throw new OutboxUnavailable('blocked');
  });
  await useChatStore.getState().deliver('c', 'hello');
  expect(chatsService.send).toHaveBeenCalledWith('c', 'hello', [], [], 'steer', 'normal', captured, undefined);
  expect(useChatStore.getState().live.c?.runId).toBe('run');
});

it('hands a recording back to the composer rather than sending it untranscribed', async () => {
  vi.spyOn(outbox, 'enqueue').mockRejectedValue(new OutboxUnavailable('blocked'));
  const voice = { name: 'voice.webm', type: 'audio/webm', dataUri: 'data:audio/webm;base64,YQ==', voice: true };
  await expect(useChatStore.getState().deliver('c', '', [], [], 'steer', 'normal', voice)).rejects.toBeInstanceOf(OutboxUnavailable);
  expect(chatsService.send).not.toHaveBeenCalled();
});

it('freezes the per-send snapshot before enqueue and reuses it on storage fallback', async () => {
  const first = { browser: 'chrome' as const, tabs: { titles: ['One', 'Two'], activeIndex: 1, omitted: 0 } };
  const capture = vi.spyOn(sidebar, 'captureSidebarContext').mockResolvedValueOnce(first);
  const enqueue = vi.spyOn(outbox, 'enqueue').mockRejectedValue(new OutboxUnavailable('blocked'));
  await useChatStore.getState().deliver('c', 'hello');
  expect(capture).toHaveBeenCalledTimes(1);
  expect(enqueue.mock.lastCall?.[0].payload.sidebarContext).toEqual(first);
  expect(vi.mocked(chatsService.send).mock.lastCall?.[7]).toEqual(first);
  capture.mockRestore();
});
