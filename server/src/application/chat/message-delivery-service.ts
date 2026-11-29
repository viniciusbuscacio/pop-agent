import { createHash } from 'node:crypto';
import type { Clock } from '../ports/clock.js';
import type { MessageDeliveryKey, MessageReceipt, MessageReceiptRepo } from '../ports/message-receipt-repo.js';

/** Fingerprint canonical validated input, not mutable server-resolved file contents. */
export function messageFingerprint(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter(key => object[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export class MessageDeliveryService {
  constructor(private readonly repo: MessageReceiptRepo, private readonly clock: Clock) {}

  inspect(chatId: string, key: MessageDeliveryKey, deadline?: number):
    | { kind: 'new' }
    | { kind: 'accepted'; receipt: MessageReceipt }
    | { kind: 'mismatch' | 'expired' } {
    const receipt = this.repo.get(chatId, key.clientMessageId);
    if (receipt !== undefined) {
      return receipt.fingerprint === key.fingerprint
        ? { kind: 'accepted', receipt }
        : { kind: 'mismatch' };
    }
    // An expired retry still confirms an existing receipt, but cannot admit new work.
    if (deadline !== undefined && this.clock.now() >= deadline) return { kind: 'expired' };
    return { kind: 'new' };
  }
}
