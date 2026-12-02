import { randomBytes } from 'node:crypto';
import type { Chat, Message, MessageClient } from '../../domain/chat/chat.js';
import type { StartRunOptions, StartRunResult } from '../chat/run-state.js';
import type { Clock } from '../ports/clock.js';
import type { RunEvent } from '../ports/event-sink.js';
import type { Timer } from '../ports/timer.js';
import {
  VoiceCallError,
  type VoiceCallEvent,
  type VoiceCallFailure,
  type VoiceCallGateway,
  type VoiceCallSession,
} from '../ports/voice-call-gateway.js';
import { isEchoTail, isFillerOnly } from './barge-in.js';
import { isEchoOf, speakableText } from './speakable-text.js';
import { SpeechStream } from './speech-stream.js';

/**
 * Voice calls (docs/specs/Spec-Pop-Frontend.md, "Voice calls").
 *
 * A call is a second way to type and a second way to read, nothing more. What
 * the owner says is transcribed and admitted through the same run and queue
 * path as a typed message, so the model, memory, skills, tools, Plan Mode and
 * selected computer are exactly the conversation's own. What Pop Agent answers
 * is handed to the provider as text to say. The provider session has no tools
 * and never answers on its own.
 *
 * Hanging up ends the audio. A message that was already accepted keeps
 * running, and its answer lands in the conversation like any other.
 */

/** A call ends on its own after this long, whatever is happening. */
export const MAX_CALL_MS = 30 * 60_000;
/** A call with nobody talking and nothing pending ends after this long. */
export const IDLE_CALL_MS = 5 * 60_000;
const TICK_MS = 1_000;
/**
 * A spoken request that has heard nothing at all for this long gets "one
 * moment". Once anything was said for it -- usually the model announcing what
 * it is about to do -- the cue would only repeat that, so it stays quiet.
 */
export const WORKING_CUE_MS = 8_000;
/** Sentences are sent to the voice together once there is this much to say. */
const SPEECH_CHUNK_CHARS = 160;
/** A finished sentence is not kept waiting for company longer than this. */
const SPEECH_CHUNK_WAIT_MS = 1_000;
/** One answer is spoken up to this many characters; the rest is on the screen. */
export const MAX_STREAMED_CHARS = 1_500;
/** After the microphone reopens, the last words spoken may still be in the room this long. */
const ECHO_TAIL_MS = 3_000;
/** How long a spoken sentence stays a candidate for its own echo. */
const ECHO_WINDOW_MS = 30_000;
const MAX_UTTERANCE_CHARS = 8_000;

export type VoiceCallEndReason =
  | 'hangup'
  | 'replaced'
  | 'provider_closed'
  | 'idle'
  | 'max_duration'
  | 'chat_unavailable'
  | 'shutdown';

export interface VoiceCallInfo {
  id: string;
  chatId: string;
  startedAt: string;
  endsAt: string;
}

/** Measurements of one finished call. Never audio, words or identifiers of content. */
export interface VoiceCallReport {
  chatId: string;
  reason: VoiceCallEndReason;
  durationMs: number;
  utterances: number;
  spoken: number;
  /** Times Stop silenced what the call was saying. */
  interruptions: number;
  audioSeconds: number;
  tokensIn: number;
  tokensOut: number;
  audioTokensIn: number;
  audioTokensOut: number;
}

/** Published OpenAI prices, in US dollars: per million tokens, and per minute of live transcription. */
const VOICE_CALL_PRICES: Readonly<Record<string, { textIn: number; textOut: number; audioIn: number; audioOut: number }>> = {
  'gpt-realtime-2.1-mini': { textIn: 0.6, textOut: 2.4, audioIn: 10, audioOut: 20 },
};
const LIVE_TRANSCRIPTION_USD_PER_MINUTE: Readonly<Record<string, number>> = {
  'gpt-live-transcribe': 0.017,
};

/**
 * Estimated US dollars for one call: the voice model's tokens at their audio
 * and text rates, plus the transcribed minutes. Undefined when either model's
 * price is not known. An estimate, never an invoice.
 */
