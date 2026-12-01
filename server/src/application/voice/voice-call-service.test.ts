import { beforeEach, describe, expect, it } from 'vitest';
import type { Chat, Message } from '../../domain/chat/chat.js';
import type { StartRunOptions, StartRunResult } from '../chat/run-state.js';
import type { RunEvent } from '../ports/event-sink.js';
import {
  VoiceCallError,
  type VoiceCallEvent,
  type VoiceCallGateway,
  type VoiceCallOpenInput,
  type VoiceCallSession,
} from '../ports/voice-call-gateway.js';
import { estimateVoiceCallUsd, VoiceCallService, type VoiceCallReport } from './voice-call-service.js';

const CHAT = 'chat-AAAAAAAAAAA';

class FakeSession implements VoiceCallSession {
  readonly sdpAnswer = 'v=0 answer';
  spoken: string[] = [];
  /** Texts spoken ahead of the queue: what was said again after a cut. */
  again: string[] = [];
  continued = 0;
  stops = 0;
  closes = 0;
  speak(text: string, first = false): void {
    this.spoken.push(text);
    if (first) this.again.push(text);
  }
  continueSpeaking(): void {
    this.continued += 1;
  }
  /** Whether an answer is playing, as the real session would know. */
  playing = false;
  stopSpeaking(): boolean {
    this.stops += 1;
    const cut = this.playing;
    this.playing = false;
    return cut;
  }
  close(): Promise<void> {
    this.closes += 1;
    return Promise.resolve();
  }
}

class FakeGateway implements VoiceCallGateway {
  state: 'ok' | 'not_allowed' | 'no_key' = 'ok';
  failure: VoiceCallError | undefined;
  session = new FakeSession();
  opened: VoiceCallOpenInput[] = [];
  emit: (event: VoiceCallEvent) => void = () => undefined;
  /** Events delivered before `open` resolves. */
  early: VoiceCallEvent[] = [];
  availability(): 'ok' | 'not_allowed' | 'no_key' {
    return this.state;
  }
  open(input: VoiceCallOpenInput): Promise<VoiceCallSession> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    this.opened.push(input);
    this.emit = input.onEvent;
    for (const event of this.early) input.onEvent(event);
    return Promise.resolve(this.session);
  }
}

function chat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: CHAT,
    title: 'Call',
    model: '',
    provider: '',
    archived: false,
    pinned: false,
    piSessionId: '',
    summary: '',
    autoTitle: true,
    ...overrides,
  } as Chat;
}

function assistant(id: string, content: string): Message {
  return { id, chatId: CHAT, role: 'assistant', content, thinking: '', tools: [], attachments: [], createdAt: '' };
}

let gateway: FakeGateway;
let now: number;
let ticks: (() => void)[];
let stoppedTimers: number;
let chats: Map<string, Chat>;
let messages: Message[];
let started: { text: string; options: StartRunOptions }[];
let nextStart: StartRunResult;
let enqueued: { text: string; deliveryMode: string; executionMode: string }[];
let enqueueOk: boolean;
let live: { runId: string } | undefined;
let reports: VoiceCallReport[];
let language: string | undefined;
let service: VoiceCallService;

beforeEach(() => {
  gateway = new FakeGateway();
  now = 1_000_000;
  ticks = [];
  stoppedTimers = 0;
  chats = new Map([[CHAT, chat()]]);
  messages = [];
  started = [];
  nextStart = { ok: true, runId: 'run-1', userMessageId: 'message-u1' };
  enqueued = [];
  enqueueOk = true;
  live = undefined;
  reports = [];
  language = 'en';
  service = new VoiceCallService({
    gateway,
    chats: { get: (id) => chats.get(id), getMessages: () => messages },
    runs: {
      startRun: (_chatId, text, _attachments, options) => {
        started.push({ text, options });
        return nextStart;
      },
      liveRun: () => live,
    },
    queue: {
      enqueue: (_chatId, input) => {
        enqueued.push(input);
        return enqueueOk ? { ok: true, message: { id: 'queued-1' } } : { ok: false };
      },
    },
    clock: { now: () => now },
    timer: {
      every: (_ms, fn) => {
        ticks.push(fn);
        return () => {
          stoppedTimers += 1;
        };
      },
    },
    language: () => language,
    report: (report) => reports.push(report),
    limits: { maxMs: 60_000, idleMs: 20_000 },
  });
});

