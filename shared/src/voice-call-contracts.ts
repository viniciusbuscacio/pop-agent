/**
 * Voice calls (docs/specs/Spec-Pop-Frontend.md, "Voice calls"). The browser
 * sends only its WebRTC offer; the server opens the provider session with its
 * own key and returns the answer. No provider credential, permanent or
 * temporary, ever appears in these shapes.
 */

export interface VoiceCallDTO {
  /** Pop Agent's own identifier. The provider's call ID never leaves the server. */
  id: string;
  chatId: string;
  startedAt: string;
  /** When the server will end the call on its own, whatever else happens. */
  endsAt: string;
}

export interface VoiceCallStartRequest {
  chatId: string;
  /** The browser's SDP offer. */
  sdp: string;
  /**
   * The call this device was on when its connection dropped. The same call
   * continues over the new connection, or the request is refused when that
   * call was ended on purpose.
   */
  resume?: string;
  /**
   * How long this device holds received audio before playing it, in
   * milliseconds. The server keeps the microphone closed that much longer
   * after an answer, because the answer is still being heard.
   */
  playoutDelayMs?: number;
}

/**
 * The call's microphone closed or opened on the server: it is closed from the
 * first word of an answer to its last. Like `AppearanceChangeEvent`, it is
 * deliberately not part of `StreamEvent`, which is compiled into the terminal
 * client; only clients that can be on a call receive it.
 */
export interface VoiceCallMicrophoneEvent {
  kind: 'voice-call-microphone';
  callId: string;
  open: boolean;
}

export interface VoiceCallStartResponse {
  call: VoiceCallDTO;
  /** The provider's SDP answer, applied as the remote description. */
  sdp: string;
}

export interface VoiceCallStateResponse {
  /** Whether the owner allowed voice calls and a usable key is stored. */
  available: boolean;
  /** The one call in progress on this installation, if any. */
  call: VoiceCallDTO | null;
}