export function estimateVoiceCallUsd(
  report: Pick<VoiceCallReport, 'audioSeconds' | 'tokensIn' | 'tokensOut' | 'audioTokensIn' | 'audioTokensOut'>,
  models: { voice: string; transcription: string },
): number | undefined {
  const price = VOICE_CALL_PRICES[models.voice];
  const perMinute = LIVE_TRANSCRIPTION_USD_PER_MINUTE[models.transcription];
  if (price === undefined || perMinute === undefined) return undefined;
  const textIn = Math.max(0, report.tokensIn - report.audioTokensIn);
  const textOut = Math.max(0, report.tokensOut - report.audioTokensOut);
  const tokens =
    (textIn * price.textIn + report.audioTokensIn * price.audioIn + textOut * price.textOut + report.audioTokensOut * price.audioOut) /
    1_000_000;
  return tokens + (report.audioSeconds / 60) * perMinute;
}

export interface VoiceCallOrigin {
  client?: MessageClient;
  localConnectionId?: string;
}

export type VoiceCallStartResult =
  | { ok: true; call: VoiceCallInfo; sdp: string }
  | { ok: false; reason: 'chat_not_found' | 'chat_archived' | 'call_active' | 'call_ended' }
  | { ok: false; reason: VoiceCallFailure; message: string };

interface QueueWrite {
  ok: boolean;
  message?: { id: string };
}

export interface VoiceCallDeps {
  gateway: VoiceCallGateway;
  chats: {
    get(id: string): Chat | undefined;
    getMessages(chatId: string, options: { limit?: number }): Message[] | undefined;
  };
  runs: {
    startRun(chatId: string, text: string, attachments: never[], options: StartRunOptions): StartRunResult;
    liveRun(chatId: string): { runId: string } | undefined;
  };
  queue: {
    enqueue(
      chatId: string,
      input: {
        text: string;
        attachments: never[];
        filePaths: never[];
        deliveryMode: 'steer';
        executionMode: 'normal' | 'plan';
        client?: MessageClient;
        localConnectionId?: string;
      },
    ): QueueWrite;
  };
  clock: Clock;
  timer: Timer;
  /** The owner's language as an ISO-639-1 code, or nothing when unknown. */
  language: () => string | undefined;
  /** Called once per finished call. Must not throw. */
  report?: (report: VoiceCallReport) => void;
  limits?: { maxMs?: number; idleMs?: number };
}

/** What has been made of one answer's text so far. */
interface AnswerSpeech {
  filter: SpeechStream;
  /** Finished sentences not yet handed to the voice. */
  ready: string;
  readySince: number | undefined;
  spokenChars: number;
  /** Nothing more of this answer is spoken: it hit the limit, or Stop was pressed. */
  closed: boolean;
  /** Whether the limit cut it, so the call points to the screen. */
  capped: boolean;
}

interface ActiveCall {
  info: VoiceCallInfo;
  session: VoiceCallSession;
  origin: VoiceCallOrigin;
  startedAtMs: number;
  lastActivityMs: number;
  /** Runs whose answer this call owes the owner out loud. */
  runIds: Set<string>;
  /** The speech of each answer still being written, by run. */
  streams: Map<string, AnswerSpeech>;
  /** Follow-ups this call queued, until the run that serves them starts. */
  queuedIds: Set<string>;
  seenUtterances: Set<string>;
  recentlySpoken: { text: string; at: number }[];
  /** When the microphone last reopened after the call spoke. */
  listeningSince: number | undefined;
  /** When the oldest unanswered spoken request was accepted. */
  waitingSince: number | undefined;
  cueSaid: boolean;
  /** Whether anything was said since that request was accepted. */
  saidWhileWaiting: boolean;
  /** Names the provider session in use; events of a replaced one are ignored. */
  sessionToken: symbol;
  stopTimer: () => void;
  report: Omit<VoiceCallReport, 'reason' | 'durationMs'>;
}

/** Owner languages written in the Latin alphabet. */
const LATIN_LANGUAGES: ReadonlySet<string> = new Set(['en', 'pt', 'es', 'fr', 'de', 'it']);