async function startCall(): Promise<string> {
  const result = await service.start({ chatId: CHAT, sdp: 'v=0 offer', origin: { client: { kind: 'pwa' }, localConnectionId: 'machine-1' } });
  if (!result.ok) throw new Error(`call did not start: ${result.reason}`);
  return result.call.id;
}

function say(id: string, text: string): void {
  gateway.emit({ kind: 'utterance', id, text });
}

function runEvent(event: RunEvent): void {
  service.observe(event);
}

describe('VoiceCallService.start', () => {
  it('opens the provider session and returns only the answer and the call', async () => {
    language = 'pt';
    const result = await service.start({ chatId: CHAT, sdp: 'v=0 offer' });
    expect(result).toMatchObject({ ok: true, sdp: 'v=0 answer', call: { chatId: CHAT } });
    expect(gateway.opened[0]).toMatchObject({ sdp: 'v=0 offer', language: 'pt' });
    expect(service.current()?.chatId).toBe(CHAT);
    if (result.ok) {
      expect(Date.parse(result.call.endsAt) - Date.parse(result.call.startedAt)).toBe(60_000);
    }
  });

  it('refuses a missing or archived chat without touching the provider', async () => {
    expect(await service.start({ chatId: 'chat-BBBBBBBBBBB', sdp: 'v=0' })).toEqual({ ok: false, reason: 'chat_not_found' });
    chats.set(CHAT, chat({ archived: true }));
    expect(await service.start({ chatId: CHAT, sdp: 'v=0' })).toEqual({ ok: false, reason: 'chat_archived' });
    expect(gateway.opened).toHaveLength(0);
  });

  it('keeps one call at a time: a new call replaces the one in progress', async () => {
    const first = await startCall();
    const second = await startCall();
    expect(second).not.toBe(first);
    expect(gateway.opened).toHaveLength(2);
    expect(gateway.session.closes).toBe(1);
    expect(reports.map((report) => report.reason)).toEqual(['replaced']);
    expect(service.current()?.id).toBe(second);
    // The replaced call can no longer hang up the new one.
    expect(await service.hangUp(first)).toBe(false);
  });

  it('refuses a second start while the first is still opening', async () => {
    const first = service.start({ chatId: CHAT, sdp: 'v=0' });
    expect(await service.start({ chatId: CHAT, sdp: 'v=0' })).toEqual({ ok: false, reason: 'call_active' });
    expect((await first).ok).toBe(true);
  });

  it('passes the provider failure on with its own words, and can start again', async () => {
    gateway.failure = new VoiceCallError('not_allowed', 'Allow voice calls first.');
    expect(await service.start({ chatId: CHAT, sdp: 'v=0' })).toEqual({ ok: false, reason: 'not_allowed', message: 'Allow voice calls first.' });
    gateway.failure = undefined;
    expect((await service.start({ chatId: CHAT, sdp: 'v=0' })).ok).toBe(true);
  });

  it('reports availability from the gateway', () => {
    expect(service.available()).toBe(true);
    gateway.state = 'no_key';
    expect(service.available()).toBe(false);
  });

  it('does not lose what was said while the call was opening', async () => {
    gateway.early = [{ kind: 'utterance', id: 'item-0', text: 'hello there' }];
    await startCall();
    expect(started.map((entry) => entry.text)).toEqual(['hello there']);
  });
});

