import { create } from 'zustand';
import { t } from '../i18n';
import { ApiError } from '../services/api';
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
  status: 'idle' | 'connecting' | 'active';
  chatId: string | undefined;
  callId: string | undefined;
  muted: boolean;
  /** Whether the call's voice is audible right now; Stop is offered while it is. */
  speaking: boolean;
  /** Epoch milliseconds, for the elapsed clock. */
  startedAt: number | undefined;
  refresh: () => Promise<void>;
  start: (chatId: string) => Promise<void>;
  hangUp: () => Promise<void>;
  /** Stop: silence what is being said, and cancel the run if one is working. */
  silence: () => Promise<void>;
  toggleMuted: () => void;
}

let connection: VoiceCallConnection | undefined;
/** Bumped by every start and hang-up, so a late answer knows it was overtaken. */
let attempt = 0;

const IDLE = { status: 'idle', chatId: undefined, callId: undefined, muted: false, speaking: false, startedAt: undefined } as const;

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
    set({ status: 'connecting', chatId, muted: false });
    try {
      const opened = await voiceCallService.connect(chatId, () => {
        if (mine !== attempt) return;
        connection = undefined;
        set({ ...IDLE });
        notify(t('call.ended'));
      }, (speaking) => {
        if (mine === attempt) set({ speaking });
      });
      if (mine !== attempt) {
        // Cancelled while it was connecting: a call nobody asked for anymore
        // must not stay open, here or on the server.
        opened.close();
        void voiceCallService.end(opened.call.id).catch(() => undefined);
        return;
      }
      connection = opened;
      set({ status: 'active', callId: opened.call.id, startedAt: Date.now() });
    } catch (error) {
      if (mine !== attempt) return;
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
    const { callId } = get();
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
    if (get().status !== 'active') return;
    const muted = !get().muted;
    connection?.setMuted(muted);
    set({ muted });
  },
}));