type Phrase = 'confirm' | 'failed' | 'stopped' | 'notAccepted' | 'more' | 'working';

/** The few sentences the call itself says, in the owner's language. */
const PHRASES: Record<string, Record<Phrase, string>> = {
  en: {
    confirm: 'This needs your confirmation on the screen.',
    failed: 'The task failed. The details are in the chat.',
    stopped: 'The assistant is stopped on the server.',
    notAccepted: 'I could not accept that. Please try again.',
    more: 'The rest is on the screen.',
    working: 'One moment.',
  },
  pt: {
    confirm: 'Isso precisa da sua confirmação na tela.',
    failed: 'A tarefa falhou. Os detalhes estão no chat.',
    stopped: 'O assistente está parado no servidor.',
    notAccepted: 'Não consegui aceitar isso. Tente de novo.',
    more: 'O restante está na tela.',
    working: 'Um momento.',
  },
  es: {
    confirm: 'Esto necesita tu confirmación en la pantalla.',
    failed: 'La tarea falló. Los detalles están en el chat.',
    stopped: 'El asistente está detenido en el servidor.',
    notAccepted: 'No pude aceptar eso. Inténtalo de nuevo.',
    more: 'El resto está en la pantalla.',
    working: 'Un momento.',
  },
  fr: {
    confirm: "Cela demande votre confirmation à l'écran.",
    failed: 'La tâche a échoué. Les détails sont dans la conversation.',
    stopped: "L'assistant est arrêté sur le serveur.",
    notAccepted: "Je n'ai pas pu accepter cela. Veuillez réessayer.",
    more: "La suite est à l'écran.",
    working: 'Un instant.',
  },
  de: {
    confirm: 'Das braucht deine Bestätigung auf dem Bildschirm.',
    failed: 'Die Aufgabe ist fehlgeschlagen. Die Details stehen im Chat.',
    stopped: 'Der Assistent ist auf dem Server angehalten.',
    notAccepted: 'Das konnte ich nicht annehmen. Bitte versuche es noch einmal.',
    more: 'Der Rest steht auf dem Bildschirm.',
    working: 'Einen Moment.',
  },
  it: {
    confirm: 'Questo richiede la tua conferma sullo schermo.',
    failed: "L'attività non è riuscita. I dettagli sono nella chat.",
    stopped: "L'assistente è fermo sul server.",
    notAccepted: 'Non sono riuscito ad accettarlo. Riprova.',
    more: 'Il resto è sullo schermo.',
    working: 'Un momento.',
  },
};

export class VoiceCallService {
  private active: ActiveCall | undefined;
  private starting = false;
  /** The last call that ended, so a reconnect can tell a drop from a decision. */
  private lastEnded: { id: string; reason: VoiceCallEndReason } | undefined;

  constructor(private readonly deps: VoiceCallDeps) {}

  /** Whether a call could start right now; `false` hides the control. */
  available(): boolean {
    return this.deps.gateway.availability() === 'ok';
  }

  current(): VoiceCallInfo | undefined {
    return this.active?.info;
  }

