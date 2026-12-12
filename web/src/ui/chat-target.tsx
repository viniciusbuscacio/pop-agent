import type { LocalMachineAccessDTO } from '@pop-agent/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { t } from '../i18n';
import { changeChatTarget, readChatTarget } from '../services/chat-local-target';
import { eventStream } from '../services/events';
import { localAccessService } from '../services/local-access';
import { Select } from './controls';

type Snapshot = { machineId: string | null; machines: LocalMachineAccessDTO[] };

export function ChatTarget({ chatId }: { chatId: string }) {
  return <TargetPicker key={chatId} chatId={chatId} />;
}

function TargetPicker({ chatId }: { chatId: string }) {
  const id = useId();
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const refreshAfterWrite = useRef(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (writing.current) { refreshAfterWrite.current = true; return; }
    request.current?.abort();
    const next = new AbortController();
    request.current = next;
    try {
      const [target, { machines }] = await Promise.all([
        readChatTarget(chatId, next.signal), localAccessService.machines(),
      ]);
      if (!next.signal.aborted) {
        setSnapshot({ machineId: target.machineId, machines });
        setLoadFailed(false);
      }
    } catch {
      if (!next.signal.aborted) { setSnapshot(null); setLoadFailed(true); }
    }
  }, [chatId]);

  useEffect(() => {
    void refresh();
    const onRefresh = () => { void refresh(); };
    window.addEventListener('focus', onRefresh);
    const unsubscribe = eventStream.subscribe(event => {
      if (event.kind === 'local-machines-changed' || (event.kind === 'resources-changed' &&
          (event.keys.includes('devices') || event.keys.includes(`chat:${chatId}`)))) void refresh();
    });
    const stopResume = eventStream.onResume(onRefresh);
    return () => {
      window.removeEventListener('focus', onRefresh);
      unsubscribe(); stopResume(); request.current?.abort();
    };
  }, [chatId, refresh]);

  async function choose(machineId: string | null) {
    if (!snapshot || writing.current || machineId === snapshot.machineId) return;
    if (machineId !== null && !snapshot.machines.some(m => m.enabled && m.machineId === machineId)) return;
    request.current?.abort();
    const next = new AbortController();
    request.current = next;
    writing.current = true;
    setSaving(true); setSaveFailed(false);
    try {
      const target = await changeChatTarget(chatId, machineId);
      if (!next.signal.aborted) setSnapshot({ ...snapshot, machineId: target.machineId });
    } catch {
      if (!next.signal.aborted) {
        // A lost response does not prove the server kept the previous target.
        setSaveFailed(true); setSnapshot(null); refreshAfterWrite.current = true;
      }
    } finally {
      if (!next.signal.aborted) {
        writing.current = false; setSaving(false);
        if (refreshAfterWrite.current) { refreshAfterWrite.current = false; void refresh(); }
      }
    }
  }

  const selected = snapshot?.machines.find(m => m.machineId === snapshot.machineId);
  return <Select id={id} label={t('chat.target.label')} value={snapshot?.machineId ?? ''}
    disabled={!snapshot || saving} onChange={event => void choose(event.target.value || null)}
    hint={saving ? t('chat.target.saving') : undefined}
    error={loadFailed ? t('chat.target.loadFailed') : saveFailed ? t('chat.target.saveFailed') : undefined}>
    {!snapshot ? <option value="">{t(loadFailed ? 'chat.target.unavailable' : 'chat.target.loading')}</option> : <>
      <option value="">{t('chat.target.server')}</option>
      {snapshot.machineId !== null && !selected?.enabled && <option value={snapshot.machineId} disabled>
        {t('chat.target.revoked', { name: selected?.hostname || t('chat.target.unknown') })}
      </option>}
      {snapshot.machines.filter(m => m.enabled).map(m => <option key={m.machineId} value={m.machineId}>
        {m.connected ? m.hostname : t('chat.target.offline', { name: m.hostname })}
      </option>)}
    </>}
  </Select>;
}
