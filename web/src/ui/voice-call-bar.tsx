import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Phone } from 'lucide-react';
import { t } from '../i18n';
import { useVoiceCallStore } from '../store/voice-call';
import { Button } from './controls';

/**
 * The call in progress, above the composer (docs/specs/Spec-Pop-Frontend.md,
 * "Voice calls"). It shows on every chat while a call is up, because a call
 * the owner cannot see is a microphone they cannot switch off.
 */
export function VoiceCallBar({ chatId }: { chatId: string }) {
  const status = useVoiceCallStore((state) => state.status);
  const callChatId = useVoiceCallStore((state) => state.chatId);
  const muted = useVoiceCallStore((state) => state.muted);
  // Off by the owner's hand, or because the call is answering: either way it
  // is off, and the control offers to switch it on.
  const micOff = useVoiceCallStore((state) => state.muted || !state.listening);
  const startedAt = useVoiceCallStore((state) => state.startedAt);
  const hangUp = useVoiceCallStore((state) => state.hangUp);
  const toggleMuted = useVoiceCallStore((state) => state.toggleMuted);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (status !== 'active') return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  if (status === 'idle') return null;
  const elsewhere = callChatId !== undefined && callChatId !== chatId;
  const label = status === 'connecting'
    ? t('call.connecting')
    : status === 'reconnecting'
      ? t('call.reconnecting')
      : muted
      ? t('call.muted')
      : t('call.listening');

  return (
    <div
      data-testid="voice-call-bar"
      role="status"
      className="mx-auto flex w-full shrink-0 flex-wrap items-center gap-2 px-4 py-1 text-sm md:w-[95%]"
    >
      <span className="min-w-0 flex-1 truncate">
        {/* A badge whose background breathes in the accent colour: a live
            microphone must be noticed at a glance, not found. It holds a
            steady tint for anyone who asked for less motion. */}
        <span data-testid="voice-call-live" className="call-live inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium text-[var(--screen-fg)]">
          <Phone size={14} aria-hidden="true" />
          <span data-testid="voice-call-status">{label}</span>
        </span>
        {status === 'active' && startedAt !== undefined ? (
          <span data-testid="voice-call-elapsed" className="text-[var(--muted)]"> · {elapsed(now - startedAt)}</span>
        ) : null}
        {elsewhere ? (
          <>
            {' · '}
            <Link data-testid="voice-call-chat" to={`/chat/${callChatId}`} className="text-[var(--accent)] underline underline-offset-2">
              {t('call.otherChat')}
            </Link>
          </>
        ) : null}
      </span>
      {status === 'active' ? (
        <Button type="button" size="sm" variant="ghost" data-testid="voice-call-mute" aria-pressed={micOff} onClick={toggleMuted}>
          {micOff ? t('call.unmute') : t('call.mute')}
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="danger" data-testid="voice-call-end" onClick={() => void hangUp()}>
        {t('call.end')}
      </Button>
    </div>
  );
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}