  /**
   * `resume` names the call a device was on when its connection dropped. The
   * call carries on with a new audio connection when it is still up, starts
   * again when only the provider gave up on it, and is refused when it was
   * ended on purpose or another call took its place.
   */
  async start(input: { chatId: string; sdp: string; origin?: VoiceCallOrigin; resume?: string }): Promise<VoiceCallStartResult> {
    const chat = this.deps.chats.get(input.chatId);
    if (chat === undefined) return { ok: false, reason: 'chat_not_found' };
    if (chat.archived) return { ok: false, reason: 'chat_archived' };
    if (this.starting) return { ok: false, reason: 'call_active' };
    if (input.resume !== undefined) {
      const current = this.active;
      if (current !== undefined) {
        if (current.info.id !== input.resume || current.info.chatId !== input.chatId) return { ok: false, reason: 'call_ended' };
        return this.reconnect(current, input.sdp);
      }
      // Idle, the time limit, a hang-up: a lost connection must not undo them.
      if (this.lastEnded?.id !== input.resume || this.lastEnded.reason !== 'provider_closed') {
        return { ok: false, reason: 'call_ended' };
      }
    }
    this.starting = true;
    // One call per installation: one owner, one voice, one bill. A new call
    // replaces the one in progress rather than being refused, because the
    // usual reason for a second start is a page that reloaded mid-call and
    // can no longer reach the first.
    await this.end('replaced');

    // Events can arrive before `open` resolves; they wait for the call to exist.
    const early: VoiceCallEvent[] = [];
    let deliver = (event: VoiceCallEvent): void => {
      early.push(event);
    };
    let session: VoiceCallSession;
    try {
      const language = this.deps.language();
      session = await this.deps.gateway.open({
        sdp: input.sdp,
        ...(language === undefined ? {} : { language }),
        onEvent: (event) => deliver(event),
      });
    } catch (error) {
      this.starting = false;
      if (error instanceof VoiceCallError) return { ok: false, reason: error.failure, message: error.message };
      return { ok: false, reason: 'unreachable', message: 'The voice provider could not be reached.' };
    }

    const now = this.deps.clock.now();
    const id = `call-${randomBytes(8).toString('hex')}`;
    const call: ActiveCall = {
      info: {
        id,
        chatId: input.chatId,
        startedAt: new Date(now).toISOString(),
        endsAt: new Date(now + this.maxMs()).toISOString(),
      },
      session,
      origin: input.origin ?? {},
      startedAtMs: now,
      lastActivityMs: now,
      runIds: new Set(),
      streams: new Map(),
      queuedIds: new Set(),
      seenUtterances: new Set(),
      recentlySpoken: [],
      listeningSince: undefined,
      waitingSince: undefined,
      cueSaid: false,
      saidWhileWaiting: false,
      sessionToken: Symbol('voice-session'),
      stopTimer: () => undefined,
      report: { chatId: input.chatId, utterances: 0, spoken: 0, interruptions: 0, audioSeconds: 0, tokensIn: 0, tokensOut: 0, audioTokensIn: 0, audioTokensOut: 0 },
    };
    call.stopTimer = this.deps.timer.every(TICK_MS, () => this.tick(id));
    this.active = call;
    this.starting = false;
    const token = call.sessionToken;
    deliver = (event) => this.onProviderEvent(id, token, event);
    for (const event of early) deliver(event);
    return { ok: true, call: call.info, sdp: session.sdpAnswer };
  }

  /**
   * The same call over a new audio connection: its limits, its pending
   * answers and its report carry on. What was being said when the connection
   * dropped is not said again; it is in the conversation.
   */
  private async reconnect(call: ActiveCall, sdp: string): Promise<VoiceCallStartResult> {
    this.starting = true;
    const previous = call.session;
    const previousToken = call.sessionToken;
    const token = Symbol('voice-session');
    // From here the old session is no longer heard, so its closing cannot end the call.
    call.sessionToken = token;
    let session: VoiceCallSession;
    try {
      const language = this.deps.language();
      session = await this.deps.gateway.open({
        sdp,
        ...(language === undefined ? {} : { language }),
        onEvent: (event) => this.onProviderEvent(call.info.id, token, event),
      });
    } catch (error) {
      call.sessionToken = previousToken;
      this.starting = false;
      if (error instanceof VoiceCallError) return { ok: false, reason: error.failure, message: error.message };
      return { ok: false, reason: 'unreachable', message: 'The voice provider could not be reached.' };
    }
    this.starting = false;
    if (this.active !== call) {
      // The call ended while the new connection was opening.
      try {
        await session.close();
      } catch {
        // Already gone is the state we want.
      }
      return { ok: false, reason: 'call_ended' };
    }
    call.session = session;
    call.listeningSince = undefined;
    call.lastActivityMs = this.deps.clock.now();
    try {
      await previous.close();
    } catch {
      // Already gone is the state we want.
    }
    return { ok: true, call: call.info, sdp: session.sdpAnswer };
  }

