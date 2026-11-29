import { useChatStore } from '../store/chat';
import { session } from './session';
import { outbox } from './outbox';

/** Delivery receipts never manufacture a live run; snapshots/SSE own execution. */
export function startOutbox(): () => void {
  const namespace = session.filesCacheNamespace();
  if (!namespace) return () => undefined;
  const stop = outbox.start(namespace, item => {
    void useChatStore.getState().openChat(item.chatId, true).catch(() => undefined);
  });
  const reconcile = () => {
    const state = useChatStore.getState();
    for (const chatId of new Set(outbox.snapshot().map(item => item.chatId))) {
      const ids = [...(state.messages[chatId] ?? []), ...(state.pending[chatId] ?? [])]
        .flatMap(message => message.clientMessageId ? [message.clientMessageId] : []);
      if (ids.some(id => outbox.snapshot().some(item => item.chatId === chatId && item.id === id))) void outbox.reconcile(chatId, ids).catch(() => undefined);
    }
  };
  const unsubscribe = useChatStore.subscribe(reconcile);
  // Also catches SSE which won the race with the local durable write.
  const unsubscribeOutbox = outbox.subscribe(reconcile);
  return () => { unsubscribe(); unsubscribeOutbox(); stop(); };
}