describe('what the owner says', () => {
  it('becomes a normal message, with the conversation mode and the device origin', async () => {
    chats.set(CHAT, chat({ executionMode: 'plan' }));
    await startCall();
    say('item-1', '  What is  on my calendar?  ');
    expect(started).toEqual([
      { text: 'What is on my calendar?', options: { client: { kind: 'pwa' }, localConnectionId: 'machine-1', executionMode: 'plan' } },
    ]);
  });

  it('is admitted once even if the provider repeats the transcript', async () => {
    await startCall();
    say('item-1', 'Do it');
    say('item-1', 'Do it');
    expect(started).toHaveLength(1);
  });

  it('ignores silence transcribed as nothing', async () => {
    await startCall();
    say('item-1', '   ');
    expect(started).toHaveLength(0);
  });

  it('joins the queue as steering when a run is already working', async () => {
    await startCall();
    nextStart = { ok: false, reason: 'run_in_progress' };
    live = { runId: 'run-live' };
    say('item-1', 'Also check the tests');
    expect(enqueued).toMatchObject([{ text: 'Also check the tests', deliveryMode: 'steer', executionMode: 'normal' }]);

    // The steered run's answer is owed out loud.
    messages = [assistant('message-a', 'Tests pass.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-live', messageId: 'message-a' });
    expect(gateway.session.spoken).toEqual(['Tests pass.']);
  });

  it('speaks the answer of the run a queued message later starts', async () => {
    await startCall();
    nextStart = { ok: false, reason: 'deployment_pending' };
    say('item-1', 'Later please');
    runEvent({ kind: 'run-started', chatId: CHAT, runId: 'run-9', user: assistant('message-u', 'Later please'), queuedMessageId: 'queued-1' });
    messages = [assistant('message-b', 'Here now.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-9', messageId: 'message-b' });
    expect(gateway.session.spoken).toEqual(['Here now.']);
  });

  it('says so when the queue refuses or the LLM is stopped', async () => {
    await startCall();
    nextStart = { ok: false, reason: 'run_in_progress' };
    enqueueOk = false;
    say('item-1', 'One more');
    nextStart = { ok: false, reason: 'llm_stopped' };
    say('item-2', 'Hello');
    expect(gateway.session.spoken).toEqual(['I could not accept that. Please try again.', 'The assistant is stopped on the server.']);
  });

  it('is dropped when it is the call hearing its own answer', async () => {
    await startCall();
    say('item-1', 'Summarise the report');
    messages = [assistant('message-a', 'The report has three sections and twelve hundred words.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    say('item-2', 'the report has three sections and twelve hundred words');
    expect(started).toHaveLength(1);

    // After the echo window, the same words are the owner's again.
    now += 31_000;
    say('item-3', 'the report has three sections and twelve hundred words');
    expect(started).toHaveLength(2);
  });

  it('drops noise transcribed in another alphabet, but keeps numbers and real words', async () => {
    language = 'pt';
    await startCall();
    say('item-1', '是');
    say('item-2', 'Спасибо.');
    expect(started).toHaveLength(0);
    say('item-3', '42');
    say('item-4', 'Sim.');
    expect(started.map((entry) => entry.text)).toEqual(['42', 'Sim.']);
  });

  it('ends the call when the conversation is gone', async () => {
    await startCall();
    chats.delete(CHAT);
    say('item-1', 'Hello');
    await Promise.resolve();
    expect(service.current()).toBeUndefined();
    expect(reports[0]?.reason).toBe('chat_unavailable');
  });
});

describe('what Pop Agent answers', () => {
  it('is spoken for a run this call started, as words rather than Markdown', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Como foi?');
    messages = [assistant('message-a', '**Pronto.** Veja:\n\n```\ncode\n```')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    expect(gateway.session.spoken).toEqual(['Pronto. Veja: O restante está na tela.']);
  });

  it('is not spoken for a run typed on another device', async () => {
    await startCall();
    messages = [assistant('message-a', 'Typed answer.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-typed', messageId: 'message-a' });
    expect(gateway.session.spoken).toEqual([]);
  });

  it('is not spoken for another conversation', async () => {
    await startCall();
    say('item-1', 'Hi');
    messages = [assistant('message-a', 'Answer.')];
    runEvent({ kind: 'done', chatId: 'chat-ZZZZZZZZZZZ', runId: 'run-1', messageId: 'message-a' });
    expect(gateway.session.spoken).toEqual([]);
  });

  it('sends a confirmation to the screen instead of asking by voice', async () => {
    await startCall();
    say('item-1', 'Delete the old files');
    runEvent({ kind: 'confirm', chatId: CHAT, runId: 'run-1', action: 'bash', detail: 'rm -rf old' });
    expect(gateway.session.spoken).toEqual(['This needs your confirmation on the screen.']);
  });

  it('announces a failure but stays quiet about a stop the owner asked for', async () => {
    await startCall();
    say('item-1', 'First');
    runEvent({ kind: 'error', chatId: CHAT, runId: 'run-1', code: 'provider_error' });
    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Second');
    runEvent({ kind: 'error', chatId: CHAT, runId: 'run-2', code: 'aborted' });
    expect(gateway.session.spoken).toEqual(['The task failed. The details are in the chat.']);
  });

  it('keeps talking through breathing and listening sounds, and answers none of them', async () => {
    language = 'pt';
    await startCall();
    gateway.session.playing = true;
    gateway.emit({ kind: 'speech-started' });
    gateway.emit({ kind: 'partial', id: 'item-1', text: 'Hum' });
    say('item-1', 'Hum.');
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'ok' });
    expect(gateway.session.stops).toBe(0);
    expect(gateway.session.playing).toBe(true);
    // "Hum." was not a message; nothing was started for it.
    expect(started).toHaveLength(0);
  });

  it('stops talking as soon as the owner has said two words, without touching the run', async () => {
    await startCall();
    gateway.session.playing = true;
    gateway.emit({ kind: 'partial', id: 'item-1', text: 'Espera' });
    expect(gateway.session.playing).toBe(false);
    gateway.session.playing = true;
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Qual' });
    expect(gateway.session.playing).toBe(true);
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Qual é' });
    expect(gateway.session.playing).toBe(false);
    expect(started).toHaveLength(0);

    await service.hangUp(service.current()!.id);
    expect(reports[0]?.interruptions).toBe(2);
  });

  it('stops on a finished utterance too, when its words arrived all at once', async () => {
    await startCall();
    gateway.session.playing = true;
    say('item-1', 'Para!');
    expect(gateway.session.playing).toBe(false);
    expect(started.map((entry) => entry.text)).toEqual(['Para!']);
  });

  it('is not interrupted by its own voice or by noise in another alphabet', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Resuma');
    messages = [assistant('message-a', 'O relatório tem três seções e mil palavras.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    gateway.session.playing = true;
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'o relatório tem' });
    gateway.emit({ kind: 'partial', id: 'item-3', text: '是的 好' });
    expect(gateway.session.playing).toBe(true);
  });
});

