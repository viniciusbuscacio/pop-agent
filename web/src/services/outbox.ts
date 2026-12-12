import type { MessageReceiptResponse } from '@pop-agent/shared';
import { ApiError, apiRequest } from './api';
import { session } from './session';
import { healthMonitor } from './health';
import { OUTBOX_OWNER, outboxStorage, type OutboxItem, type OutboxStorage } from './outbox-storage';
import { t } from '../i18n';
import { localChats } from './local-chats';

/** How long a saved message keeps trying on its own: long enough for a flight with connections. */
export const DELIVERY_WINDOW_MS = 48 * 60 * 60 * 1_000;
/**
 * Pause between failed attempts: quick while an outage is probably a lift,
 * a minute once it clearly is not, five after an hour. Never longer, and a
 * change of circumstances (network back, app reopened) retries at once.
 */
export function retryDelay(attempts: number, waitedMs: number): number {
  if (waitedMs >= 3_600_000) return 300_000;
  if (waitedMs >= 300_000) return 60_000;
  return Math.min(10_000, 1_000 * 2 ** Math.min(attempts, 4));
}
export const RECONNECT_NOTICE_MS = 15_000;
/** Who may use the outbox right now: the signed-in owner, or nobody. */
export function outboxOwner(): string | undefined {
  return session.token() === undefined ? undefined : OUTBOX_OWNER;
}
export type DeliveryPhase = 'working' | 'reconnecting' | 'connected' | 'accepted' | 'refused' | 'expired';
/**
 * What the owner is told about one unsent message. Quiet for the first 15
 * seconds, then "Trying to reconnect…", and only after the five-minute window
 * a plain failure with Resend.
 */
export function deliveryPhase(item: OutboxItem, now: number, disconnected: boolean): DeliveryPhase {
  if (item.receipt) return 'accepted';
  if (item.blocked) return 'refused';
  if (now >= item.deadline) return 'expired';
  if (now - item.windowStartedAt < RECONNECT_NOTICE_MS) return 'working';
  if (disconnected) return 'reconnecting';
  return item.attempts > 0 ? 'connected' : 'working';
}
export function deliveryStatus(item: OutboxItem, now: number, disconnected: boolean): string {
  const phase = deliveryPhase(item, now, disconnected);
  if (phase === 'refused') return t('chat.delivery.refused', { reason: item.error ?? t('chat.sendFailed') });
  return t(`chat.delivery.${phase}`);
}

export interface OutboxTransport {
  /** A conversation started offline exists on the server before anything is sent to it. */
  ensureChat(chatId: string, signal: AbortSignal): Promise<void>;
  transcribe(item: OutboxItem, signal: AbortSignal): Promise<string>;
  send(item: OutboxItem, signal: AbortSignal): Promise<MessageReceiptResponse>;
}
const transport: OutboxTransport = {
  ensureChat: (chatId, signal) => localChats.ensure(chatId, signal),
  async transcribe(item, signal) {
    const response = await apiRequest<{ ok: boolean; text?: string; message?: string }>('/transcribe', {
      method: 'POST', body: { dataUri: item.voice?.dataUri }, signal, localConnection: item.localConnection,
    }, { reconnectDelaysMs: [] });
    if (!response.ok || response.text === undefined) throw new ApiError('transcription_failed', response.message ?? t('chat.delivery.transcriptionFailed'), 422);
    return response.text;
  },
  async send(item, signal) {
    const receipt = await apiRequest<MessageReceiptResponse>(`/chats/${item.chatId}/messages`, {
      method: 'POST', body: { ...item.payload, deliveryDeadline: item.deadline }, signal,
      checkChatTarget: item.checkChatTarget === true, localConnection: item.localConnection, frozenClient: item.client,
    }, { reconnectDelaysMs: [] });
    const accepted = receipt?.receipt;
    const valid = accepted?.kind === 'run' ? Boolean(accepted.runId && accepted.userMessageId)
      : accepted?.kind === 'queued' ? Boolean(accepted.queuedMessageId)
      : accepted?.kind === 'llm_stopped' && Boolean(accepted.userMessageId);
    if (receipt?.accepted !== true || receipt.clientMessageId !== item.id || !valid) {
      throw new Error(t('chat.delivery.unconfirmed'));
    }
    return receipt;
  },
};

/** The device could not store the message (private mode, quota, blocked database). Nothing was saved. */
export class OutboxUnavailable extends Error {}

