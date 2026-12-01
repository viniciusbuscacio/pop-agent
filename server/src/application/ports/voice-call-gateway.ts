/**
 * The provider side of a voice call (docs/specs/Spec-Pop-Frontend.md, "Voice
 * calls"). The provider hears and speaks; it never decides. Everything it
 * reports is a measurement or the owner's own words, and everything it says is
 * text the application handed it.
 */

export type VoiceCallFailure =
  /** The owner has not allowed the provider's key for voice calls. */
  | 'not_allowed'
  /** No usable provider key is stored. */
  | 'no_key'
  /** The provider refused the key. */
  | 'unauthorized'
  /** The provider refused the offer or the session configuration. */
  | 'rejected'
  /** The provider could not be reached, or answered too late. */
  | 'unreachable';

/** A failure with fixed words the owner can act on. Never provider text. */
export class VoiceCallError extends Error {
  constructor(
    readonly failure: VoiceCallFailure,
    message: string,
  ) {
    super(message);
    this.name = 'VoiceCallError';
  }
}

export interface VoiceCallUsage {
  tokensIn: number;
  tokensOut: number;
  /** The part of each total that was audio; the rest was text. */
  audioTokensIn: number;
  audioTokensOut: number;
}

export type VoiceCallEvent =
  /** The owner finished saying something and the provider transcribed it. */
  | { kind: 'utterance'; id: string; text: string; audioSeconds?: number }
  /** Sound that may be speech began. Not yet a reason to do anything. */
  | { kind: 'speech-started' }
  /** The words heard so far in an utterance still in progress. */
  | { kind: 'partial'; id: string; text: string }
  /**
   * Playback of `text` was cut short without the application asking. The
   * provider does this whenever the microphone picks up what might be speech.
   * `fraction` is how much had played, when the total duration is known.
   * Nothing else is spoken until the application answers with speak-first,
   * continueSpeaking or stopSpeaking.
   */
  | { kind: 'cut'; text: string; playedMs: number; fraction?: number }
  /** One piece of text finished playing, or was cut short. */
  | { kind: 'spoken'; completed: boolean; usage?: VoiceCallUsage }
  /** The provider session is gone, whoever ended it. */
  | { kind: 'closed' };

export interface VoiceCallSession {
  /** The provider's SDP answer for the browser. */
  readonly sdpAnswer: string;
  /**
   * Queues text to be spoken word for word. Never executes or answers it.
   * `first` puts it ahead of the queue and resumes speaking after a cut.
   */
  speak(text: string, first?: boolean): void;
  /** Resumes the queue after a cut, with nothing to say again. */
  continueSpeaking(): void;
  /** Drops queued speech and cuts off whatever is playing. True when there was something to cut. */
  stopSpeaking(): boolean;
  /** Ends the provider session. Safe to call more than once. */
  close(): Promise<void>;
}

export interface VoiceCallOpenInput {
  /** The browser's SDP offer. */
  sdp: string;
  /** ISO-639-1 hint for transcription; omitted when unknown. */
  language?: string;
  onEvent: (event: VoiceCallEvent) => void;
}

export interface VoiceCallGateway {
  /** Whether a call could be opened right now, without opening one. */
  availability(): 'ok' | 'not_allowed' | 'no_key';
  /** Throws {@link VoiceCallError}. */
  open(input: VoiceCallOpenInput): Promise<VoiceCallSession>;
}
