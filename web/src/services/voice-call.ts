import type { VoiceCallDTO, VoiceCallStartResponse, VoiceCallStateResponse } from '@pop-agent/shared';
import { ApiError, apiRequest } from './api';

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
  /** Replaced when a reconnection had to start the call again. */
  call: VoiceCallDTO;
  setMuted(muted: boolean): void;
  /** Releases the microphone and the connection. Does not tell the server. */
  close(): void;
}

/** How often the incoming audio is sampled to tell speech from silence. */
const SPEAKING_POLL_MS = 250;
/** Energy gained in one sample above which the voice is audibly speaking. */
const SPEAKING_ENERGY = 0.0005;

/** A dropped connection gets this long to come back by itself. */
const DISCONNECT_GRACE_MS = 8_000;
/** After that the call is connected again, for this long before giving up. */
export const RECONNECT_WINDOW_MS = 60_000;
/** One attempt: the server must answer, and audio must flow, within this. */
const RECONNECT_ATTEMPT_MS = 10_000;
const RECONNECT_RETRY_MS = 3_000;

export interface VoiceCallReconnect {
  /** The connection dropped and is being made again. */
  onReconnecting(): void;
  /** The call is back. Its identifier changes when the server had to start it again. */
  onReconnected(call: VoiceCallDTO): void;
}

/**
 * How much audio the device holds before playing it, where the browser lets
 * a page ask: a second of margin turns a network hiccup into nothing heard,
 * at the price of hearing each answer a second later.
 */
const PLAYOUT_DELAY_MS = 1_000;

/** The delay this browser will be asked for; 0 where it cannot be asked. */
function playoutDelay(): number {
  return typeof RTCRtpReceiver !== 'undefined' && 'jitterBufferTarget' in RTCRtpReceiver.prototype ? PLAYOUT_DELAY_MS : 0;
}

interface WakeLockLike {
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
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

  /**
   * Unmute while the call is answering: the voice goes quiet and the server
   * opens the microphone. Nothing is cancelled.
   */
  async listen(callId: string): Promise<void> {
    await apiRequest<{ listening: boolean }>(`/voice/calls/${callId}/listen`, { method: 'POST' });
  },

  /** Ends the call on the server. Accepted work keeps running in the chat. */
  async end(callId: string): Promise<void> {
    await apiRequest<{ ended: boolean }>(`/voice/calls/${callId}`, { method: 'DELETE' });
  },