/** Owns only idempotent chat delivery, never arbitrary failed mutations. */
export class Outbox {
  private items: OutboxItem[] = [];
  private listeners = new Set<() => void>();
  private running = false;
  private namespace: string | undefined;
  private active = false;
  private controllers = new Set<AbortController>();
  private observed = new Set<string>();
  private notified = new Set<string>();
  /** Something changed (network back, app in front again): skip the pause once. */
  private urgent = false;
  private onAccepted: (item: OutboxItem) => void = () => undefined;
  error: string | undefined;
  constructor(private storage: OutboxStorage = outboxStorage, private network: OutboxTransport = transport) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = (): OutboxItem[] => this.items;
  private emit(): void { for (const listener of this.listeners) listener(); }
  async refresh(): Promise<void> {
    const namespace = this.namespace;
    if (!namespace) return;
    try {
      const items = await this.storage.list(namespace);
      if (this.namespace !== namespace) return;
      this.items = items; this.error = undefined; this.emit();
    } catch { this.error = t('chat.delivery.storageUnavailable'); this.items = [...this.items]; this.emit(); }
  }
  start(namespace: string, onAccepted: (item: OutboxItem) => void): () => void {
    this.namespace = namespace; this.active = true; this.observed.clear(); this.notified.clear(); this.onAccepted = onAccepted;
    const wake = () => { if (!document.hidden) void this.tick(); };
    const retryNow = () => { this.urgent = true; wake(); };
    const visibility = () => { if (document.hidden) this.controllers.forEach(controller => controller.abort()); else retryNow(); };
    const timer = setInterval(wake, 1_000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', retryNow);
    window.addEventListener('online', retryNow);
    const unsubscribe = healthMonitor.subscribe(() => { if (healthMonitor.getState?.().kind === 'ok') retryNow(); else wake(); });
    retryNow();
    return () => {
      clearInterval(timer); unsubscribe(); document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', retryNow); window.removeEventListener('online', retryNow);
      this.active = false; this.namespace = undefined; this.controllers.forEach(controller => controller.abort()); this.items = []; this.emit();
    };
  }
  async enqueue(item: OutboxItem): Promise<void> {
    if (!this.active || this.namespace !== item.namespace || outboxOwner() !== item.namespace) throw new Error(t('chat.delivery.signedOut'));
    try {
      await this.locked(item.namespace, async () => {
        const previous = await this.storage.list(item.namespace);
        const createdAt = Math.max(item.createdAt, ...previous.map(entry => entry.createdAt + 1));
        await this.storage.put(structuredClone({ ...item, createdAt }));
      });
    } catch (error) {
      throw new OutboxUnavailable(error instanceof Error ? error.message : t('chat.delivery.storageUnavailable'));
    }
    // Storage permission is advisory, not a prerequisite or guarantee.
    void navigator.storage?.persist?.().catch(() => undefined);
    await this.refresh();
    // Do not clear a new login's composer for an old in-flight write.
    if (this.namespace !== item.namespace || outboxOwner() !== item.namespace) throw new Error(t('chat.delivery.signedOut'));
    void this.tick();
  }
  private current(namespace: string): boolean {
    return this.active && this.namespace === namespace && outboxOwner() === namespace && !document.hidden;
  }
  private async locked<T>(namespace: string, action: () => Promise<T>): Promise<T | undefined> {
    if (navigator.locks) return navigator.locks.request(`pop-outbox:${namespace}`, action);
    return action(); // Permanent server receipt is the correctness boundary.
  }
  /** Explicit sign-out: unsent words do not stay behind on a device the owner left. */
  async discardAll(): Promise<void> {
    this.controllers.forEach(controller => controller.abort());
    this.items = []; this.emit();
    // Clear local chat metadata synchronously too: storage failure or a delayed
    // IndexedDB clear must not retain it, or erase a later login's new chats.
    localChats.clear();
    await this.storage.clear();
  }
  /** The owner gives up on one unsent message; later ones in that chat move on. */
  async discard(id: string): Promise<void> {
    const namespace = this.namespace;
    if (!namespace) return;
    await this.locked(`delivery:${namespace}`, async () => {
      const item = (await this.storage.list(namespace)).find(entry => entry.id === id);
      // Taken under the delivery lock, so never in the middle of an attempt. An
      // earlier attempt whose answer was lost may still have reached the server;
      // the conversation then shows it as sent.
      if (!item || item.receipt) return;
      await this.storage.remove(namespace, id);
    });
    await this.refresh(); void this.tick();
  }
  async resend(id: string): Promise<void> {
    const namespace = this.namespace;
    if (!namespace) return;
    await this.locked(`delivery:${namespace}`, async () => {
      const item = (await this.storage.list(namespace)).find(entry => entry.id === id);
      if (!item || item.receipt || !this.current(namespace)) return;
      const now = Date.now();
      // UUID and payload never change. Renewal also reconciles an uncertain acceptance.
      const next = { ...item, windowStartedAt: now, deadline: now + DELIVERY_WINDOW_MS, attempts: 0, nextAttemptAt: now };
      delete next.blocked; delete next.error;
      await this.storage.put(next);
    });
    await this.refresh(); void this.tick();
  }
  async reconcile(chatId: string, ids: string[]): Promise<void> {
    const namespace = this.namespace;
    if (!namespace || !ids.length) return;
    const matching = this.items.filter(item => item.chatId === chatId && ids.includes(item.id) && !this.observed.has(item.id));
    if (!matching.length) return;
    for (const item of matching) this.observed.add(item.id);
    await this.locked(`delivery:${namespace}`, async () => {
      for (const item of matching) await this.storage.remove(namespace, item.id);
    });
    await this.refresh();
  }

  private notifyAccepted(item: OutboxItem): void {
    try { this.onAccepted(item); } catch { this.notified.delete(item.id); }
  }

  async tick(): Promise<void> {
    const namespace = this.namespace;
    if (!namespace || !this.current(namespace) || this.running) return;
    this.running = true;
    const urgent = this.urgent; this.urgent = false;
    try {
      await this.locked(`delivery:${namespace}`, async () => {
        const items = await this.storage.list(namespace);
        for (const item of items) {
          if (item.receipt && !this.notified.has(item.id) && this.current(namespace)) {
            this.notified.add(item.id); this.notifyAccepted(item);
          }
        }
        const heads = new Map<string, OutboxItem>();
        for (const item of items) {
          if (!item.receipt && !heads.has(item.chatId)) heads.set(item.chatId, item);
        }
        // Different chats progress independently even when one head is blocked.
        await Promise.all([...heads.values()].map(item => this.deliver(item, urgent)));
      });
    } catch { this.error = t('chat.delivery.storageUnavailable'); }
    finally { this.running = false; await this.refresh(); }
  }
  private async deliver(original: OutboxItem, urgent = false): Promise<void> {
    let item = original;
    const now = Date.now();
    if (!this.current(item.namespace) || item.blocked || (now < item.nextAttemptAt && !urgent) || now >= item.deadline) return;
    if (navigator.onLine === false) return;
    const controller = new AbortController(); this.controllers.add(controller);
    // Allow large inline payloads more upload time, bounded by the original window.
    const size = JSON.stringify(item.payload).length + (item.voice?.dataUri.length ?? 0);
    const timeout = Math.min(item.deadline - now, 20_000 + Math.ceil(size / 32_768) * 1_000);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      await this.network.ensureChat(item.chatId, controller.signal);
      if (item.voice && item.transcript === undefined) {
        const transcript = await this.network.transcribe(item, controller.signal);
        if (!this.current(item.namespace)) return;
        item = { ...item, transcript, payload: { ...item.payload, text: [item.payload.text, transcript].filter(Boolean).join('\n') } };
        // Commit transcription before the first send. Reload never retranscribes a committed result.
        await this.storage.put(item);
      }
      if (!this.current(item.namespace) || controller.signal.aborted || Date.now() >= item.deadline) return;
      // Persist uncertainty before network I/O: a crash cannot turn an unknown ACK into a rejection.
      item = { ...item, uncertain: true };
      await this.storage.put(item);
      if (!this.current(item.namespace) || controller.signal.aborted || Date.now() >= item.deadline) return;
      const receipt = await this.network.send(item, controller.signal);
      item = { ...item, receipt, uncertain: false };
      delete item.error; delete item.blocked;
      // A response is authoritative even if the foreground window ended meanwhile.
      if (!this.observed.has(item.id)) await this.storage.put(item);
      if (this.current(item.namespace)) { this.notified.add(item.id); this.notifyAccepted(item); }
    } catch (error) {
      const permanent = error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
      item = { ...item, attempts: item.attempts + 1, nextAttemptAt: Date.now() + retryDelay(item.attempts, Date.now() - item.windowStartedAt),
        uncertain: original.uncertain === true || (!permanent && item.uncertain === true),
        error: permanent ? error.message : t('chat.delivery.unconfirmed'), ...(permanent ? { blocked: true } : {}) };
      if (!this.observed.has(item.id)) await this.storage.put(item);
    } finally { clearTimeout(timer); this.controllers.delete(controller); }
  }
}
export const outbox = new Outbox();