describe('an answer cut by a sound', () => {
  const ANSWER = 'O tema foi o passé composé. Você praticou être e avoir. O ponto principal é a negação.';

  async function answering(): Promise<void> {
    language = 'pt';
    await startCall();
    say('item-1', 'Qual foi o tema?');
    messages = [assistant('message-a', ANSWER)];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    gateway.session.stops = 0;
  }

  it('is spoken again from its sentence when the sound was a breath transcribed as "hum"', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 4_000, fraction: 0.5 });
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Hum' });
    say('item-2', 'Hum.');
    expect(gateway.session.again).toEqual(['Você praticou être e avoir. O ponto principal é a negação.']);
    expect(gateway.session.stops).toBe(0);
    // The breath was not a message.
    expect(started).toHaveLength(1);
  });

  it('is spoken again after two seconds without a single word', async () => {
    await answering();
    gateway.emit({ kind: 'speech-started' });
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 500, fraction: 0.05 });
    now += 1_000;
    ticks[0]?.();
    expect(gateway.session.again).toEqual([]);
    now += 1_000;
    ticks[0]?.();
    expect(gateway.session.again).toEqual([ANSWER]);
    // Decided once: later ticks do not say it a third time.
    now += 5_000;
    ticks[0]?.();
    expect(gateway.session.again).toHaveLength(1);
  });

  it('stays cut when the owner really interrupted', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 4_000, fraction: 0.5 });
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Espera' });
    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Espera, deixa eu falar.');
    now += 20_000;
    ticks[0]?.();
    expect(gateway.session.again).toEqual([]);
    expect(gateway.session.stops).toBeGreaterThan(0);
    expect(started.map((entry) => entry.text)).toEqual(['Qual foi o tema?', 'Espera, deixa eu falar.']);

    await service.hangUp(service.current()!.id);
    expect(reports[0]).toMatchObject({ interruptions: 1, resumes: 0 });
  });

  it('waits for the sentence when words were heard, then resumes if it was only an "ok"', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 4_000, fraction: 0.5 });
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Ok' });
    now += 3_000;
    ticks[0]?.();
    expect(gateway.session.again).toEqual([]);
    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Ok.');
    expect(gateway.session.again).toHaveLength(1);
    // "Ok." is still something the owner said.
    expect(started.map((entry) => entry.text)).toEqual(['Qual foi o tema?', 'Ok.']);
  });

  it('stops waiting for a verdict that never comes', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 4_000, fraction: 0.5 });
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'Bom' });
    now += 9_000;
    ticks[0]?.();
    expect(gateway.session.again).toEqual([]);
    now += 1_000;
    ticks[0]?.();
    expect(gateway.session.again).toHaveLength(1);
  });

  it('is not interrupted for good by its own echo', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 4_000, fraction: 0.5 });
    gateway.emit({ kind: 'partial', id: 'item-2', text: 'o tema foi o passé' });
    say('item-2', 'o tema foi o passé composé');
    expect(gateway.session.again).toHaveLength(1);
    expect(started).toHaveLength(1);
  });

  it('just moves on when nothing was left to say, and gives up after three repeats', async () => {
    await answering();
    gateway.emit({ kind: 'cut', text: ANSWER, playedMs: 9_000, fraction: 0.99 });
    say('item-2', 'Hum.');
    expect(gateway.session.again).toEqual([]);
    expect(gateway.session.continued).toBe(1);

    for (let round = 0; round < 4; round += 1) {
      const text = gateway.session.again.at(-1) ?? ANSWER;
      gateway.emit({ kind: 'cut', text, playedMs: 100, fraction: 0.01 });
      say(`item-r${String(round)}`, 'Hum.');
    }
    expect(gateway.session.again).toHaveLength(3);
    expect(gateway.session.continued).toBe(2);

    await service.hangUp(service.current()!.id);
    expect(reports[0]?.resumes).toBe(3);
  });
});

