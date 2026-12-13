// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import type { MessageReceiptResponse } from '@pop-agent/shared';
import { Outbox, OutboxUnavailable, DELIVERY_WINDOW_MS, deliveryStatus, retryDelay, type OutboxTransport } from './outbox';
import { OUTBOX_OWNER, type OutboxItem, type OutboxStorage } from './outbox-storage';
import { session } from './session';
import { localChats } from './local-chats';
import { chatsService } from './chats';

vi.mock('./health', () => ({ healthMonitor: { subscribe: () => () => undefined, reportUnreachable: vi.fn() } }));

const flush = async () => { for (let i = 0; i < 35; i++) await Promise.resolve(); };
let stop = () => {};
let rows: Map<string, OutboxItem>;
let storage: OutboxStorage;
let network: OutboxTransport;
let box: Outbox;
const namespace = OUTBOX_OWNER;
const accepted = (clientMessageId: string, receipt: MessageReceiptResponse['receipt']): MessageReceiptResponse => ({ accepted: true, clientMessageId, receipt });
function item(id = 'one'): OutboxItem {
  return { id, namespace, chatId: 'chat', createdAt: Date.now(), windowStartedAt: Date.now(), deadline: Date.now() + DELIVERY_WINDOW_MS,
    payload: { clientMessageId: id, text: 'saved text', executionMode: 'plan', delivery: 'follow_up', attachments: [{ name: 'photo', type: 'image/png', dataUri: 'data:image/png;base64,YQ==' }] },
    localConnection: 'machine-a', client: { kind: 'pwa', platform: 'ios', timeZone: 'Europe/London' }, attempts: 0, nextAttemptAt: Date.now() };
}
function start() { stop = box.start(namespace, vi.fn()); }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  session.start('test-token', true);
  rows = new Map();
  storage = {
    list: vi.fn(async ns => [...rows.values()].filter(row => row.namespace === ns).sort((a, b) => a.createdAt - b.createdAt)),
    put: vi.fn(async row => { rows.set(row.id, structuredClone(row)); }),
    remove: vi.fn(async (_ns, id) => { rows.delete(id); }),
    clear: vi.fn(async () => { rows.clear(); }),
  };
  network = {
    ensureChat: vi.fn(async () => undefined),
    transcribe: vi.fn(async () => 'transcribed words'),
    send: vi.fn(async (row: OutboxItem) => accepted(row.id, { kind: 'run', runId: 'run', userMessageId: 'user' })),
  };
  box = new Outbox(storage, network);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => { stop(); localChats.clear(); session.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('durable foreground chat delivery', () => {
  it('clears local chat metadata before a delayed sign-out storage clear', async () => {
    const old = localChats.start('Old session');
    let finish!: () => void;
    storage.clear = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const clearing = box.discardAll();
    expect(localChats.has(old.id)).toBe(false);
    session.start('next-session', false);
    const next = localChats.start('Next session');
    finish();
    await clearing;
    expect(localChats.has(next.id)).toBe(true);
  });
  it('still clears local chat metadata if sign-out storage clearing fails', async () => {
    const chat = localChats.start('New chat');
    storage.clear = vi.fn(async () => { throw new Error('Storage denied'); });
    await expect(box.discardAll()).rejects.toThrow('Storage denied');
    expect(localChats.has(chat.id)).toBe(false);
  });
  it('waits for an in-flight same-id background adoption before sending queued input', async () => {
    const chat = localChats.start('New chat');
    let finish!: (value: typeof chat) => void;
    const create = vi.spyOn(chatsService, 'create').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const adoption = localChats.adopt(chat.id);
    network.ensureChat = (id, signal) => localChats.ensure(id, signal);
    start();
    await box.enqueue({ ...item(), chatId: chat.id });
    await flush();
    expect(network.send).not.toHaveBeenCalled();
    expect(rows.has('one')).toBe(true);
    finish(chat);
    await adoption;
    await flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(chat.id, expect.any(AbortSignal));
    expect(network.send).toHaveBeenCalledTimes(1);
    expect(rows.get('one')?.receipt?.accepted).toBe(true);
    localChats.clear();
  });
  it('commits text/photos/mode/origin before sending and never resends accepted input', async () => {
    network.send = vi.fn(async (row: OutboxItem) => {
      expect(rows.get(row.id)?.payload).toEqual(row.payload);
      expect(row.client.timeZone).toBe('Europe/London');
      return accepted(row.id, { kind: 'llm_stopped', userMessageId: 'user' });
    });
    start(); await box.enqueue(item()); await flush();
    expect(rows.get('one')?.receipt?.receipt.kind).toBe('llm_stopped');
    await box.resend('one'); await box.tick();
    expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('commits raw voice before transcription, then transcript before message send', async () => {
    const row = item(); row.voice = { name: 'voice', type: 'audio/webm', dataUri: 'data:audio/webm;base64,YQ==', voice: true };
    row.payload.attachments?.push(row.voice);
    network.transcribe = vi.fn(async value => { expect(rows.get(value.id)?.voice).toEqual(row.voice); expect(network.send).not.toHaveBeenCalled(); return 'words'; });
    network.send = vi.fn(async (value: OutboxItem) => { expect(rows.get(value.id)?.transcript).toBe('words'); expect(value.payload.text).toBe('saved text\nwords'); return accepted(value.id, { kind: 'queued', queuedMessageId: 'queued' }); });
    start(); await box.enqueue(row); await flush();
    expect(network.transcribe).toHaveBeenCalledTimes(1); expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('survives reload without resetting the deadline; expired FIFO head blocks later sends', async () => {
    const first = item();
    first.payload.sidebarContext = { browser: 'edge', tabs: { titles: ['Original'], activeIndex: 0, omitted: 0 } };
    rows.set(first.id, first);
    const second = item('two'); second.createdAt++; second.deadline += DELIVERY_WINDOW_MS; rows.set(second.id, second);
    vi.setSystemTime(first.deadline + 1); start(); await flush();
    expect(network.send).not.toHaveBeenCalled();
    expect(deliveryStatus(first, Date.now(), true)).toBe('Not sent after two days without the server.');
    await box.resend(first.id); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
    expect(rows.get(first.id)?.payload).toEqual(first.payload);
    expect(rows.get(first.id)?.deadline).toBe(Date.now() + DELIVERY_WINDOW_MS);
    await box.tick(); await flush(); expect(network.send).toHaveBeenCalledTimes(2);
  });
  it('stops retries when the two-day window ends, distinguishes an unknown ACK, and does not cancel runs', async () => {
    network.send = vi.fn(async () => { throw new TypeError('network lost'); });
    start(); await box.enqueue(item()); await flush();
    expect(rows.get('one')?.uncertain).toBe(true);
    expect(deliveryStatus(rows.get('one')!, 24_999, true)).toBe('Working…');
    expect(deliveryStatus(rows.get('one')!, 25_000, true)).toBe('Trying to reconnect…');
    vi.setSystemTime(10_000 + DELIVERY_WINDOW_MS + 1); await box.tick();
    expect(network.send).toHaveBeenCalledTimes(1); expect(rows.has('one')).toBe(true);
  });
  it('preserves a definite rejection and blocks the FIFO without automatic retries', async () => {
    network.send = vi.fn(async () => { throw new ApiError('chat_archived', 'Chat archived', 409); });
    start(); await box.enqueue(item()); await flush();
    expect(rows.get('one')?.blocked).toBe(true);
    expect(deliveryStatus(rows.get('one')!, Date.now(), false)).toBe('Not sent: Chat archived');
    await box.enqueue(item('two')); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('discards a refused message so the next one in that chat is sent', async () => {
    network.send = vi.fn().mockRejectedValueOnce(new ApiError('chat_archived', 'Chat archived', 409))
      .mockImplementation(async (row: OutboxItem) => accepted(row.id, { kind: 'run', runId: 'run', userMessageId: 'user' }));
    start(); await box.enqueue(item()); await flush(); await box.enqueue(item('two')); await flush();
    await box.discard('one'); await flush();
    expect(rows.has('one')).toBe(false);
    expect(rows.get('two')?.receipt?.receipt.kind).toBe('run');
  });
  it('spaces attempts out as the outage lasts, retries at once when the network returns, and lets a waiting message be discarded', async () => {
    expect(retryDelay(0, 0)).toBe(1_000); expect(retryDelay(9, 60_000)).toBe(10_000);
    expect(retryDelay(9, 300_000)).toBe(60_000); expect(retryDelay(9, 3_600_000)).toBe(300_000);
    expect(DELIVERY_WINDOW_MS).toBe(172_800_000);
    network.send = vi.fn(async () => { throw new TypeError('network lost'); });
    start(); await box.enqueue(item()); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
    await box.tick(); expect(network.send).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online')); await flush();
    expect(network.send).toHaveBeenCalledTimes(2);
    await box.discard('one');
    expect(rows.has('one')).toBe(false);
  });
  it('quota failure rejects the save and does not attempt network delivery', async () => {
    storage.put = vi.fn(async () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); });
    start(); await expect(box.enqueue(item())).rejects.toBeInstanceOf(OutboxUnavailable);
    expect(network.send).not.toHaveBeenCalled();
  });
  it('reconciles an SSE acceptance even if the HTTP acknowledgement was lost', async () => {
    network.send = vi.fn(async () => { throw new TypeError('network lost'); });
    start(); await box.enqueue(item()); await flush();
    await box.reconcile('chat', ['one']); await box.tick();
    expect(rows.size).toBe(0); expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('keeps unsent messages through an expired session and sends them after the next sign-in', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    start(); await box.enqueue(item()); await flush(); stop();
    session.clear();
    start(); await flush(); expect(network.send).not.toHaveBeenCalled(); expect(rows.size).toBe(1); stop();
    session.start('another-token', true);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    start(); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
    expect(rows.get('one')?.receipt?.receipt.kind).toBe('run');
  });
  it('says Connected once the server answers again, and discards everything on an explicit sign-out', async () => {
    const waiting = { ...item(), attempts: 2 };
    expect(deliveryStatus(waiting, waiting.windowStartedAt + 20_000, false)).toBe('Connected');
    expect(deliveryStatus(item(), Date.now() + 20_000, false)).toBe('Working…');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    start(); await box.enqueue(item()); await flush();
    await box.discardAll();
    expect(rows.size).toBe(0); expect(box.snapshot()).toEqual([]);
  });
  it('retains foreground-only behavior and freezes the original context on retry', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    start(); await box.enqueue(item()); await flush(); expect(network.send).not.toHaveBeenCalled();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await box.tick(); expect(network.send).toHaveBeenCalledWith(expect.objectContaining({ localConnection: 'machine-a', payload: expect.objectContaining({ executionMode: 'plan' }) }), expect.any(AbortSignal));
  });
});


describe('outbox concurrency safety', () => {
  it('commits another message without waiting for a network-held delivery lock', async () => {
    const tails = new Map<string, Promise<unknown>>();
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue({ request: (name: string, action: () => Promise<unknown>) => {
        const next = (tails.get(name) ?? Promise.resolve()).then(action);
        tails.set(name, next.catch(() => undefined)); return next;
      } } as unknown as LockManager);
    let acknowledge!: () => void;
    network.send = vi.fn((row: OutboxItem) => new Promise<MessageReceiptResponse>(resolve => { acknowledge = () => resolve(accepted(row.id, { kind: 'run', runId: 'r', userMessageId: 'u' })); }));
    start(); await box.enqueue(item()); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
    await box.enqueue(item('two'));
    expect(rows.has('two')).toBe(true);
    acknowledge(); await flush(); vi.unstubAllGlobals();
  });
  it('retains uncertainty after a later permanent rejection', async () => {
    network.send = vi.fn().mockRejectedValueOnce(new TypeError('lost acknowledgement'))
      .mockRejectedValueOnce(new ApiError('message_id_conflict', 'Conflicting input', 409));
    start(); await box.enqueue(item()); await flush();
    vi.setSystemTime(12_000); await box.tick();
    expect(rows.get('one')).toMatchObject({ uncertain: true, blocked: true });
  });
});
