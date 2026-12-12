// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AttachmentDTO, MessageDTO, QueuedMessageDTO } from '@pop-agent/shared';
import { startOutbox } from './outbox-sync';
import { outbox } from './outbox';
import type { OutboxItem } from './outbox-storage';
import { useChatStore } from '../store/chat';
import { localChats } from './local-chats';
import { chatsService } from './chats';
import { healthMonitor } from './health';
import { session } from './session';

vi.mock('./outbox', () => ({
  outboxOwner: () => 'owner',
  outbox: { start: vi.fn(() => () => undefined), snapshot: vi.fn(() => []), subscribe: () => () => undefined, reconcile: vi.fn() },
  OutboxUnavailable: class extends Error {}, DELIVERY_WINDOW_MS: 1,
}));
vi.mock('./chats', () => ({ chatsService: { create: vi.fn(), messages: vi.fn() } }));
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
  vi.mocked(chatsService.messages).mockReset();
  vi.mocked(outbox.snapshot).mockReturnValue([]);
  vi.mocked(outbox.reconcile).mockReset().mockResolvedValue(undefined);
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

const photo: AttachmentDTO = { name: 'paste.png', type: 'image/png', dataUri: 'data:image/png;base64,b2xk' };
const metadata = { ...photo, dataUri: '' };
const edited = { ...photo, dataUri: 'data:image/png;base64,bmV3' };
const message: MessageDTO = { id: 'server-row', chatId: 'chat', clientMessageId: 'send', role: 'user', content: '',
  thinking: '', tools: [], createdAt: 'now', attachments: [photo] };
const queued: QueuedMessageDTO = { id: 'queue-row', chatId: 'chat', clientMessageId: 'send', text: '', deliveryMode: 'steer',
  createdAt: 'now', updatedAt: 'later', attachments: [edited], filePaths: [] };
function localItem(attachments: AttachmentDTO[]): OutboxItem {
  return { id: 'send', chatId: 'chat', namespace: 'owner', createdAt: 0, windowStartedAt: 0, deadline: 1, attempts: 0,
    nextAttemptAt: 0, payload: { clientMessageId: 'send', text: '', attachments }, localConnection: null,
    client: { kind: 'web', platform: 'web', timeZone: 'UTC' } };
}

it('hands off an attachment-only send to its confirmed row and retains only matching bodies on later metadata reads', async () => {
  const item = localItem([photo]);
  vi.mocked(outbox.snapshot).mockReturnValue([item]);
  vi.mocked(chatsService.messages).mockImplementation(async (_id, _before, textOnly) => ({ messages: [
    { ...message, content: textOnly ? 'updated text' : '', attachments: textOnly ? [metadata] : [photo] },
    ...(textOnly ? [{ ...message, id: 'different-message', attachments: [metadata] }] : []),
  ] }));
  vi.mocked(outbox.reconcile).mockImplementation(async () => {
    expect(useChatStore.getState().messages.chat?.[0]?.attachments).toEqual([photo]);
    vi.mocked(outbox.snapshot).mockReturnValue([]);
  });
  stop = startOutbox();
  vi.mocked(outbox.start).mock.lastCall![1](item);
  await vi.waitFor(() => expect(outbox.snapshot()).toEqual([]));
  expect(chatsService.messages).toHaveBeenCalledExactlyOnceWith('chat', undefined, false, undefined);
  await useChatStore.getState().openChat('chat', true);
  expect(chatsService.messages).toHaveBeenLastCalledWith('chat', undefined, true, undefined);
  expect(useChatStore.getState().messages.chat).toMatchObject([
    { content: 'updated text', attachments: [photo] }, { id: 'different-message', attachments: [metadata] },
  ]);
});

it('resolves a metadata-first queue confirmation before reconciliation without copying stale local upload bytes', async () => {
  vi.mocked(outbox.snapshot).mockReturnValue([localItem([photo])]);
  vi.mocked(chatsService.messages).mockImplementation(async (_id, _before, textOnly) => ({ messages: [],
    pending: [{ ...queued, attachments: textOnly ? [metadata] : [edited] }],
  }));
  stop = startOutbox();
  await useChatStore.getState().openChat('chat', true);
  expect(vi.mocked(chatsService.messages).mock.calls.map(call => call[2])).toEqual([true, false]);
  expect(outbox.reconcile).toHaveBeenCalledExactlyOnceWith('chat', ['send']);
  expect(useChatStore.getState().pending.chat?.[0]?.attachments).toEqual([edited]);
  vi.mocked(outbox.snapshot).mockReturnValue([]);
  // Off-screen queue metadata cannot prove same-name bytes are still current.
  await useChatStore.getState().openChat('chat', true);
  expect(useChatStore.getState().pending.chat?.[0]?.attachments).toEqual([metadata]);
});

it('keeps a text-only receipt lightweight unless it could strip an existing queue preview', async () => {
  const item = localItem([]);
  stop = startOutbox();
  const receipt = vi.mocked(outbox.start).mock.lastCall![1];
  vi.mocked(chatsService.messages).mockResolvedValue({ messages: [] });
  receipt(item);
  await vi.waitFor(() => expect(useChatStore.getState().messages.chat).toEqual([]));
  expect(chatsService.messages).toHaveBeenCalledExactlyOnceWith('chat', undefined, true, undefined);
  useChatStore.setState({ pending: { chat: [{ ...queued, attachments: [photo] }] } });
  vi.mocked(chatsService.messages).mockResolvedValue({ messages: [], pending: [queued] });
  receipt(item);
  await vi.waitFor(() => expect(useChatStore.getState().pending.chat).toEqual([queued]));
  expect(chatsService.messages).toHaveBeenLastCalledWith('chat', undefined, false, undefined);
});

it('does not download an upload again if the run-started event already delivered the settled body', async () => {
  stop = startOutbox();
  useChatStore.getState().apply({ kind: 'run-started', chatId: 'chat', runId: 'run', user: message });
  vi.mocked(chatsService.messages).mockResolvedValue({ messages: [{ ...message, attachments: [metadata] }] });
  vi.mocked(outbox.start).mock.lastCall![1](localItem([photo]));
  await vi.waitFor(() => expect(useChatStore.getState().live.chat).toBeUndefined());
  expect(chatsService.messages).toHaveBeenCalledExactlyOnceWith('chat', undefined, true, undefined);
  expect(useChatStore.getState().messages.chat?.[0]?.attachments).toEqual([photo]);
});
