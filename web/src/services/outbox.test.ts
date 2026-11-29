// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { Outbox, DELIVERY_WINDOW_MS, deliveryStatus, type OutboxTransport } from './outbox';
import type { OutboxItem, OutboxStorage } from './outbox-storage';
import { session } from './session';

vi.mock('./health', () => ({ healthMonitor: { subscribe: () => () => undefined, reportUnreachable: vi.fn() } }));

const flush = async () => { for (let i = 0; i < 35; i++) await Promise.resolve(); };
let stop = () => {};
let rows: Map<string, OutboxItem>;
let storage: OutboxStorage;
let network: OutboxTransport;
let box: Outbox;
let namespace: string;
function item(id = 'one'): OutboxItem {
  return { id, namespace, chatId: 'chat', createdAt: Date.now(), windowStartedAt: Date.now(), deadline: Date.now() + DELIVERY_WINDOW_MS,
    payload: { clientMessageId: id, text: 'saved text', executionMode: 'plan', delivery: 'follow_up', attachments: [{ name: 'photo', type: 'image/png', dataUri: 'data:image/png;base64,YQ==' }] },
    localConnection: 'machine-a', client: { kind: 'pwa', platform: 'ios', timeZone: 'Europe/London' }, attempts: 0, nextAttemptAt: Date.now() };
}
function start() { stop = box.start(namespace, vi.fn()); }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  session.start('test-token', true); namespace = session.filesCacheNamespace()!;
  rows = new Map();
  storage = {
    list: vi.fn(async ns => [...rows.values()].filter(row => row.namespace === ns).sort((a, b) => a.createdAt - b.createdAt)),
    put: vi.fn(async row => { rows.set(row.id, structuredClone(row)); }),
    remove: vi.fn(async (_ns, id) => { rows.delete(id); }),
  };
  network = {
    transcribe: vi.fn(async () => 'transcribed words'),
    send: vi.fn(async row => ({ accepted: true, clientMessageId: row.id, receipt: { kind: 'run', runId: 'run', userMessageId: 'user' } })),
  };
  box = new Outbox(storage, network);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => { stop(); session.clear(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('durable foreground chat delivery', () => {
  it('commits text/photos/mode/origin before sending and never resends accepted input', async () => {
    network.send = vi.fn(async row => {
      expect(rows.get(row.id)?.payload).toEqual(row.payload);
      expect(row.client.timeZone).toBe('Europe/London');
      return { accepted: true, clientMessageId: row.id, receipt: { kind: 'llm_stopped', userMessageId: 'user' } };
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
    network.send = vi.fn(async value => { expect(rows.get(value.id)?.transcript).toBe('words'); expect(value.payload.text).toBe('saved text\nwords'); return { accepted: true, clientMessageId: value.id, receipt: { kind: 'queued', queuedMessageId: 'queued' } }; });
    start(); await box.enqueue(row); await flush();
    expect(network.transcribe).toHaveBeenCalledTimes(1); expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('survives reload without resetting the deadline; expired FIFO head blocks later sends', async () => {
    const first = item(); rows.set(first.id, first);
    const second = item('two'); second.createdAt++; second.deadline += DELIVERY_WINDOW_MS; rows.set(second.id, second);
    vi.setSystemTime(first.deadline + 1); start(); await flush();
    expect(network.send).not.toHaveBeenCalled();
    expect(deliveryStatus(first, Date.now(), true)).toContain('unconfirmed');
    await box.resend(first.id); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
    expect(rows.get(first.id)?.payload).toEqual(first.payload);
    expect(rows.get(first.id)?.deadline).toBe(Date.now() + DELIVERY_WINDOW_MS);
    await box.tick(); await flush(); expect(network.send).toHaveBeenCalledTimes(2);
  });
  it('stops retries at 300 seconds, distinguishes an unknown ACK, and does not cancel runs', async () => {
    network.send = vi.fn(async () => { throw new TypeError('network lost'); });
    start(); await box.enqueue(item()); await flush();
    expect(rows.get('one')?.uncertain).toBe(true);
    expect(deliveryStatus(rows.get('one')!, 24_999, true)).toBe('Working…');
    expect(deliveryStatus(rows.get('one')!, 25_000, true)).toBe('Trying to reconnect…');
    vi.setSystemTime(310_000); await box.tick();
    expect(network.send).toHaveBeenCalledTimes(1); expect(rows.has('one')).toBe(true);
  });
  it('preserves a definite rejection and blocks the FIFO without automatic retries', async () => {
    network.send = vi.fn(async () => { throw new ApiError('chat_archived', 'Chat archived', 409); });
    start(); await box.enqueue(item()); await flush();
    expect(rows.get('one')?.blocked).toBe(true);
    expect(deliveryStatus(rows.get('one')!, Date.now(), false)).toContain('Not delivered');
    await box.enqueue(item('two')); await flush();
    expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('quota failure rejects the save and does not attempt network delivery', async () => {
    storage.put = vi.fn(async () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); });
    start(); await expect(box.enqueue(item())).rejects.toThrow('Quota exceeded');
    expect(network.send).not.toHaveBeenCalled();
  });
  it('reconciles an SSE acceptance even if the HTTP acknowledgement was lost', async () => {
    network.send = vi.fn(async () => { throw new TypeError('network lost'); });
    start(); await box.enqueue(item()); await flush();
    await box.reconcile('chat', ['one']); await box.tick();
    expect(rows.size).toBe(0); expect(network.send).toHaveBeenCalledTimes(1);
  });
  it('does not deliver or expose previous-login items after a session change', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    start(); await box.enqueue(item()); await flush(); stop();
    session.start('another-token', true); namespace = session.filesCacheNamespace()!;
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    start(); await flush(); expect(box.snapshot()).toEqual([]); expect(network.send).not.toHaveBeenCalled();
    expect(rows.size).toBe(1);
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
    network.send = vi.fn(row => new Promise(resolve => { acknowledge = () => resolve({ accepted: true, clientMessageId: row.id, receipt: { kind: 'run', runId: 'r', userMessageId: 'u' } }); }));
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
