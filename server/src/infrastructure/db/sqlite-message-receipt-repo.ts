import type { MessageAcceptance, MessageReceipt, MessageReceiptRepo } from '../../application/ports/message-receipt-repo.js';
import type { Db } from './types.js';

export class SqliteMessageReceiptRepo implements MessageReceiptRepo {
  constructor(private readonly db: Db) {}

  get(chatId: string, clientMessageId: string): MessageReceipt | undefined {
    const row = this.db.prepare(
      'SELECT fingerprint, acceptance_json FROM message_receipts WHERE chat_id = ? AND client_message_id = ?',
    ).get(chatId, clientMessageId) as { fingerprint: string; acceptance_json: string } | undefined;
    return row === undefined ? undefined : {
      chatId, clientMessageId, fingerprint: row.fingerprint,
      acceptance: JSON.parse(row.acceptance_json) as MessageAcceptance,
    };
  }
}

/** Called only inside the transaction that persists the accepted input. */
export function insertMessageReceipt(db: Db, receipt: MessageReceipt): void {
  if (!db.inTransaction) throw new Error('Message acceptance requires a transaction');
  db.prepare(`INSERT INTO message_receipts (chat_id, client_message_id, fingerprint, acceptance_json)
    VALUES (?, ?, ?, ?)`).run(
    receipt.chatId, receipt.clientMessageId, receipt.fingerprint, JSON.stringify(receipt.acceptance),
  );
}
