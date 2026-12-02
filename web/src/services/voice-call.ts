import type { VoiceCallDTO, VoiceCallStartResponse, VoiceCallStateResponse } from '@pop-agent/shared';
import { apiRequest } from './api';

/**
 * The browser half of a voice call (docs/specs/Spec-Pop-Frontend.md, "Voice
 * calls"). This device carries audio and nothing else: the microphone goes out
 * and the voice comes back over WebRTC, negotiated through the Pop Agent
 * server. No provider credential reaches the page, and no data channel is
 * opened, so the page has no way to instruct the voice session -- what is
 * heard becomes a message on the server, and what is said is decided there.
 */

export type VoiceCallFailure = 'mic_unavailable' | 'mic_denied' | 'connection_failed';

/** A failure of this device, as opposed to a refusal by the server (an ApiError). */
export class VoiceCallDeviceError extends Error {
  constructor(readonly failure: VoiceCallFailure) {
    super(failure);
    this.name = 'VoiceCallDeviceError';
  }
}

export interface VoiceCallConnection {
  call: VoiceCallDTO;
  setMuted(muted: boolean): void;
  /** Releases the microphone and the connection. Does not tell the server. */
  close(): void;
}

/** How often the incoming audio is sampled to tell speech from silence. */
const SPEAKING_POLL_MS = 250;
/** Energy gained in one sample above which the voice is audibly speaking. */
const SPEAKING_ENERGY = 0.0005;

/** A dropped connection gets this long to come back before the call is over. */
const DISCONNECT_GRACE_MS = 8_000;

interface WakeLockLike {
  release(): Promise<void>;
}

export const voiceCallService = {
  state(): Promise<VoiceCallStateResponse> {
    return apiRequest<VoiceCallStateResponse>('/voice/calls');
  },

  /**
   * Stop during a call: silences what is being said and cancels the run, if
   * one is still working. It is the chat's own Stop; the server does both.
   */
  async silence(chatId: string): Promise<void> {
    await apiRequest<{ stopped: boolean }>(`/chats/${chatId}/stop`, { method: 'POST' });
  },

  /** Ends the call on the server. Accepted work keeps running in the chat. */
  async end(callId: string): Promise<void> {
    await apiRequest<{ ended: boolean }>(`/voice/calls/${callId}`, { method: 'DELETE' });
  },

  /**
   * Asks for the microphone, negotiates the call and resolves once the server
   * accepted it. `onEnded` fires when the connection is lost for good, from
   * either side. Must be called from a user gesture.
   */
  async connect(chatId: string, onEnded: () => void, onSpeaking: (speaking: boolean) => void = () => undefined): Promise<VoiceCallConnection> {
    if (typeof RTCPeerConnection === 'undefined' || navigator.mediaDevices?.getUserMedia === undefined) {
      throw new VoiceCallDeviceError('mic_unavailable');
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // Echo cancellation is what keeps the call from hearing its own voice.
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      throw new VoiceCallDeviceError('mic_denied');
    }

    const peer = new RTCPeerConnection();
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    let wakeLock: WakeLockLike | undefined;
    let graceTimer: number | undefined;
    let speakingTimer: number | undefined;
    let closed = false;

    const close = (): void => {
      if (closed) return;
      closed = true;
      window.clearTimeout(graceTimer);
      window.clearInterval(speakingTimer);
      for (const track of stream.getTracks()) track.stop();
      audio.srcObject = null;
      peer.onconnectionstatechange = null;
      peer.ontrack = null;
      peer.close();
      void wakeLock?.release().catch(() => undefined);
    };
    const lost = (): void => {
      if (closed) return;
      close();
      onEnded();
    };

    try {
      for (const track of stream.getTracks()) peer.addTrack(track, stream);
      peer.ontrack = (event) => {
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void audio.play().catch(() => undefined);
      };
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const sdp = peer.localDescription?.sdp ?? offer.sdp;
      if (sdp === undefined) throw new VoiceCallDeviceError('connection_failed');

      const started = await apiRequest<VoiceCallStartResponse>('/voice/calls', { method: 'POST', body: { chatId, sdp } });
      try {
        await peer.setRemoteDescription({ type: 'answer', sdp: started.sdp });
      } catch {
        // The server opened a call this device cannot join: do not leave it billing.
        void voiceCallService.end(started.call.id).catch(() => undefined);
        throw new VoiceCallDeviceError('connection_failed');
      }

      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;
        if (state === 'connected') {
          window.clearTimeout(graceTimer);
          graceTimer = undefined;
        } else if (state === 'failed' || state === 'closed') {
          lost();
        } else if (state === 'disconnected' && graceTimer === undefined) {
          graceTimer = window.setTimeout(lost, DISCONNECT_GRACE_MS);
        }
      };

      // Whether the voice is audible right now, read from the connection's
      // own statistics: it needs no audio graph and no signal from the server.
      // It only decides when Stop is offered; nothing depends on it for safety.
      let energy: number | undefined;
      let speaking = false;
      let quiet = 0;
      speakingTimer = window.setInterval(() => {
        void peer.getStats().then((report) => {
          if (closed) return;
          let total: number | undefined;
          report.forEach((entry: { type?: string; kind?: string; totalAudioEnergy?: number }) => {
            if (entry.type === 'inbound-rtp' && entry.kind === 'audio' && typeof entry.totalAudioEnergy === 'number') {
              total = entry.totalAudioEnergy;
            }
          });
          if (total === undefined) return;
          const gained = energy === undefined ? 0 : total - energy;
          energy = total;
          quiet = gained > SPEAKING_ENERGY ? 0 : quiet + 1;
          // Two quiet samples in a row end it: a pause between sentences does not.
          const now = gained > SPEAKING_ENERGY || (speaking && quiet < 3);
          if (now !== speaking) {
            speaking = now;
            onSpeaking(now);
          }
        }).catch(() => undefined);
      }, SPEAKING_POLL_MS);

      // A phone that locks its screen stops the microphone; keep it awake.
      const locker = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockLike> } }).wakeLock;
      void locker?.request('screen').then(
        (lock) => {
          if (closed) void lock.release().catch(() => undefined);
          else wakeLock = lock;
        },
        () => undefined,
      );

      return {
        call: started.call,
        setMuted: (muted) => {
          for (const track of stream.getAudioTracks()) track.enabled = !muted;
        },
        close,
      };
    } catch (error) {
      close();
      throw error;
    }
  },
};
