import { useRef, useState } from 'react';
import { Pressable, SeekBar } from './controls';
import { t } from '../i18n';

/**
 * A voice note as the owner sent it (docs/specs/Spec-Pop-Frontend.md,
 * "Composer, pending input and voice"): the recording itself, playable again,
 * with the transcript the agent actually read folded behind an arrow.
 *
 * `src` is empty while the transcript was loaded without attachment payloads;
 * the player is then disabled and the transcript is still readable.
 */
export function VoiceNote({ src, transcript }: { src: string; transcript: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  // MediaRecorder writes WebM without a duration; the browser only learns it
  // after seeking to the end once. `measuring` hides that seek from the UI.
  const measuring = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [open, setOpen] = useState(false);
  const available = src !== '';

  function toggle(): void {
    const element = audio.current;
    if (element === null) return;
    if (playing) {
      element.pause();
      return;
    }
    element.play().catch(() => setPlaying(false));
  }

  return (
    <div
      data-testid="voice-note"
      className="user-bubble flex w-72 max-w-[85%] flex-col gap-2 rounded-2xl rounded-br-sm bg-[var(--accent)] px-3 py-2 text-[var(--accent-fg)]"
    >
      {available ? (
        <audio
          ref={audio}
          src={src}
          preload="metadata"
          className="hidden"
          onLoadedMetadata={(event) => {
            const element = event.currentTarget;
            if (Number.isFinite(element.duration)) {
              setDuration(element.duration);
            } else {
              measuring.current = true;
              element.currentTime = 1e9;
            }
          }}
          onDurationChange={(event) => {
            const element = event.currentTarget;
            if (!Number.isFinite(element.duration)) return;
            setDuration(element.duration);
            if (measuring.current) {
              measuring.current = false;
              element.currentTime = 0;
            }
          }}
          onTimeUpdate={(event) => {
            if (!measuring.current) setPosition(event.currentTarget.currentTime);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPosition(0);
          }}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <Pressable
          type="button"
          data-testid="voice-note-play"
          aria-label={playing ? t('chat.voicePause') : t('chat.voicePlay')}
          title={available ? (playing ? t('chat.voicePause') : t('chat.voicePlay')) : t('chat.voiceUnavailable')}
          disabled={!available}
          onClick={toggle}
          className="grid h-8 w-8 flex-none place-items-center rounded-full"
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </Pressable>
        <SeekBar
          testId="voice-note-seek"
          label={t('chat.voiceSeek')}
          value={position}
          max={duration}
          disabled={!available || duration === 0}
          onAccent
          onSeek={(value) => {
            if (audio.current !== null) audio.current.currentTime = value;
            setPosition(value);
          }}
        />
        <span className="flex-none text-xs tabular-nums" data-testid="voice-note-time">
          {clock(playing || position > 0 ? position : duration)}
        </span>
        {transcript.length > 0 ? (
          <Pressable
            type="button"
            data-testid="voice-note-transcript-toggle"
            aria-expanded={open}
            aria-label={open ? t('chat.voiceHideTranscript') : t('chat.voiceShowTranscript')}
            title={open ? t('chat.voiceHideTranscript') : t('chat.voiceShowTranscript')}
            onClick={() => setOpen((current) => !current)}
            className="grid h-8 w-8 flex-none place-items-center rounded-full"
          >
            <ChevronIcon open={open} />
          </Pressable>
        ) : null}
      </div>
      {open ? (
        <div data-testid="voice-note-transcript" className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
          {transcript}
        </div>
      ) : null}
    </div>
  );
}

/** Seconds as m:ss. */
function clock(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}

/** The theme's own arrow, the one the composer sends with. */
function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M9 6v12M15 6v12" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 9 7 7 7-7" className={open ? 'origin-center rotate-180' : ''} />
    </svg>
  );
}