  /**
   * Stop, pressed on any device for this conversation: whatever the call is
   * saying or about to say is dropped, and the microphone opens again. The
   * caller cancels the run; this only makes the voice agree with it.
   */
  silence(chatId: string): boolean {
    const call = this.active;
    if (call === undefined || call.info.chatId !== chatId) return false;
    // The answers being written right now are not spoken any further either.
    for (const speech of call.streams.values()) {
      speech.closed = true;
      speech.ready = '';
      speech.readySince = undefined;
    }
    const stopped = call.session.stopSpeaking();
    if (stopped) call.report.interruptions += 1;
    return stopped;
  }

  /** Ends the audio. Accepted work keeps running in the conversation. */
  async hangUp(callId: string): Promise<boolean> {
    if (this.active?.info.id !== callId) return false;
    await this.end('hangup');
    return true;
  }

  /** For process shutdown: no provider session may outlive the server. */
  async shutdown(): Promise<void> {
    await this.end('shutdown');
  }

  /** Fed every run event; only those of the call's own conversation matter. */
  observe(event: RunEvent): void {
    const call = this.active;
    if (call === undefined || !('chatId' in event) || event.chatId !== call.info.chatId) return;

    if (event.kind === 'chat-deleted' || (event.kind === 'chat-archived-changed' && event.archived)) {
      void this.end('chat_unavailable');
      return;
    }
    if (event.kind === 'run-started') {
      if (event.queuedMessageId !== undefined && call.queuedIds.delete(event.queuedMessageId)) {
        call.runIds.add(event.runId);
      }
      return;
    }
    if (!('runId' in event) || event.runId === undefined || !call.runIds.has(event.runId)) return;

    if (event.kind === 'delta') {
      // The answer is spoken while it is written, a sentence at a time.
      const speech = this.speechOf(call, event.runId);
      this.addSpeech(call, speech, speech.filter.push(event.text));
    } else if (event.kind === 'tool') {
      // "Let me check your files" is said before the files are checked, even
      // when the model did not bother to end the sentence.
      const speech = call.streams.get(event.runId);
      if (event.status === 'start' && speech !== undefined) {
        this.addSpeech(call, speech, speech.filter.flush());
        this.flushSpeech(call, speech);
      }
    } else if (event.kind === 'steering-delivered') {
      const speech = call.streams.get(event.runId);
      if (speech !== undefined) {
        this.addSpeech(call, speech, speech.filter.flush());
        this.flushSpeech(call, speech);
      }
    } else if (event.kind === 'confirm') {
      const speech = call.streams.get(event.runId);
      if (speech !== undefined) this.flushSpeech(call, speech);
      // Approval is never given by voice: a misheard "yes" must not delete anything.
      this.say(call, this.phrase('confirm'));
      this.settle(call, true);
    } else if (event.kind === 'done') {
      call.runIds.delete(event.runId);
      call.lastActivityMs = this.deps.clock.now();
      this.settle(call);
      const speech = call.streams.get(event.runId);
      if (speech !== undefined) {
        // Spoken as it was written: only the last sentence is left to say.
        call.streams.delete(event.runId);
        this.addSpeech(call, speech, speech.filter.flush());
        if (!speech.closed || speech.capped) {
          if (speech.filter.omitted || speech.capped) speech.ready = `${speech.ready}${this.phrase('more')}`;
          speech.closed = false;
          this.flushSpeech(call, speech);
        }
        return;
      }
      const answer = this.deps.chats
        .getMessages(call.info.chatId, { limit: 20 })
        ?.find((message) => message.id === event.messageId);
      if (answer === undefined || answer.role !== 'assistant') return;
      const speakable = speakableText(answer.content);
      const text = speakable.partial
        ? `${speakable.text} ${this.phrase('more')}`.trim()
        : speakable.text;
      this.say(call, text);
    } else if (event.kind === 'error') {
      call.runIds.delete(event.runId);
      call.streams.delete(event.runId);
      call.lastActivityMs = this.deps.clock.now();
      this.settle(call);
      // The owner stopped it; saying so would only talk over them.
      if (event.code !== 'aborted') this.say(call, this.phrase('failed'));
    }
  }

