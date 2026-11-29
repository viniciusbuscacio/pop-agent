import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MessageDTO, QueuedMessageDTO } from '@pop-agent/shared';
import { outbox, deliveryPhase, deliveryStatus } from '../services/outbox';
import { t } from '../i18n';
import { healthMonitor } from '../services/health';
import { ChatMessage } from './chat-message';
import { WorkingIndicator } from './run-status-line';
import { Pressable } from './controls';

export function useLocalDeliveries(chatId: string, messages: MessageDTO[] | undefined, pending: QueuedMessageDTO[]) {
  const items = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  const confirmed = new Set([...(messages ?? []), ...pending].flatMap(message => message.clientMessageId ? [message.clientMessageId] : []));
  return items.filter(item => item.chatId === chatId && !confirmed.has(item.id));
}

/** A later message only says it waits when the one before it has stopped trying. */
function blockedAhead(items: ReturnType<typeof useLocalDeliveries>, index: number, now: number): boolean {
  return items.slice(0, index).some(item => !item.receipt && (item.blocked === true || now >= item.deadline));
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
        {...(!item.receipt && (item.blocked || now >= item.deadline) ? { onResend: () => { void outbox.resend(item.id).catch(() => setError(t('chat.delivery.resendFailed'))); } } : {})} />
      <p role="status" className="text-right text-xs text-[var(--muted)]">
        {['working', 'reconnecting', 'connected'].includes(deliveryPhase(item, now, disconnected)) ? <WorkingIndicator /> : null}{' '}
        {index > 0 && blockedAhead(items, index, now) ? t('chat.delivery.waitingEarlier') : deliveryStatus(item, now, disconnected)}
        {['refused', 'expired'].includes(deliveryPhase(item, now, disconnected)) ? <>
          {' '}
          <Pressable type="button" data-offline-local="true" data-testid="local-delivery-discard" className="underline underline-offset-2 hover:text-[var(--screen-fg)]"
            onClick={() => { if (window.confirm(t('chat.delivery.discardConfirm'))) void outbox.discard(item.id).catch(() => setError(t('chat.delivery.storageUnavailable'))); }}>
            {t('chat.delivery.discard')}
          </Pressable>
        </> : null}
      </p>
    </div>)}
    {error || outbox.error ? <p role="alert" className="text-right text-xs text-[var(--danger)]">{error ?? outbox.error}</p> : null}
  </div>;
}