  /**
   * Asks for the microphone, negotiates the call and resolves once the server
   * accepted it. A connection that drops (a lift, a change of network) is
   * made again for the same call, keeping the microphone; `onEnded` fires
   * only when that fails for a minute or the call was ended on the server.
   * Must be called from a user gesture.
   */
  async connect(
    chatId: string,
    onEnded: () => void,
    onSpeaking: (speaking: boolean) => void = () => undefined,
    reconnect: VoiceCallReconnect = { onReconnecting: () => undefined, onReconnected: () => undefined },
  ): Promise<VoiceCallConnection> {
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

    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    let peer: RTCPeerConnection | undefined;
    let call: VoiceCallDTO | undefined;
    let wakeLock: WakeLockLike | undefined;
    let wakeLockPending = false;
    const holdsAudio = playoutDelay();
    let graceTimer: number | undefined;
    let attemptTimer: number | undefined;
    let retryTimer: number | undefined;
    let speakingTimer: number | undefined;
    /** When the connection was lost; undefined while the call is up. */
    let lostAt: number | undefined;
    let energy: number | undefined;
    let speaking = false;
    let quiet = 0;
    let closed = false;

    const dropPeer = (): void => {
      window.clearTimeout(graceTimer);
      graceTimer = undefined;
      window.clearTimeout(attemptTimer);
      attemptTimer = undefined;
      if (peer === undefined) return;
      peer.onconnectionstatechange = null;
      peer.ontrack = null;
      peer.close();
      peer = undefined;
      energy = undefined;
    };
    const close = (): void => {
      if (closed) return;
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(speakingTimer);
      dropPeer();
      for (const track of stream.getTracks()) track.stop();
      audio.srcObject = null;
      document.removeEventListener('visibilitychange', keepAwake);
      const lock = wakeLock;
      wakeLock = undefined;
      void lock?.release().catch(() => undefined);
    };
    // A phone that locks its screen stops the microphone; keep it awake. The
    // system takes the lock back whenever the app leaves the screen, so it is
    // asked for again every time the app returns, for as long as the call lasts.
    const keepAwake = (): void => {
      if (closed || wakeLock !== undefined || wakeLockPending || document.visibilityState !== 'visible') return;
      const locker = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockLike> } }).wakeLock;
      if (locker === undefined) return;
      wakeLockPending = true;
      void locker.request('screen').then(
        (lock) => {
          wakeLockPending = false;
          if (closed) {
            void lock.release().catch(() => undefined);
            return;
          }
          wakeLock = lock;
          lock.addEventListener?.('release', () => {
            if (wakeLock === lock) wakeLock = undefined;
            keepAwake();
          });
        },
        () => {
          wakeLockPending = false;
        },
      );
    };
    const ended = (): void => {
      if (closed) return;
      close();
      onEnded();
    };

    /** One audio connection for the call: the first, or one that replaces a lost one. */
    const negotiate = async (resume: string | undefined, signal?: AbortSignal): Promise<VoiceCallDTO> => {
      const next = new RTCPeerConnection();
      peer = next;
      for (const track of stream.getTracks()) next.addTrack(track, stream);
      next.ontrack = (event) => {
        if (holdsAudio > 0) {
          try {
            (event.receiver as RTCRtpReceiver & { jitterBufferTarget: number | null }).jitterBufferTarget = holdsAudio;
          } catch {
            // The browser's own buffer is the fallback.
          }
        }
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void audio.play().catch(() => undefined);
      };
      const offer = await next.createOffer();
      await next.setLocalDescription(offer);
      const sdp = next.localDescription?.sdp ?? offer.sdp;
      // Hung up, or overtaken by a newer attempt, while the offer was made.
      if (sdp === undefined || closed || peer !== next) throw new VoiceCallDeviceError('connection_failed');

      const started = await apiRequest<VoiceCallStartResponse>('/voice/calls', {
        method: 'POST',
        body: { chatId, sdp, ...(resume === undefined ? {} : { resume }), ...(holdsAudio > 0 ? { playoutDelayMs: holdsAudio } : {}) },
        ...(signal === undefined ? {} : { signal }),
      });
      if (closed) {
        // Hung up while this was on its way: the server must not keep it.
        void voiceCallService.end(started.call.id).catch(() => undefined);
        throw new VoiceCallDeviceError('connection_failed');
      }
      if (peer !== next) throw new VoiceCallDeviceError('connection_failed');
      try {
        await next.setRemoteDescription({ type: 'answer', sdp: started.sdp });
      } catch {
        // The server opened a call this device cannot join: do not leave it billing.
        if (resume === undefined) void voiceCallService.end(started.call.id).catch(() => undefined);
        throw new VoiceCallDeviceError('connection_failed');
      }

      next.onconnectionstatechange = () => {
        if (peer !== next) return;
        const state = next.connectionState;
        if (state === 'connected') {
          window.clearTimeout(graceTimer);
          graceTimer = undefined;
          window.clearTimeout(attemptTimer);
          attemptTimer = undefined;
          if (lostAt !== undefined) {
            lostAt = undefined;
            reconnect.onReconnected(started.call);
          }
        } else if (state === 'failed' || state === 'closed') {
          lost();
        } else if (state === 'disconnected' && graceTimer === undefined) {
          graceTimer = window.setTimeout(lost, DISCONNECT_GRACE_MS);
        }
      };
      return started.call;
    };

    const again = (): void => {
      if (closed || lostAt === undefined || call === undefined) return;
      if (Date.now() - lostAt >= RECONNECT_WINDOW_MS) {
        ended();
        return;
      }
      dropPeer();
      const control = new AbortController();
      // Covers both halves: the server answering, then audio actually flowing.
      const timer = window.setTimeout(() => {
        control.abort();
        if (attemptTimer === timer) lost();
      }, RECONNECT_ATTEMPT_MS);
      attemptTimer = timer;
      negotiate(call.id, control.signal).then(
        (resumed) => {
          call = resumed;
          connection.call = resumed;
        },
        (error: unknown) => {
          if (closed || attemptTimer !== timer) return;
          window.clearTimeout(timer);
          attemptTimer = undefined;
          // The server said no: the call was ended there, on purpose.
          if (error instanceof ApiError && error.code !== 'server_unreachable') {
            ended();
            return;
          }
          dropPeer();
          retryTimer = window.setTimeout(again, RECONNECT_RETRY_MS);
        },
      );
    };
    const lost = (): void => {
      if (closed) return;
      dropPeer();
      if (speaking) {
        speaking = false;
        onSpeaking(false);
      }
      if (lostAt === undefined) {
        lostAt = Date.now();
        reconnect.onReconnecting();
        again();
      } else {
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(again, RECONNECT_RETRY_MS);
      }
    };

    const connection: VoiceCallConnection = {
      call: undefined as unknown as VoiceCallDTO,
      setMuted: (muted) => {
        for (const track of stream.getAudioTracks()) track.enabled = !muted;
      },
      close,
    };

    try {
      call = await negotiate(undefined);
      connection.call = call;

      // Whether the voice is audible right now, read from the connection's
      // own statistics: it needs no audio graph and no signal from the server.
      // It only decides when Stop is offered; nothing depends on it for safety.
      speakingTimer = window.setInterval(() => {
        const current = peer;
        if (current === undefined) return;
        void current.getStats().then((report) => {
          if (closed || peer !== current) return;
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

      keepAwake();
      document.addEventListener('visibilitychange', keepAwake);

      return connection;
    } catch (error) {
      close();
      throw error;
    }
  },
};