  private onProviderEvent(callId: string, token: symbol, event: VoiceCallEvent): void {
    const call = this.active;
    if (call === undefined || call.info.id !== callId || call.sessionToken !== token) return;
    const now = this.deps.clock.now();

    if (event.kind === 'closed') {
      void this.end('provider_closed');
    } else if (event.kind === 'speech-started') {
      call.lastActivityMs = now;
    } else if (event.kind === 'listening') {
      call.listeningSince = now;
    } else if (event.kind === 'spoken') {
      call.lastActivityMs = now;
      if (event.completed) call.report.spoken += 1;
      call.report.tokensIn += event.usage?.tokensIn ?? 0;
      call.report.tokensOut += event.usage?.tokensOut ?? 0;
      call.report.audioTokensIn += event.usage?.audioTokensIn ?? 0;
      call.report.audioTokensOut += event.usage?.audioTokensOut ?? 0;
    } else {
      call.lastActivityMs = now;
      call.report.audioSeconds += event.audioSeconds ?? 0;
      this.onUtterance(call, event.id, event.text, now);
    }
  }

  private onUtterance(call: ActiveCall, id: string, heard: string, now: number): void {
    // A reconnect may replay the same transcript; one utterance is one message.
    if (call.seenUtterances.has(id)) return;
    call.seenUtterances.add(id);
    const text = heard.replace(/\s+/g, ' ').trim().slice(0, MAX_UTTERANCE_CHARS);
    if (text.length === 0) return;
    // A cough or a door transcribed as a word in another alphabet is noise,
    // not a request: the owner's language is written in Latin letters.
    if (!this.isOwnersLanguage(text)) return;
    // "Hum" while listening is not a request, and must not be answered.
    if (isFillerOnly(text)) return;
    call.recentlySpoken = call.recentlySpoken.filter((entry) => now - entry.at <= ECHO_WINDOW_MS);
    if (call.recentlySpoken.some((entry) => isEchoOf(text, entry.text))) return;
    // The microphone was closed while the call spoke, but the last word can
    // still be in the room the moment it reopens.
    const last = call.recentlySpoken.at(-1);
    if (
      last !== undefined &&
      call.listeningSince !== undefined &&
      now - call.listeningSince <= ECHO_TAIL_MS &&
      isEchoTail(text, last.text)
    ) {
      return;
    }
    call.report.utterances += 1;
    this.admit(call, text);
  }

  /** False for noise transcribed in an alphabet the owner does not write in. */
  private isOwnersLanguage(text: string): boolean {
    return !LATIN_LANGUAGES.has(this.deps.language() ?? 'en') || /[\p{Script=Latin}\p{N}]/u.test(text);
  }

  /** The same admission a typed message gets: start a run, or join the queue. */
  private admit(call: ActiveCall, text: string): void {
    const chat = this.deps.chats.get(call.info.chatId);
    if (chat === undefined || chat.archived) {
      void this.end('chat_unavailable');
      return;
    }
    const executionMode = chat.executionMode ?? 'normal';
    const result = this.deps.runs.startRun(call.info.chatId, text, [], { ...call.origin, executionMode });
    if (result.ok) {
      call.runIds.add(result.runId);
      call.waitingSince ??= this.deps.clock.now();
      return;
    }
    if (result.reason === 'llm_stopped') {
      this.say(call, this.phrase('stopped'));
      return;
    }
    if (result.reason !== 'run_in_progress' && result.reason !== 'deployment_pending') {
      void this.end('chat_unavailable');
      return;
    }
    const queued = this.deps.queue.enqueue(call.info.chatId, {
      text,
      attachments: [],
      filePaths: [],
      deliveryMode: 'steer',
      executionMode,
      ...call.origin,
    });
    if (!queued.ok || queued.message === undefined) {
      this.say(call, this.phrase('notAccepted'));
      return;
    }
    call.queuedIds.add(queued.message.id);
    call.waitingSince ??= this.deps.clock.now();
    // Steering joins the run already in flight, so that run's answer is ours too.
    const live = this.deps.runs.liveRun(call.info.chatId);
    if (live !== undefined) call.runIds.add(live.runId);
  }

