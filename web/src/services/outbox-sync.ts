import { useChatStore } from '../store/chat';
import { outbox, outboxOwner } from './outbox';
import { healthMonitor } from './health';
import { localChats } from './local-chats';

/** Delivery receipts never manufacture a live run; snapshots/SSE own execution. */
export function startOutbox(): () => void {
  const namespace = outboxOwner();
  if (!namespace) return () => undefined;
  localChats.onAdopted(chat => {
    useChatStore.getState().apply({ kind: 'chat-created', chatId: chat.id, chat });
  });
  // Conversations started locally are listed at once, and adopted by the
  // server as soon as it answers, even before anything is written in them.
  const known = new Set(useChatStore.getState().chats.map(chat => chat.id));
  const missing = localChats.list().filter(chat => !known.has(chat.id));
  if (missing.length > 0) useChatStore.setState(state => ({ chats: [...missing, ...state.chats] }));
  const adopt = () => { if (navigator.onLine !== false && healthMonitor.getState().kind === 'ok') void localChats.ensureAll(); };
  const stopAdopting = healthMonitor.subscribe(adopt);
  adopt();
  const stop = outbox.start(namespace, item => {
    // The confirmed row replaces the local preview. Queued uploads can be
    // edited on another client, so only a full server read can supply them.
    const state = useChatStore.getState();
    const hasUploads = Boolean(item.payload.attachments?.length || item.payload.filePaths?.length);
    const settledWithBodies = state.messages[item.chatId]?.some(row => row.clientMessageId === item.id
      && row.attachments.every(attachment => attachment.dataUri));
    const needsBodies = (hasUploads && !settledWithBodies)
      || state.pending[item.chatId]?.some(row => row.attachments.some(attachment => attachment.dataUri));
    void state.openChat(item.chatId, true, undefined, !needsBodies).catch(() => undefined);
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
  return () => { unsubscribe(); unsubscribeOutbox(); stopAdopting(); localChats.pause(); localChats.onAdopted(() => undefined); stop(); };
}
