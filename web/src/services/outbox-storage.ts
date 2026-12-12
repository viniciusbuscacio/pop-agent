import type { AttachmentDTO, IdempotentSendMessageRequest, MessageReceiptResponse } from '@pop-agent/shared';

export interface OutboxItem {
  id: string;
  namespace: string;
  chatId: string;
  createdAt: number;
  windowStartedAt: number;
  deadline: number;
  payload: IdempotentSendMessageRequest;
  /** Frozen routing selector, including explicitly server-only. */
  checkChatTarget?: boolean;
  localConnection: string | null;
  client: { kind: string; platform: string; timeZone: string };
  voice?: AttachmentDTO;
  transcript?: string;
  attempts: number;
  nextAttemptAt: number;
  error?: string;
  blocked?: boolean;
  uncertain?: boolean;
  receipt?: MessageReceiptResponse;
}

/**
 * One owner per installation, and IndexedDB is per origin: pending messages belong
 * to the owner, not to one login, so an expired session resumes them after sign-in.
 */
export const OUTBOX_OWNER = 'owner';

export interface OutboxStorage {
  list(namespace: string): Promise<OutboxItem[]>;
  clear(): Promise<void>;
  put(item: OutboxItem): Promise<void>;
  remove(namespace: string, id: string): Promise<void>;
}

// Separate from evictable snapshot caches. Reopen on every operation: WebKit may
// close an IDB connection while suspended. A failed write never means saved.
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('pop-agent-outbox', 1);
    let settled = false;
    const timer = setTimeout(() => { settled = true; reject(new Error('Local message storage did not respond. Your draft was kept.')); }, 5_000);
    request.onupgradeneeded = () => request.result.createObjectStore('messages', { keyPath: ['namespace', 'id'] });
    request.onsuccess = () => { clearTimeout(timer); if (settled) request.result.close(); else { settled = true; resolve(request.result); } };
    request.onerror = () => { clearTimeout(timer); settled = true; reject(request.error ?? new Error('Local message storage is unavailable.')); };
    request.onblocked = () => { clearTimeout(timer); settled = true; reject(new Error('Close other Pop tabs to open local message storage.')); };
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('messages', mode);
      const request = action(tx.objectStore('messages'));
      const timer = setTimeout(() => { try { tx.abort(); } catch { /* already settled */ } reject(new Error('Local message storage timed out.')); }, 5_000);
      // Resolve ONLY on commit, not request success.
      tx.oncomplete = () => { clearTimeout(timer); resolve(request.result); };
      tx.onabort = tx.onerror = () => { clearTimeout(timer); reject(tx.error ?? request.error ?? new Error('Could not save the message on this device.')); };
    });
  } finally { db.close(); }
}

export const outboxStorage: OutboxStorage = {
  async list(namespace) {
    const all = await transaction('readonly', store => store.getAll()) as OutboxItem[];
    return all.filter(item => item.namespace === namespace).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  },
  async put(item) { await transaction('readwrite', store => store.put(item)); },
  async clear() { await transaction('readwrite', store => store.clear()); },
  async remove(namespace, id) { await transaction('readwrite', store => store.delete([namespace, id])); },
};
