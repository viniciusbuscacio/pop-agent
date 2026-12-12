import { mkdtempSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { Chat, Message } from '../../domain/chat/chat.js';
import type { RunJournalEntry } from '../../application/ports/run-journal-repo.js';
import type { QueuedMessage } from '../../application/ports/queued-message-repo.js';
import { MessageDeliveryService, messageFingerprint } from '../../application/chat/message-delivery-service.js';
import { RunService } from '../../application/chat/run-service.js';
import { FakeAgentBridge } from '../agent/fake-bridge.js';
import { openDatabase } from './database.js';
import { migrate } from './migrate.js';
import { SqliteChatRepo } from './sqlite-chat-repo.js';
import { SqliteQueuedMessageRepo } from './sqlite-queued-message-repo.js';
import { SqliteRunJournalRepo } from './sqlite-run-journal-repo.js';
import { SqliteMessageReceiptRepo, insertMessageReceipt } from './sqlite-message-receipt-repo.js';

const AT = '2026-11-29T12:00:00.000Z';
const clock = { now: () => Date.parse(AT) };
const CHAT: Chat = { id: 'chat-receipt', title: 'Receipt', model: '', provider: '', archived: false,
  pinned: false, piSessionId: '', summary: '', autoTitle: false, createdAt: AT, updatedAt: AT };
const KEY = { clientMessageId: '559f6d60-b8b3-4aa4-a595-c7954423bf91', fingerprint: messageFingerprint({ text: 'hello' }) };
const USER: Message = { id: 'message-receipt', chatId: CHAT.id, role: 'user', content: 'hello', thinking: '', tools: [],
  attachments: [], createdAt: AT, clientMessageId: KEY.clientMessageId };
const ENTRY: RunJournalEntry = { runId: 'run-receipt', chatId: CHAT.id, userMessageId: USER.id, state: 'queued', prompt: 'hello',
  model: '', provider: '', attachments: [], notify: false, executionMode: 'normal', seq: 0, content: '', thinking: '', tools: [],
  createdAt: AT, updatedAt: AT };
const QUEUED: QueuedMessage = { id: 'queued-receipt', chatId: CHAT.id, text: 'hello', deliveryMode: 'follow_up', executionMode: 'normal',
  attachments: [], filePaths: [], createdAt: AT, updatedAt: AT, clientMessageId: KEY.clientMessageId };
const dirs: string[] = [];
const handles: Database.Database[] = [];
function open(file = ':memory:') {
  const db = openDatabase(file);
  handles.push(db);
  return db;
}
function directory() {
  const dir = mkdtempSync(join(tmpdir(), 'pop-message-receipts-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const db of handles.splice(0)) if (db.open) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('atomic message acceptance receipts', () => {
  it('survives crash after admission commit before dispatch, recovers once and retains the receipt after settlement', async () => {
    const file = join(directory(), 'pop.db');
    const first = open(file);
    new SqliteChatRepo(first).create(CHAT);
    new SqliteRunJournalRepo(first).admit(ENTRY, USER, undefined, KEY);
    first.close(); // No run registry or bridge ever existed in the admitting process.
    const reopened = open(file);
    const receipts = new SqliteMessageReceiptRepo(reopened);
    const expected = { ...KEY, chatId: CHAT.id, acceptance: { kind: 'run', runId: ENTRY.runId, userMessageId: USER.id } };
    expect(receipts.get(CHAT.id, KEY.clientMessageId)).toEqual(expected);
    const journal = new SqliteRunJournalRepo(reopened);
    const events: string[] = [];
    const runs = new RunService({ chats: new SqliteChatRepo(reopened), journal, bridge: new FakeAgentBridge(), clock,
      sink: { emit: event => events.push(event.kind) } });
    runs.recover();
    await runs.whenRunEnds(ENTRY.runId);
    runs.recover();
    expect(events.filter(kind => kind === 'done')).toHaveLength(1);
    expect(journal.list()).toEqual([]);
    expect(receipts.get(CHAT.id, KEY.clientMessageId)).toEqual(expected);
    expect(new SqliteChatRepo(reopened).getMessages(CHAT.id, { limit: 10 }).filter(message => message.role === 'user')).toEqual([USER]);
  });

  it('rolls back the receipt, user turn and queue consumption if journal admission fails', () => {
    const db = open();
    const chats = new SqliteChatRepo(db);
    chats.create(CHAT);
    const queue = new SqliteQueuedMessageRepo(db);
    queue.create(QUEUED);
    db.exec("CREATE TRIGGER reject_journal BEFORE INSERT ON chat_run_journal BEGIN SELECT RAISE(ABORT, 'simulated admission crash'); END");
    expect(() => new SqliteRunJournalRepo(db).admit(ENTRY, USER, QUEUED.id, KEY)).toThrow('simulated admission crash');
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)).toBeUndefined();
    expect(chats.getMessages(CHAT.id, { limit: 10 })).toEqual([]);
    expect(queue.get(CHAT.id)).toEqual(QUEUED);
  });

  it('rolls back queue creation when a competing acceptance already owns the UUID', () => {
    const db = open();
    new SqliteChatRepo(db).create(CHAT);
    const queue = new SqliteQueuedMessageRepo(db);
    expect(queue.create(QUEUED, KEY)).toBe(true);
    expect(() => queue.create({ ...QUEUED, id: 'queued-duplicate' }, KEY)).toThrow();
    expect(queue.list()).toEqual([QUEUED]);
    queue.delete(QUEUED.id);
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)?.acceptance).toEqual({ kind: 'queued', queuedMessageId: QUEUED.id });
    expect(() => new SqliteRunJournalRepo(db).admit(ENTRY, USER, undefined, KEY)).toThrow();
    expect(new SqliteChatRepo(db).getMessages(CHAT.id, { limit: 10 })).toEqual([]);
  });

  it('keeps accepted-stopped history atomic on failure of the second message insert', () => {
    const db = open();
    const chats = new SqliteChatRepo(db);
    chats.create(CHAT);
    const journal = new SqliteRunJournalRepo(db);
    expect(() => journal.recordStopped(USER, { ...USER, role: 'system' }, KEY)).toThrow(); // duplicate history ID
    expect(chats.getMessages(CHAT.id, { limit: 10 })).toEqual([]);
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)).toBeUndefined();
    journal.recordStopped(USER, { ...USER, id: 'message-notice', role: 'system' }, KEY);
    expect(chats.getMessages(CHAT.id, { limit: 10 })).toHaveLength(2);
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)?.acceptance).toEqual({ kind: 'llm_stopped', userMessageId: USER.id });
  });

  it('requires transactional receipt writes and removes receipts only when their chat is deleted', () => {
    const db = open();
    new SqliteChatRepo(db).create(CHAT);
    const receipt = { ...KEY, chatId: CHAT.id, acceptance: { kind: 'queued' as const, queuedMessageId: QUEUED.id } };
    expect(() => insertMessageReceipt(db, receipt)).toThrow('requires a transaction');
    new SqliteQueuedMessageRepo(db).create(QUEUED, KEY);
    db.prepare('DELETE FROM chats WHERE id = ?').run(CHAT.id);
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)).toBeUndefined();
  });

  it('upgrades an existing pre-receipt database without changing its transcript and queue', () => {
    const dir = directory();
    const source = fileURLToPath(new URL('../../../migrations/', import.meta.url));
    for (const name of readdirSync(source).filter(name => name.endsWith('.sql') && name < '051_')) {
      copyFileSync(join(source, name), join(dir, name));
    }
    const db = new Database(':memory:');
    handles.push(db);
    db.pragma('foreign_keys = ON');
    migrate(db, dir);
    new SqliteChatRepo(db).create(CHAT);
    db.prepare(`INSERT INTO messages (id, chat_id, role, content, thinking, tools_json, attachments_json, created_at)
      VALUES (?, ?, 'user', 'old', '', '[]', '[]', ?)`).run(USER.id, CHAT.id, AT);
    expect(migrate(db)).toBe(readdirSync(source).filter(name => name.endsWith('.sql') && name >= '051_').length);
    expect(new SqliteChatRepo(db).getLocalTarget(CHAT.id)).toBeNull();
    expect(migrate(db)).toBe(0);
    expect(new SqliteChatRepo(db).getMessages(CHAT.id, { limit: 10 })[0]).toMatchObject({ content: 'old' });
    expect(new SqliteChatRepo(db).getMessages(CHAT.id, { limit: 10 })[0]?.clientMessageId).toBeUndefined();
    new SqliteQueuedMessageRepo(db).create(QUEUED, KEY);
    expect(new SqliteMessageReceiptRepo(db).get(CHAT.id, KEY.clientMessageId)).toBeDefined();
  });

  it('canonicalizes object key order and checks receipts before deadlines', () => {
    expect(messageFingerprint({ a: 1, b: { c: 2 } })).toBe(messageFingerprint({ b: { c: 2 }, a: 1 }));
    expect(messageFingerprint({ a: [1, 2] })).not.toBe(messageFingerprint({ a: [2, 1] }));
    const db = open();
    new SqliteChatRepo(db).create(CHAT);
    const service = new MessageDeliveryService(new SqliteMessageReceiptRepo(db), clock);
    expect(service.inspect(CHAT.id, KEY, clock.now() + 1)).toEqual({ kind: 'new' });
    expect(service.inspect(CHAT.id, KEY, clock.now())).toEqual({ kind: 'expired' });
    new SqliteQueuedMessageRepo(db).create(QUEUED, KEY);
    expect(service.inspect(CHAT.id, KEY, 0).kind).toBe('accepted');
    expect(service.inspect(CHAT.id, { ...KEY, fingerprint: 'changed' }, 0)).toEqual({ kind: 'mismatch' });
  });
});
