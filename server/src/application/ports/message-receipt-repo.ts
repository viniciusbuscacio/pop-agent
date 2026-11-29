/** A permanent acceptance identity, scoped to one chat on this owner installation. */
export interface MessageDeliveryKey {
  clientMessageId: string;
  fingerprint: string;
}

export type MessageAcceptance =
  | { kind: 'run'; runId: string; userMessageId: string }
  | { kind: 'queued'; queuedMessageId: string }
  | { kind: 'llm_stopped'; userMessageId: string };

export interface MessageReceipt extends MessageDeliveryKey {
  chatId: string;
  acceptance: MessageAcceptance;
}

/** Writes belong to the run/queue admission transaction, never a later HTTP step. */
export interface MessageReceiptRepo {
  get(chatId: string, clientMessageId: string): MessageReceipt | undefined;
}
