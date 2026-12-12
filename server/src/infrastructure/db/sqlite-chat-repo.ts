import type {
  Attachment,
  Chat,
  ChatSummary,
  ExecutionMode,
  Message,
  SystemNotice,
  ToolRecord,
} from '../../domain/chat/chat.js';
import type { ChatRepo } from '../../application/ports/chat-repo.js';
import { chatPreview } from '../../domain/chat/chat.js';
import { entityId } from '../../domain/ids.js';
import type { Db } from './types.js';

/**
 * A primary-key collision is astronomically unlikely with 65-bit ids, but the
 * behaviour is defined (docs/specs/Spec-Pop-General.md §6): re-draw the id and try once more rather
 * than fail the request or overwrite. One retry is plenty.
 */
function isPrimaryKeyCollision(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: string }).code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  );
}

/** SQLite adapter for {@link ChatRepo}. */
export class SqliteChatRepo implements ChatRepo {
  constructor(private readonly db: Db) {}

  create(chat: Chat): Chat {
    const insert = this.db.prepare(
      `INSERT INTO chats
         (id, title, model, provider, archived, pinned, execution_mode, pi_session_id, summary, auto_title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let current = chat;
    for (let attempt = 0; ; attempt += 1) {
      try {
        insert.run(
          current.id,
          current.title,
          current.model,
          current.provider,
          current.archived ? 1 : 0,
          current.pinned ? 1 : 0,
          current.executionMode ?? 'normal',
          current.piSessionId,
          current.summary,
          current.autoTitle ? 1 : 0,
          current.createdAt,
          current.updatedAt,
        );
        return current;
      } catch (error) {
        if (attempt >= 1 || !isPrimaryKeyCollision(error)) throw error;
        current = { ...current, id: entityId('chat') };
      }
    }
  }

  get(id: string): Chat | undefined {
    const row = this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined;
    return row === undefined ? undefined : toChat(row);
  }

  list(options: { archived: boolean }): ChatSummary[] {
    // The preview comes from a correlated subquery rather than a second round
    // trip per chat: the list is the first thing the app renders.
    const rows = this.db
      .prepare(
        `SELECT c.*,
                COALESCE((SELECT m.content FROM messages m
                           WHERE m.chat_id = c.id
                        ORDER BY m.created_at DESC, m.rowid DESC
                           LIMIT 1), '') AS preview
           FROM chats c
          WHERE c.archived = ?
       ORDER BY c.pinned DESC, c.updated_at DESC, c.id DESC`,
      )
      .all(options.archived ? 1 : 0) as (ChatRow & { preview: string })[];

    return rows.map((row) => ({ ...toChat(row), preview: chatPreview(row.preview) }));
  }

  getLocalTarget(id: string): string | null | undefined {
    const row = this.db.prepare('SELECT local_machine_id FROM chats WHERE id = ?').get(id) as
      { local_machine_id: string | null } | undefined;
    return row?.local_machine_id;
  }

  setLocalTarget(id: string, machineId: string | null): void {
    this.db.prepare('UPDATE chats SET local_machine_id = ? WHERE id = ?').run(machineId, id);
  }

  rename(id: string, title: string): void {
    this.db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id);
  }

  setArchived(id: string, archived: boolean): void {
    this.db.prepare('UPDATE chats SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id);
  }

  setPinned(id: string, pinned: boolean): void {
    this.db.prepare('UPDATE chats SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  }

  setExecutionMode(id: string, executionMode: ExecutionMode): void {
    this.db.prepare('UPDATE chats SET execution_mode = ? WHERE id = ?').run(executionMode, id);
  }

  archiveOthers(keepChatId: string): number {
    // The EXISTS is the final guard against a stale/mistyped keep id turning
    // "all others" into "all" between validation and this atomic statement.
    // Pinned chats are deliberately another exception: the bulk action is for
    // clearing the disposable list, never the conversations the owner kept.
    return this.db
      .prepare(
        `UPDATE chats
            SET archived = 1
          WHERE archived = 0
            AND pinned = 0
            AND id <> ?
            AND EXISTS (SELECT 1 FROM chats WHERE id = ? AND archived = 0)`,
      )
      .run(keepChatId, keepChatId).changes;
  }

  setModel(id: string, model: string, provider: string): void {
    this.db.prepare('UPDATE chats SET model = ?, provider = ? WHERE id = ?').run(model, provider, id);
  }

  recordRecentModel(entry: { provider: string; model: string; usedAt: string }): void {
    if (entry.model === '') return;
    const record = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO recent_models (provider, model, used_at) VALUES (?, ?, ?)
           ON CONFLICT(provider, model) DO UPDATE SET used_at = excluded.used_at`,
        )
        .run(entry.provider, entry.model, entry.usedAt);
      this.db
        .prepare(
          `DELETE FROM recent_models
            WHERE (provider, model) NOT IN (
              SELECT provider, model FROM recent_models
               ORDER BY used_at DESC, rowid DESC LIMIT 10
            )`,
        )
        .run();
    });
    record();
  }

  recentModels(limit: number): { provider: string; model: string; usedAt: string }[] {
    const rows = this.db
      .prepare(
        `SELECT provider, model, used_at
           FROM recent_models
          ORDER BY used_at DESC, rowid DESC
          LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 10)) as RecentModelRow[];
    return rows.map((row) => ({ provider: row.provider, model: row.model, usedAt: row.used_at }));
  }

  setPiSessionId(id: string, piSessionId: string): void {
    this.db.prepare('UPDATE chats SET pi_session_id = ? WHERE id = ?').run(piSessionId, id);
  }

  recordTitle(entry: { chatId: string; title: string; turn: number; source: 'auto' | 'manual'; createdAt: string }): void {
    this.db
      .prepare('INSERT INTO chat_titles (chat_id, title, turn, source, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(entry.chatId, entry.title, entry.turn, entry.source, entry.createdAt);
  }

  lastAutoTitleTurn(chatId: string): number | undefined {
    const row = this.db
      .prepare("SELECT max(turn) AS turn FROM chat_titles WHERE chat_id = ? AND source = 'auto'")
      .get(chatId) as { turn: number | null } | undefined;
    return row?.turn ?? undefined;
  }

  setSummary(id: string, summary: string): void {
    this.db.prepare('UPDATE chats SET summary = ? WHERE id = ?').run(summary, id);
  }

  setAutoTitle(id: string, autoTitle: boolean): void {
    this.db.prepare('UPDATE chats SET auto_title = ? WHERE id = ?').run(autoTitle ? 1 : 0, id);
  }

  delete(id: string): void {
    // One transaction, embeddings first. They key on the implicit rowid of
    // messages, which a foreign key cannot target, so the cascade that takes
    // the messages leaves every embedding behind -- and SQLite recycles
    // rowids, so a new message could inherit a dead one's vector and rank by
    // text it never contained (found 05/08: 878 orphans after an audit).
    this.db.transaction(() => {
      this.db
        .prepare(
          'DELETE FROM message_embeddings WHERE message_rowid IN (SELECT rowid FROM messages WHERE chat_id = ?)',
        )
        .run(id);
      this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
    })();
  }

  getMessages(chatId: string, options: { before?: string; limit: number }): Message[] {
    // Read backwards from the newest, then flip: a chat opens at its tail, and
    // scrolling up asks for the page before a message it already has.
    //
    // Ties on created_at are broken by rowid -- insertion order. Two messages
    // written in the same millisecond (a question and a fast answer) must come
    // back in the order they happened, and ids are random, so they cannot be
    // the tiebreaker.
    const rows =
      options.before === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM messages WHERE chat_id = ?
            ORDER BY created_at DESC, rowid DESC LIMIT ?`,
            )
            .all(chatId, options.limit) as MessageRow[])
        : (this.db
            .prepare(
              `SELECT * FROM messages
                WHERE chat_id = ?
                  AND (created_at, rowid)
                      < (SELECT created_at, rowid FROM messages WHERE id = ?)
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
            )
            .all(chatId, options.before, options.limit) as MessageRow[]);

    return rows.reverse().map(toMessage);
  }

  getMessageRange(
    chatId: string,
    options: { after?: string; through: string; limit: number },
  ): Message[] {
    // Read backwards from the recorded upper boundary so LIMIT keeps the same
    // tail semantics as the original distillation window, then restore order.
    const after = options.after;
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
          WHERE chat_id = ?
            AND (created_at, rowid) <=
                (SELECT created_at, rowid FROM messages WHERE id = ? AND chat_id = ?)
            AND (? IS NULL OR (created_at, rowid) >
                (SELECT created_at, rowid FROM messages WHERE id = ? AND chat_id = ?))
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(
        chatId,
        options.through,
        chatId,
        after ?? null,
        after ?? '',
        chatId,
        options.limit,
      ) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  hasA2aMessages(chatId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM messages WHERE chat_id = ?
      AND client IN ('a2a-owner', 'a2a-agent', 'a2a-unknown') LIMIT 1`).get(chatId) !== undefined;
  }

  lastMessageIds(): { chatId: string; lastMessageId?: string }[] {
    // Same ordering getMessages uses for its tail page, so the id compared
    // against the distiller's watermark is exactly the message a tail read
    // would have returned last.
    const rows = this.db
      .prepare(
        `SELECT c.id AS chatId,
                (SELECT m.id FROM messages m
                  WHERE m.chat_id = c.id
               ORDER BY m.created_at DESC, m.rowid DESC
                  LIMIT 1) AS lastMessageId
           FROM chats c`,
      )
      .all() as { chatId: string; lastMessageId: string | null }[];
    return rows.map((row) => ({
      chatId: row.chatId,
      ...(row.lastMessageId === null ? {} : { lastMessageId: row.lastMessageId }),
    }));
  }

  appendMessage(message: Message): Message {
    const insert = this.db.prepare(
      `INSERT INTO messages
         (id, chat_id, role, content, thinking, tools_json, attachments_json, created_at,
          client, client_platform, client_ip, notice_json, client_message_id, a2a_peer_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let current = message;
    for (let attempt = 0; ; attempt += 1) {
      try {
        insert.run(
          current.id,
          current.chatId,
          current.role,
          current.content,
          current.thinking,
          JSON.stringify(current.tools),
          JSON.stringify(current.attachments),
          current.createdAt,
          current.client?.kind ?? null,
          current.client?.platform ?? null,
          current.client?.ip ?? null,
          JSON.stringify(current.notice ?? {}),
          current.clientMessageId ?? null,
          current.client?.a2aPeerName ?? null,
        );
        return current;
      } catch (error) {
        if (attempt >= 1 || !isPrimaryKeyCollision(error)) throw error;
        current = { ...current, id: entityId('message') };
      }
    }
  }

  lastClientKind(chatId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT client FROM messages
          WHERE chat_id = ? AND role = 'user' AND client IS NOT NULL
       ORDER BY created_at DESC, rowid DESC
          LIMIT 1`,
      )
      .get(chatId) as { client: string } | undefined;
    return row?.client;
  }

  touch(chatId: string, at: string): void {
    this.db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(at, chatId);
  }

  countMessages(chatId: string): number {
    const row = this.db
      .prepare('SELECT count(*) AS total FROM messages WHERE chat_id = ?')
      .get(chatId) as { total: number };
    return row.total;
  }

  countUserMessages(chatId: string): number {
    const row = this.db
      .prepare(`SELECT count(*) AS total FROM messages WHERE chat_id = ? AND role = 'user'`)
      .get(chatId) as { total: number };
    return row.total;
  }

  titles(): string[] {
    const rows = this.db.prepare('SELECT title FROM chats').all() as { title: string }[];
    return rows.map((row) => row.title);
  }
}