describe('the working cue', () => {
  it('says one moment, once, when an answer takes more than a few seconds', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Procure nos meus arquivos');
    now += 3_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual([]);
    now += 1_000;
    ticks[0]?.();
    now += 5_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Um momento.']);
  });

  it('stays quiet when the answer is quick, and starts over for the next request', async () => {
    await startCall();
    say('item-1', 'Hi');
    now += 2_000;
    ticks[0]?.();
    messages = [assistant('message-a', 'Hello.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    now += 10_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Hello.']);

    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Now the slow one');
    now += 4_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Hello.', 'One moment.']);
  });

  it('does not add a cue after sending a confirmation to the screen', async () => {
    await startCall();
    say('item-1', 'Delete the old files');
    runEvent({ kind: 'confirm', chatId: CHAT, runId: 'run-1', action: 'bash', detail: 'rm' });
    now += 60_000 - 1;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['This needs your confirmation on the screen.']);
  });
});

describe('estimateVoiceCallUsd', () => {
  const usage = { audioSeconds: 60, tokensIn: 1_000_000, tokensOut: 1_000_000, audioTokensIn: 0, audioTokensOut: 500_000 };

  it('prices audio and text tokens apart and adds the transcribed minutes', () => {
    // 1M text in (0.60) + 0.5M text out (1.20) + 0.5M audio out (10.00) + 1 minute (0.017)
    expect(estimateVoiceCallUsd(usage, { voice: 'gpt-realtime-2.1-mini', transcription: 'gpt-live-transcribe' })).toBeCloseTo(11.817, 6);
  });

  it('does not guess for a model without a known price', () => {
    expect(estimateVoiceCallUsd(usage, { voice: 'gpt-future', transcription: 'gpt-live-transcribe' })).toBeUndefined();
    expect(estimateVoiceCallUsd(usage, { voice: 'gpt-realtime-2.1-mini', transcription: 'other' })).toBeUndefined();
  });
});

