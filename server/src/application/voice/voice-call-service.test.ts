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
  stops = 0;
  closes = 0;
  speak(text: string): void {
    this.spoken.push(text);
  }
  /** Every answer to "is more coming?", in order. */
  holds: boolean[] = [];
  hold(more: boolean): void {
    this.holds.push(more);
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
let limits: { maxMs: number; idleMs: number; endOfTurnMs?: number };
let microphone: [string, boolean][];
let pauseMs: number | undefined;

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
  microphone = [];
  pauseMs = undefined;
  language = 'en';
  limits = { maxMs: 60_000, idleMs: 20_000, endOfTurnMs: 0 };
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
    microphone: (callId, open) => microphone.push([callId, open]),
    ...({ endOfTurnMs: () => pauseMs } as { endOfTurnMs: () => number }),
    limits,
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

  it('does not answer a listening sound', async () => {
    language = 'pt';
    await startCall();
    gateway.emit({ kind: 'speech-started' });
    say('item-1', 'Hum.');
    say('item-2', 'ahn');
    expect(started).toHaveLength(0);
    say('item-3', 'Uhum.');
    expect(started.map((entry) => entry.text)).toEqual(['Uhum.']);
  });

  it('drops the last words of its own answer still in the room when the microphone reopens', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Apague os arquivos antigos');
    runEvent({ kind: 'confirm', chatId: CHAT, runId: 'run-1', action: 'bash', detail: 'rm -rf old' });
    expect(gateway.session.spoken).toEqual(['Isso precisa da sua confirmação na tela.']);
    gateway.emit({ kind: 'listening' });
    now += 800;
    say('item-2', 'Na tela.');
    expect(started).toHaveLength(1);
    expect(enqueued).toHaveLength(0);

    // The same words later are the owner speaking.
    now += 3_000;
    say('item-3', 'Na tela.');
    expect(started.length + enqueued.length).toBe(2);
  });

  it('keeps a short real answer given right after the microphone reopens', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Vamos estudar');
    messages = [assistant('message-a', 'Quer começar pelos verbos?')];
    runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a' });
    gateway.emit({ kind: 'listening' });
    now += 500;
    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Sim.');
    expect(started.map((entry) => entry.text)).toEqual(['Vamos estudar', 'Sim.']);
  });
});

