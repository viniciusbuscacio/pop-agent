import { create } from 'zustand';
import { t } from '../i18n';
import { ApiError } from '../services/api';
import { callSounds } from '../services/call-sounds';
import { VoiceCallDeviceError, voiceCallService, type VoiceCallConnection } from '../services/voice-call';
import { useNotificationsStore } from './notifications';

/**
 * The one voice call this device may be on (docs/specs/Spec-Pop-Frontend.md,
 * "Voice calls"). The call belongs to a chat but outlives navigation: moving
 * to another screen does not hang up, so the state lives here and not in a
 * component.
 */
interface VoiceCallState {
  /** Whether the server would accept a call right now; hides the control when false. */
  available: boolean;
  /** `reconnecting`: the connection dropped and is being made again. */
  status: 'idle' | 'connecting' | 'active' | 'reconnecting';
  chatId: string | undefined;
  callId: string | undefined;
  /** The owner switched the microphone off; only the owner switches it back on. */
  muted: boolean;
  /**
   * Whether the server is listening. It stops from the first word of an
   * answer to its last, and the mute control shows that as muted.
   */
  listening: boolean;
  /** Whether the call's voice is audible right now; Stop is offered while it is. */
  speaking: boolean;
  /** Epoch milliseconds, for the elapsed clock. */
  startedAt: number | undefined;
  refresh: () => Promise<void>;
  start: (chatId: string) => Promise<void>;
  hangUp: () => Promise<void>;
  /** Stop: silence what is being said, and cancel the run if one is working. */
  silence: () => Promise<void>;
  /** Mute when the microphone is live; unmute when it is off, whoever switched it off. */
  toggleMuted: () => void;
  /** The server closed or opened the microphone of a call. */
  microphoneChanged: (callId: string, open: boolean) => void;
}

let connection: VoiceCallConnection | undefined;
/** Bumped by every start and hang-up, so a late answer knows it was overtaken. */
let attempt = 0;
/** Stops the ringing of the call being connected, if one is. */
let stopRinging: () => void = () => undefined;

function silenceRing(): void {
  stopRinging();
  stopRinging = () => undefined;
}

const IDLE = { status: 'idle', chatId: undefined, callId: undefined, muted: false, listening: true, speaking: false, startedAt: undefined } as const;

function notify(message: string): void {
  useNotificationsStore.getState().notify(message);
}

export const useVoiceCallStore = create<VoiceCallState>((set, get) => ({
  available: false,
  ...IDLE,

  refresh: async () => {
    try {
      set({ available: (await voiceCallService.state()).available });
    } catch {
      // Offline or signed out: the control simply stays as it was.
    }
  },

  start: async (chatId) => {
    if (get().status !== 'idle') return;
    const mine = ++attempt;
    // Straight from the tap: a browser only lets a page make sound from one.
    silenceRing();
    stopRinging = callSounds.ring();
    set({ status: 'connecting', chatId, muted: false });
    try {
      const opened = await voiceCallService.connect(chatId, () => {
        if (mine !== attempt) return;
        connection = undefined;
        set({ ...IDLE });
        callSounds.ended();
        notify(t('call.ended'));
      }, (speaking) => {
        if (mine === attempt) set({ speaking });
      }, {
        onReconnecting: () => {
          if (mine === attempt) set({ status: 'reconnecting', speaking: false });
        },
        onReconnected: (call) => {
          if (mine !== attempt) return;
          callSounds.connected();
          // A connection made again starts with the microphone open.
          set({ status: 'active', callId: call.id, listening: true });
        },
      });
      if (mine !== attempt) {
        // Cancelled while it was connecting: a call nobody asked for anymore
        // must not stay open, here or on the server.
        opened.close();
        void voiceCallService.end(opened.call.id).catch(() => undefined);
        return;
      }
      connection = opened;
      silenceRing();
      callSounds.connected();
      set({ status: 'active', callId: opened.call.id, startedAt: Date.now() });
    } catch (error) {
      if (mine !== attempt) return;
      silenceRing();
      callSounds.ended();
      connection = undefined;
      set({ ...IDLE });
      if (error instanceof VoiceCallDeviceError) {
        notify(t(error.failure === 'mic_denied' ? 'call.micDenied' : error.failure === 'mic_unavailable' ? 'call.micUnavailable' : 'call.failed'));
      } else if (error instanceof ApiError && error.code !== 'server_unreachable') {
        // The server's refusals are already sentences the owner can act on.
        notify(error.message);
        if (error.code === 'voice_calls_not_allowed' || error.code === 'voice_calls_no_key') set({ available: false });
      } else {
        notify(t('call.failed'));
      }
    }
  },

  hangUp: async () => {
    attempt += 1;
    const { callId, status } = get();
    silenceRing();
    // Hanging up is heard, whether the call was up or still ringing.
    if (status !== 'idle') callSounds.ended();
    const current = connection;
    connection = undefined;
    current?.close();
    set({ ...IDLE });
    if (callId === undefined) return;
    try {
      await voiceCallService.end(callId);
    } catch {
      // The audio is already closed here; the server ends the call when the
      // provider notices, and by its own idle limit at the latest.
    }
  },

  silence: async () => {
    const { status, chatId } = get();
    if (status !== 'active' || chatId === undefined) return;
    // Hide Stop at once; the audio follows within a moment.
    set({ speaking: false });
    try {
      await voiceCallService.silence(chatId);
    } catch {
      // Offline: the answer plays out. There is nothing local to cut.
    }
  },

  toggleMuted: () => {
    const { status, muted, listening, callId } = get();
    if (status !== 'active') return;
    if (!muted && listening) {
      connection?.setMuted(true);
      set({ muted: true });
      return;
    }
    // Unmute means "I want to speak now", whoever closed the microphone.
    connection?.setMuted(false);
    // Shown at once; the server confirms within a moment.
    set({ muted: false, listening: true });
    if (listening || callId === undefined) return;
    // The call is answering: it goes quiet and listens. Nothing is cancelled.
    void voiceCallService.listen(callId).catch(() => {
      // Offline: the answer plays out and the microphone opens after it.
    });
  },

  microphoneChanged: (callId, open) => {
    if (get().callId === callId && get().status !== 'idle') set({ listening: open });
  },
}));
