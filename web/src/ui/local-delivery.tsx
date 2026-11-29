import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MessageDTO, QueuedMessageDTO } from '@pop-agent/shared';
import { outbox, deliveryStatus } from '../services/outbox';
import { healthMonitor } from '../services/health';
import { ChatMessage } from './chat-message';
import { WorkingIndicator } from './run-status-line';

export function useLocalDeliveries(chatId: string, messages: MessageDTO[] | undefined, pending: QueuedMessageDTO[]) {
  const items = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  const confirmed = new Set([...(messages ?? []), ...pending].flatMap(message => message.clientMessageId ? [message.clientMessageId] : []));
  return items.filter(item => item.chatId === chatId && !confirmed.has(item.id));
}

export function LocalDeliveries({ items }: { items: ReturnType<typeof useLocalDeliveries> }) {
  const health = useSyncExternalStore(healthMonitor.subscribe, healthMonitor.getState);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string>();
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const disconnected = health.kind === 'offline' || health.kind === 'device-offline';
  return <div data-offline-local="true" data-testid="local-deliveries" className="contents">
    {items.map((item, index) => <div key={item.id} data-testid="local-delivery" className="flex flex-col gap-2">
      <ChatMessage localResend message={{ role: 'user', content: item.payload.text, attachments: item.payload.attachments ?? [], thinking: '', tools: [] }}
        {...(!item.receipt && (item.blocked || now >= item.deadline) ? { onResend: () => { void outbox.resend(item.id).catch(() => setError('Could not renew delivery. Message is still saved on this device.')); } } : {})} />
      <p role="status" className="text-right text-xs text-[var(--muted)]">
        {!item.receipt && !item.blocked && now < item.deadline ? <WorkingIndicator /> : null}{' '}
        {index > 0 && !item.receipt ? 'Waiting for earlier local message — ' : ''}{deliveryStatus(item, now, disconnected)}
      </p>
    </div>)}
    {error || outbox.error ? <p role="alert">{error ?? outbox.error}</p> : null}
  </div>;
}