  private speechOf(call: ActiveCall, runId: string): AnswerSpeech {
    let speech = call.streams.get(runId);
    if (speech === undefined) {
      speech = { filter: new SpeechStream(), ready: '', readySince: undefined, spokenChars: 0, closed: false, capped: false };
      call.streams.set(runId, speech);
    }
    return speech;
  }

  /** Queues finished sentences, and hands them to the voice once there is enough to say. */
  private addSpeech(call: ActiveCall, speech: AnswerSpeech, text: string): void {
    if (speech.closed || text.length === 0) return;
    const room = MAX_STREAMED_CHARS - speech.spokenChars - speech.ready.length;
    if (text.length > room) {
      // A long answer belongs on the screen: say what fits, whole sentences only.
      const head = text.slice(0, Math.max(0, room));
      const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
      speech.ready += end === -1 ? '' : head.slice(0, end + 2);
      speech.closed = true;
      speech.capped = true;
    } else {
      speech.ready += text;
    }
    if (speech.ready.length > 0) speech.readySince ??= this.deps.clock.now();
    if (speech.ready.length >= SPEECH_CHUNK_CHARS) this.flushSpeech(call, speech);
  }

  private flushSpeech(call: ActiveCall, speech: AnswerSpeech): void {
    const text = speech.ready.trim();
    speech.ready = '';
    speech.readySince = undefined;
    if (text.length === 0) return;
    speech.spokenChars += text.length;
    this.say(call, text);
  }

  /** An answer arrived (or the screen now asks): the wait, and its cue, start over. */
  private settle(call: ActiveCall, keepWaiting = false): void {
    const pending = call.runIds.size > 0 || call.queuedIds.size > 0;
    if (keepWaiting && pending) {
      // The confirmation sentence was the sign of life; do not add another.
      call.cueSaid = true;
      return;
    }
    call.waitingSince = pending ? this.deps.clock.now() : undefined;
    call.cueSaid = false;
    call.saidWhileWaiting = false;
  }

  private say(call: ActiveCall, text: string): void {
    if (text.length === 0) return;
    // The owner has now heard something for what they asked.
    if (call.waitingSince !== undefined) call.saidWhileWaiting = true;
    call.recentlySpoken.push({ text, at: this.deps.clock.now() });
    call.session.speak(text);
  }

  private phrase(key: Phrase): string {
    return (PHRASES[this.deps.language() ?? 'en'] ?? PHRASES['en'])![key];
  }

  private tick(callId: string): void {
    const call = this.active;
    if (call === undefined || call.info.id !== callId) return;
    const now = this.deps.clock.now();
    if (now - call.startedAtMs >= this.maxMs()) {
      void this.end('max_duration');
      return;
    }
    for (const speech of call.streams.values()) {
      if (speech.readySince !== undefined && now - speech.readySince >= SPEECH_CHUNK_WAIT_MS) this.flushSpeech(call, speech);
    }
    // Silence while a task is working is patience, not abandonment.
    const pending = call.runIds.size > 0 || call.queuedIds.size > 0;
    // But the owner cannot see a spinner: when nothing at all has been said
    // for the request after a while, say so, once.
    if (pending && !call.cueSaid && !call.saidWhileWaiting && call.waitingSince !== undefined && now - call.waitingSince >= WORKING_CUE_MS) {
      call.cueSaid = true;
      this.say(call, this.phrase('working'));
    }
    if (!pending && now - call.lastActivityMs >= (this.deps.limits?.idleMs ?? IDLE_CALL_MS)) {
      void this.end('idle');
    }
  }

  private maxMs(): number {
    return this.deps.limits?.maxMs ?? MAX_CALL_MS;
  }

  private async end(reason: VoiceCallEndReason): Promise<void> {
    const call = this.active;
    if (call === undefined) return;
    this.active = undefined;
    this.lastEnded = { id: call.info.id, reason };
    call.stopTimer();
    try {
      await call.session.close();
    } catch {
      // Already gone is the state we want.
    }
    try {
      this.deps.report?.({
        ...call.report,
        reason,
        durationMs: this.deps.clock.now() - call.startedAtMs,
      });
    } catch {
      // Measuring must never break a call.
    }
  }
}