interface RecentModelRow {
  provider: string;
  model: string;
  used_at: string;
}

interface ChatRow {
  id: string;
  title: string;
  model: string;
  provider: string;
  archived: number;
  pinned: number;
  execution_mode: 'normal' | 'plan';
  pi_session_id: string;
  summary: string;
  auto_title: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  client_message_id: string | null;
  chat_id: string;
  role: string;
  content: string;
  thinking: string;
  tools_json: string;
  attachments_json: string;
  created_at: string;
  client: string | null;
  a2a_peer_name: string | null;
  client_platform: string | null;
  client_ip: string | null;
  notice_json: string;
}

function toChat(row: ChatRow): Chat {
  return {
    id: row.id,
    title: row.title,
    model: row.model,
    provider: row.provider ?? '',
    archived: row.archived === 1,
    pinned: row.pinned === 1,
    executionMode: row.execution_mode ?? 'normal',
    piSessionId: row.pi_session_id,
    summary: row.summary,
    autoTitle: row.auto_title === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    ...(row.client_message_id == null ? {} : { clientMessageId: row.client_message_id }),
    id: row.id,
    chatId: row.chat_id,
    role: row.role === 'assistant' ? 'assistant' : row.role === 'system' ? 'system' : 'user',
    content: row.content,
    thinking: row.thinking,
    tools: parseJson<ToolRecord[]>(row.tools_json, []),
    attachments: parseJson<Attachment[]>(row.attachments_json, []),
    createdAt: row.created_at,
    ...noticeFromJson(row.notice_json),
    // Absent, not empty: a message written before the column existed, or one
    // the server itself wrote, genuinely has no client.
    ...(row.client === null || row.client === undefined
      ? {}
      : {
          client: {
            kind: row.client,
            ...(row.a2a_peer_name == null ? {} : { a2aPeerName: row.a2a_peer_name }),
            ...(row.client_platform === null || row.client_platform === undefined
              ? {}
              : { platform: row.client_platform }),
            ...(row.client_ip === null || row.client_ip === undefined
              ? {}
              : { ip: row.client_ip }),
          },
        }),
  };
}

function noticeFromJson(raw: string | undefined): { notice?: SystemNotice } {
  const value = parseJson<Partial<SystemNotice>>(raw ?? '{}', {});
  return value.kind === 'context-compacted' || value.kind === 'model-fallback' || value.kind === 'run-failure'
    ? { notice: value as SystemNotice }
    : {};
}

/** A corrupt row must not take the whole conversation down with it. */
function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