describe('ending a call', () => {
  it('hangs up only the call it was asked about, and reports measurements', async () => {
    const id = await startCall();
    say('item-1', 'Hello');
    gateway.emit({ kind: 'utterance', id: 'item-2', text: 'Again', audioSeconds: 3 });
    gateway.emit({ kind: 'spoken', completed: true, usage: { tokensIn: 10, tokensOut: 20, audioTokensIn: 0, audioTokensOut: 12 } });
    now += 9_000;
    expect(await service.hangUp('call-other')).toBe(false);
    expect(await service.hangUp(id)).toBe(true);
    expect(gateway.session.closes).toBe(1);
    expect(stoppedTimers).toBe(1);
    expect(service.current()).toBeUndefined();
    expect(reports).toEqual([
      { chatId: CHAT, reason: 'hangup', durationMs: 9_000, utterances: 2, spoken: 1, interruptions: 0, resumes: 0, audioSeconds: 3, tokensIn: 10, tokensOut: 20, audioTokensIn: 0, audioTokensOut: 12 },
    ]);
  });

  it('leaves an accepted run alone: nothing is cancelled by hanging up', async () => {
    const id = await startCall();
    say('item-1', 'Analyse the documents');
    await service.hangUp(id);
    // The answer arrives after the call: it lands in the chat and is not spoken.
    messages = [assistant('message-a', 'Done.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    expect(gateway.session.spoken).toEqual([]);
  });

  it('ends when the provider session closes', async () => {
    await startCall();
    gateway.emit({ kind: 'closed' });
    await Promise.resolve();
    expect(service.current()).toBeUndefined();
    expect(reports[0]?.reason).toBe('provider_closed');
  });

  it('ends an idle call, but waits while a task is still working', async () => {
    await startCall();
    say('item-1', 'Long task');
    now += 25_000;
    ticks[0]?.();
    expect(service.current()).toBeDefined();

    messages = [assistant('message-a', 'Finished.')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    now += 19_000;
    ticks[0]?.();
    expect(service.current()).toBeDefined();
    now += 2_000;
    ticks[0]?.();
    await Promise.resolve();
    expect(service.current()).toBeUndefined();
    expect(reports[0]?.reason).toBe('idle');
  });

  it('ends at the maximum duration even with work pending', async () => {
    await startCall();
    say('item-1', 'Endless');
    now += 60_000;
    ticks[0]?.();
    await Promise.resolve();
    expect(reports[0]?.reason).toBe('max_duration');
  });

  it('ends when the chat is archived or deleted, and on shutdown', async () => {
    await startCall();
    runEvent({ kind: 'chat-archived-changed', chatId: CHAT, archived: true });
    await Promise.resolve();
    expect(reports[0]?.reason).toBe('chat_unavailable');

    await startCall();
    await service.shutdown();
    expect(reports[1]?.reason).toBe('shutdown');
    expect(gateway.session.closes).toBe(2);
  });
});