describe('an answer spoken while it is written', () => {
  function delta(text: string, runId = 'run-1'): void {
    runEvent({ kind: 'delta', chatId: CHAT, runId, seq: 0, text });
  }
  function finish(content: string, runId = 'run-1'): void {
    messages = [assistant('message-a', content)];
    runEvent({ kind: 'done', chatId: CHAT, runId, messageId: 'message-a' });
  }

  it('says what the model announces before a tool runs, without waiting for the answer', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Procure nos meus arquivos');
    delta('Vou verificar ');
    delta('seus arquivos');
    expect(gateway.session.spoken).toEqual([]);
    runEvent({ kind: 'tool', chatId: CHAT, runId: 'run-1', seq: 1, name: 'files_search', status: 'start', detail: '' });
    expect(gateway.session.spoken).toEqual(['Vou verificar seus arquivos.']);

    delta('Encontrei **três** arquivos. O mais recente é de ontem.');
    finish('Vou verificar seus arquivosEncontrei **três** arquivos. O mais recente é de ontem.');
    // The first sentence waited for company; the end of the answer sends both.
    expect(gateway.session.spoken).toEqual(['Vou verificar seus arquivos.', 'Encontrei três arquivos. O mais recente é de ontem.']);
  });

  it('sends a long answer in pieces as the sentences complete', async () => {
    await startCall();
    say('item-1', 'Explain');
    const sentence = 'This sentence is here to take up a fair amount of room in the answer. ';
    delta(sentence);
    expect(gateway.session.spoken).toEqual([]);
    delta(sentence);
    delta(sentence);
    // Three sentences passed the size worth sending: they go without waiting for the end.
    expect(gateway.session.spoken).toEqual([(sentence + sentence + sentence).trim()]);
  });

  it('does not keep a finished sentence waiting more than a second for the next', async () => {
    await startCall();
    say('item-1', 'Hi');
    delta('Short one. And then');
    now += 900;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual([]);
    now += 100;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Short one.']);
  });

  it('skips code and tables and points to the screen once, at the end', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Mostre');
    delta('Como mostrei nesta tabela:\n| a | b |\n|---|---|\n| 1 | 2 |\n\nO total é três.');
    finish('irrelevant');
    expect(gateway.session.spoken).toEqual(['Como mostrei nesta tabela: O total é três. O restante está na tela.']);
  });

  it('stops at the limit, whole sentences only, and points to the screen', async () => {
    await startCall();
    say('item-1', 'Everything');
    const sentence = 'This sentence is here to take up a fair amount of room in the answer. ';
    for (let count = 0; count < 40; count += 1) delta(sentence);
    finish('irrelevant');
    const said = gateway.session.spoken.join(' ');
    expect(said.length).toBeLessThanOrEqual(1_500 + 'The rest is on the screen.'.length + 10);
    expect(said.endsWith('in the answer. The rest is on the screen.')).toBe(true);
    expect(gateway.session.spoken.filter((text) => text.includes('The rest is on the screen.'))).toHaveLength(1);
  });

  it('falls back to the finished message when nothing was streamed', async () => {
    await startCall();
    say('item-1', 'Hi');
    finish('Hello there.');
    expect(gateway.session.spoken).toEqual(['Hello there.']);
  });

  it('ignores the text of a run this call does not own', async () => {
    await startCall();
    delta('Typed elsewhere. ', 'run-typed');
    now += 2_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual([]);
  });

  it('says nothing more of an answer after Stop, even though its text keeps arriving', async () => {
    await startCall();
    say('item-1', 'Tell me a lot');
    delta('First part of a long answer. ');
    now += 1_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['First part of a long answer.']);
    service.silence(CHAT);
    delta('More that nobody wants to hear. And more. ');
    now += 2_000;
    ticks[0]?.();
    runEvent({ kind: 'error', chatId: CHAT, runId: 'run-1', code: 'aborted' });
    expect(gateway.session.spoken).toEqual(['First part of a long answer.']);
  });

  it('never follows a spoken sentence with "one moment"', async () => {
    language = 'pt';
    await startCall();
    say('item-1', 'Procure');
    now += 3_000;
    delta('Vou procurar agora. ');
    now += 1_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Vou procurar agora.']);
    now += 30_000;
    ticks[0]?.();
    expect(gateway.session.spoken).toEqual(['Vou procurar agora.']);
  });
});

describe('Stop', () => {
  it('silences what the call is saying in that conversation, and counts it', async () => {
    const id = await startCall();
    gateway.session.playing = true;
    expect(service.silence('chat-ZZZZZZZZZZZ')).toBe(false);
    expect(gateway.session.playing).toBe(true);
    expect(service.silence(CHAT)).toBe(true);
    expect(gateway.session.playing).toBe(false);
    // Nothing was playing the second time.
    expect(service.silence(CHAT)).toBe(false);

    await service.hangUp(id);
    expect(reports[0]?.interruptions).toBe(1);
  });

  it('does nothing without a call', () => {
    expect(service.silence(CHAT)).toBe(false);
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
      { chatId: CHAT, reason: 'hangup', durationMs: 9_000, utterances: 2, spoken: 1, interruptions: 0, audioSeconds: 3, tokensIn: 10, tokensOut: 20, audioTokensIn: 0, audioTokensOut: 12 },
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

describe('VoiceCallService.start with resume', () => {
  it('carries the same call on over a new connection', async () => {
    const id = await startCall();
    const before = service.current();
    const oldSession = gateway.session;
    const oldEmit = gateway.emit;
    gateway.session = new FakeSession();
    now += 5_000;
    const resumed = await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: id });
    expect(resumed).toMatchObject({ ok: true, call: { id, endsAt: before?.endsAt } });
    expect(gateway.opened).toHaveLength(2);
    expect(oldSession.closes).toBe(1);
    expect(gateway.session.closes).toBe(0);
    expect(reports).toHaveLength(0);

    // The replaced connection closing, or still talking, changes nothing.
    oldEmit({ kind: 'closed' });
    oldEmit({ kind: 'utterance', id: 'old', text: 'a ghost' });
    expect(service.current()?.id).toBe(id);
    expect(started).toHaveLength(0);

    say('u1', 'still there?');
    expect(started).toHaveLength(1);
  });

  it('keeps the call when the new connection cannot be opened', async () => {
    const id = await startCall();
    gateway.failure = new VoiceCallError('unreachable', 'down');
    expect(await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: id })).toMatchObject({ ok: false, reason: 'unreachable' });
    gateway.failure = undefined;
    expect(service.current()?.id).toBe(id);
    say('u1', 'hello');
    expect(started).toHaveLength(1);
  });

  it('starts again when only the provider gave up on the call', async () => {
    const id = await startCall();
    gateway.emit({ kind: 'closed' });
    await Promise.resolve();
    expect(service.current()).toBeUndefined();
    const again = await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: id });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.call.id).not.toBe(id);
  });

  it('does not bring back a call that was ended on purpose', async () => {
    const id = await startCall();
    await service.hangUp(id);
    expect(await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: id })).toEqual({ ok: false, reason: 'call_ended' });

    const idle = await startCall();
    now += 20_000;
    ticks.at(-1)!();
    await Promise.resolve();
    expect(reports.at(-1)?.reason).toBe('idle');
    expect(await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: idle })).toEqual({ ok: false, reason: 'call_ended' });
    expect(service.current()).toBeUndefined();
  });

  it('does not take the place of a call that replaced it', async () => {
    const first = await startCall();
    const second = await startCall();
    expect(await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: first })).toEqual({ ok: false, reason: 'call_ended' });
    expect(service.current()?.id).toBe(second);
  });
});

describe('waiting for a task', () => {
  it('says nothing of its own while the task works, however long it takes', async () => {
    await startCall();
    say('item-1', 'Search my files');
    now += 15_000;
    ticks.at(-1)!();
    expect(gateway.session.spoken).toEqual([]);
    expect(service.current()).toBeDefined();
  });
});

describe('the end of a turn', () => {
  function tick(): void {
    ticks.at(-1)!();
  }

  it('waits for two seconds of silence by default before sending what was heard', async () => {
    delete limits.endOfTurnMs;
    await startCall();
    gateway.emit({ kind: 'speech-started' });
    now += 2_000;
    gateway.emit({ kind: 'speech-stopped' });
    now += 500;
    say('u1', 'I was thinking that');
    now += 1_000;
    tick();
    expect(started).toHaveLength(0);
    now += 500;
    tick();
    expect(started.map((entry) => entry.text)).toEqual(['I was thinking that']);
  });

  it('joins what is said after a pause to think into one message', async () => {
    limits.endOfTurnMs = 3_000;
    await startCall();
    gateway.emit({ kind: 'speech-started' });
    gateway.emit({ kind: 'speech-stopped' });
    say('u1', 'I was thinking that');
    now += 2_500;
    gateway.emit({ kind: 'speech-started' });
    now += 4_000;
    tick();
    // Still talking: nothing is sent, however long the sentence is.
    expect(started).toHaveLength(0);
    gateway.emit({ kind: 'speech-stopped' });
    now += 400;
    say('u2', 'we could leave on Friday.');
    now += 2_500;
    tick();
    expect(started).toHaveLength(0);
    now += 200;
    tick();
    expect(started.map((entry) => entry.text)).toEqual(['I was thinking that we could leave on Friday.']);
    expect(reports).toHaveLength(0);
  });

  it('is not held back for ever by a sound that never ends', async () => {
    limits.endOfTurnMs = 3_000;
    await startCall();
    say('u1', 'Hello there.');
    gateway.emit({ kind: 'speech-started' });
    now += 19_000;
    tick();
    expect(started).toHaveLength(0);
    now += 1_000;
    tick();
    expect(started).toHaveLength(1);
  });

  it('does not count a call with something still to send as idle', async () => {
    limits.endOfTurnMs = 30_000;
    await startCall();
    say('u1', 'Hello there.');
    now += 25_000;
    tick();
    expect(service.current()).toBeDefined();
  });
});

describe('the time limit across a reconnection', () => {
  it('keeps counting from the first call when the provider dropped it', async () => {
    const id = await startCall();
    const first = service.current();
    gateway.emit({ kind: 'closed' });
    await Promise.resolve();
    now += 40_000;
    const again = await service.start({ chatId: CHAT, sdp: 'v=0 again', resume: id, playoutDelayMs: 1_000 });
    expect(again).toMatchObject({ ok: true, call: { endsAt: first?.endsAt } });
    expect(gateway.opened.at(-1)).toMatchObject({ playoutDelayMs: 1_000 });
    now += 20_000;
    ticks.at(-1)!();
    await Promise.resolve();
    expect(reports.at(-1)?.reason).toBe('max_duration');
  });
});

describe('the microphone during an answer', () => {
  const write = (text: string): void => {
    runEvent({ kind: 'delta', chatId: CHAT, runId: 'run-1', seq: 1, text });
    now += 1_000;
    ticks[0]?.();
  };
  const done = (): void => runEvent({ kind: 'done', chatId: CHAT, runId: 'run-1', messageId: 'message-a1' });

  it('is held from the moment an answer is owed until that answer is done', async () => {
    await startCall();
    expect(gateway.session.holds).toEqual([]);
    say('item-1', 'Check my files');
    expect(gateway.session.holds.at(-1)).toBe(true);
    write('Let me check. ');
    // A tool works in silence: still the call's turn.
    now += 40_000;
    ticks[0]?.();
    expect(gateway.session.holds.at(-1)).toBe(true);
    done();
    expect(gateway.session.holds.at(-1)).toBe(false);
  });

  it('is let go when the run fails', async () => {
    await startCall();
    say('item-1', 'Check my files');
    runEvent({ kind: 'error', chatId: CHAT, runId: 'run-1', code: 'failed' });
    expect(gateway.session.holds.at(-1)).toBe(false);
  });

  it('is reported to the device once per change', async () => {
    const id = await startCall();
    gateway.emit({ kind: 'listening' });
    gateway.emit({ kind: 'not-listening' });
    gateway.emit({ kind: 'not-listening' });
    gateway.emit({ kind: 'listening' });
    expect(microphone).toEqual([[id, false], [id, true]]);
  });

  it('opens on Unmute: the answer goes quiet but is not cancelled', async () => {
    const id = await startCall();
    say('item-1', 'Tell me a lot');
    write('First part of a long answer. ');
    expect(service.listen('call-0000000000000000')).toBe(false);
    expect(gateway.session.stops).toBe(0);
    expect(service.listen(id)).toBe(true);
    expect(gateway.session.stops).toBe(1);
    expect(gateway.session.holds.at(-1)).toBe(false);
    write('More that is only for the screen. And more. ');
    done();
    expect(gateway.session.spoken).toEqual(['First part of a long answer.']);
    expect(started).toHaveLength(1);
  });

  it('opens on Unmute even before the answer said its first word', async () => {
    const id = await startCall();
    say('item-1', 'Tell me a lot');
    service.listen(id);
    expect(gateway.session.holds.at(-1)).toBe(false);
    write('Nobody hears this. ');
    done();
    expect(gateway.session.spoken).toEqual([]);
  });

  it('speaks again once the owner says something to the answer they silenced', async () => {
    const id = await startCall();
    say('item-1', 'Tell me a lot');
    write('First part. ');
    service.listen(id);
    nextStart = { ok: false, reason: 'run_in_progress' };
    live = { runId: 'run-1' };
    say('item-2', 'Only the summary, please');
    expect(enqueued).toHaveLength(1);
    write('Still the old answer. ');
    runEvent({ kind: 'steering-delivered', chatId: CHAT, runId: 'run-1', seq: 2, user: { ...assistant('message-u2', 'Only the summary, please'), role: 'user' } });
    expect(gateway.session.holds.at(-1)).toBe(true);
    write('Here is the summary. ');
    done();
    expect(gateway.session.spoken).toEqual(['First part.', 'Here is the summary.']);
    expect(gateway.session.holds.at(-1)).toBe(false);
  });

  it('starts open on a connection made again', async () => {
    const id = await startCall();
    gateway.emit({ kind: 'not-listening' });
    const again = await service.start({ chatId: CHAT, sdp: 'v=0 offer', resume: id });
    expect(again.ok).toBe(true);
    expect(microphone).toEqual([[id, false], [id, true]]);
  });
});

describe('the pause the owner chose', () => {
  it('is read at every turn, so a change applies to the call in progress', async () => {
    delete limits.endOfTurnMs;
    pauseMs = 4_000;
    await startCall();
    say('item-1', 'First');
    now += 3_000;
    ticks[0]?.();
    expect(started).toHaveLength(0);
    now += 1_000;
    ticks[0]?.();
    expect(started.map((entry) => entry.text)).toEqual(['First']);

    pauseMs = 1_000;
    nextStart = { ok: true, runId: 'run-2', userMessageId: 'message-u2' };
    say('item-2', 'Second');
    now += 1_000;
    ticks[0]?.();
    expect(started.map((entry) => entry.text)).toEqual(['First', 'Second']);
  });
});
