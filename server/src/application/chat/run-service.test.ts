import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../../infrastructure/db/migrate.js';
import { SqliteChatRepo } from '../../infrastructure/db/sqlite-chat-repo.js';
import { SqliteLlmRunsRepo } from '../../infrastructure/db/sqlite-llm-runs-repo.js';
import { SqliteRunJournalRepo } from '../../infrastructure/db/sqlite-run-journal-repo.js';
import type { AgentBridge, AgentRunRequest, AgentRunResult } from '../ports/agent-bridge.js';
import type { Clock } from '../ports/clock.js';
import type { EventSink, RunEvent } from '../ports/event-sink.js';
import { ChatService } from './chat-service.js';
import { RunService } from './run-service.js';

/**
 * The real repository over an in-memory database: the orchestration is worth
 * testing against actual persistence, since half of what it does is decide
 * what gets stored.
 */

const NOW = 1_700_000_000_000;

class FixedClock implements Clock {
  private value = NOW;
  now(): number {
    return (this.value += 1000);
  }
}

class RecordingSink implements EventSink {
  readonly events: RunEvent[] = [];
  emit(event: RunEvent): void {
    this.events.push(event);
  }
  kinds(): string[] {
    return this.events.map((event) => event.kind);
  }
  of<K extends RunEvent['kind']>(kind: K): Extract<RunEvent, { kind: K }>[] {
    return this.events.filter((event) => event.kind === kind) as Extract<RunEvent, { kind: K }>[];
  }
}

/** A bridge the test drives by hand. */
class ScriptedBridge implements AgentBridge {
  complete(): Promise<{ text: string }> {
    return Promise.resolve({ text: 'scripted' });
  }
  script: (request: AgentRunRequest) => Promise<void> = async (request) => {
    request.onEvent({ kind: 'delta', text: 'hello' });
    await Promise.resolve();
  };
  usage: AgentRunResult['usage'];
  additionalUsage: AgentRunResult['additionalUsage'];
  readonly seen: AgentRunRequest[] = [];
  readonly discarded: string[] = [];

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    this.seen.push(request);
    await this.script(request);
    return {
      ...(this.usage === undefined ? {} : { usage: this.usage }),
      ...(this.additionalUsage === undefined ? {} : { additionalUsage: this.additionalUsage }),
    };
  }

  listModels(): Promise<{ id: string }[]> {
    return Promise.resolve([{ id: 'fake/model-1' }]);
  }

  discardSession(chatId: string): void {
    this.discarded.push(chatId);
  }
}

let db: Database.Database;
let repo: SqliteChatRepo;
let chats: ChatService;
let runs: RunService;
let sink: RecordingSink;
let bridge: ScriptedBridge;
let clock: FixedClock;

function newChat(): string {
  return chats.create().id;
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  repo = new SqliteChatRepo(db);
  clock = new FixedClock();
  chats = new ChatService({ chats: repo, clock });
  sink = new RecordingSink();
  bridge = new ScriptedBridge();
  runs = new RunService({ chats: repo, journal: new SqliteRunJournalRepo(db), bridge, sink, clock, llmRuns: new SqliteLlmRunsRepo(db) });
});

describe('starting a run', () => {
  it('stores the user message and answers immediately with ids', () => {
    const chatId = newChat();

    const result = runs.startRun(chatId, 'hello there');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.runId).toMatch(/^run-/);
    const stored = repo.getMessages(chatId, { limit: 10 });
    expect(stored[0]?.role).toBe('user');
    expect(stored[0]?.content).toBe('hello there');
    expect(stored[0]?.id).toBe(result.userMessageId);
    expect(sink.of('run-started')).toEqual([
      {
        kind: 'run-started',
        chatId,
        runId: result.runId,
        user: stored[0],
      },
    ]);
  });

  it('refuses an archived chat before persisting or invoking the agent', async () => {
    const chatId = newChat();
    repo.setArchived(chatId, true);

    expect(runs.startRun(chatId, 'do not accept this')).toEqual({
      ok: false,
      reason: 'chat_archived',
    });
    await Promise.resolve();

    expect(repo.getMessages(chatId, { limit: 10 })).toEqual([]);
    expect(
      (db.prepare('SELECT COUNT(*) AS count FROM chat_run_journal').get() as { count: number }).count,
    ).toBe(0);
    expect(bridge.seen).toEqual([]);
    expect(runs.liveRun(chatId)).toBeUndefined();
    expect(sink.of('run-started')).toEqual([]);
  });

  it('refuses a chat that does not exist', () => {
    expect(runs.startRun('chat-000000000000', 'hi')).toEqual({
      ok: false,
      reason: 'chat_not_found',
    });
  });

  it('allows only one run per chat', () => {
    const chatId = newChat();
    bridge.script = () => new Promise(() => undefined); // never resolves

    runs.startRun(chatId, 'first');

    expect(runs.startRun(chatId, 'second')).toEqual({ ok: false, reason: 'run_in_progress' });
  });

  it('does not steer across a normal/plan tool-policy boundary', () => {
    const chatId = newChat();
    bridge.script = () => new Promise(() => undefined);

    runs.startRun(chatId, 'first', [], { executionMode: 'normal' });

    expect(runs.canSteer(chatId, undefined, 'normal')).toBe(true);
    expect(runs.canSteer(chatId, undefined, 'plan')).toBe(false);
  });

  it('lets a different chat run at the same time', () => {
    bridge.script = () => new Promise(() => undefined);
    const first = newChat();
    const second = newChat();

    runs.startRun(first, 'one');

    expect(runs.startRun(second, 'two').ok).toBe(true);
  });
});

describe('/loop owner messages', () => {
  it.each(['normal', 'plan'] as const)('frames initial and steering turns in %s mode but persists original text', async (executionMode) => {
    const chatId = newChat();
    const initial = '/loop fix tests in /repo';
    const steering = '/loop also validate types';
    let steeringPrompt = '';
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    bridge.script = async (request) => {
      request.onControlReady?.({
        steer: async (input) => {
          steeringPrompt = input.prompt;
          request.onEvent({ kind: 'steering-delivered', steeringId: input.id });
          return true;
        },
        cancelSteering: () => true,
        clearSteering: () => undefined,
      });
      await held;
    };
    runs.startRun(chatId, initial, [], { executionMode });
    expect(runs.offerSteering(chatId, { id: 'queued-loop', text: steering, attachments: [], executionMode })).toBe(true);
    release();
    await runs.whenIdle();
    for (const prompt of [bridge.seen[0]?.prompt, steeringPrompt]) {
      expect(prompt).toContain('[Pop Loop command:');
      expect(prompt).toContain(executionMode === 'plan' ? 'do not invoke run_loop' : 'Use run_loop');
    }
    expect(repo.getMessages(chatId, { limit: 10 }).filter((message) => message.role === 'user').map((message) => message.content)).toEqual([initial, steering]);
    expect(bridge.seen[0]?.executionMode).toBe(executionMode);
  });

  it('does not interpret commands in client metadata or attachments', async () => {
    runs.startRun(newChat(), 'inspect the attachment', [{ name: '/loop fix tests', type: 'text/plain', dataUri: 'data:text/plain;base64,L2xvb3A=' }], {
      client: { kind: 'web', platform: '/loop fix tests' },
    });
    await runs.whenIdle();
    expect(bridge.seen[0]?.prompt).not.toContain('[Pop Loop command:');
  });
});

describe('finishing a run', () => {
  it('stores the assembled answer and reports its id', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'thinking', text: 'let me think' });
      request.onEvent({ kind: 'delta', text: 'the ' });
      request.onEvent({ kind: 'delta', text: 'answer' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'done', detail: 'echo hi' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    const done = sink.of('done')[0];
    expect(done).toBeDefined();

    const messages = repo.getMessages(chatId, { limit: 10 });
    const answer = messages[messages.length - 1];
    expect(answer?.id).toBe(done?.messageId);
    expect(answer?.role).toBe('assistant');
    expect(answer?.content).toBe('the answer');
    expect(answer?.thinking).toBe('let me think');
    expect(answer?.tools).toEqual([{ name: 'bash', status: 'done', detail: 'echo hi' }]);
  });

  it('stores one record per tool call, not one per event', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'tool', name: 'bash', status: 'start', detail: 'echo hi\n' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'output', detail: 'line 1\n' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'output', detail: 'line 2\n' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'done', detail: 'exit 0' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    const messages = repo.getMessages(chatId, { limit: 10 });
    const answer = messages[messages.length - 1];
    // One call happened, so one card should render -- before and after reload.
    expect(answer?.tools).toEqual([
      { name: 'bash', status: 'done', detail: 'echo hi\nline 1\nline 2\nexit 0' },
    ]);
  });

  it('keeps two separate calls separate', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'tool', name: 'bash', status: 'start', detail: 'one' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'done', detail: '' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'start', detail: 'two' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'done', detail: '' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 1]?.tools).toHaveLength(2);
  });

  it('broadcasts every fragment as it arrives', async () => {
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'a' });
      request.onEvent({ kind: 'delta', text: 'b' });
      return Promise.resolve();
    };

    runs.startRun(newChat(), 'question');
    await runs.whenIdle();

    expect(sink.kinds()).toEqual(['run-started', 'run-status', 'delta', 'delta', 'done']);
  });

  it('keeps the half-written answer when the run fails', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'I was saying' });
      request.onEvent({ kind: 'error', code: 'provider_error' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(sink.of('error')[0]?.code).toBe('provider_error');
    expect(sink.of('done')).toHaveLength(0);
    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 2]?.content).toBe('I was saying');
    // ...and the failure itself is marked, persisted, forever.
    const mark = messages[messages.length - 1];
    expect(mark?.role).toBe('system');
    expect(mark?.content).toContain('provider_error');
  });

  it('persists a system mark when a run fails before saying anything', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'error', code: 'provider_error' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    // History is forever: the user SAW an error, so the error is in the
    // history (user question + system mark), surviving any reload.
    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages).toHaveLength(2);
    const mark = messages[messages.length - 1];
    expect(mark?.role).toBe('system');
    expect(mark?.content).toBe('That answer could not be finished. (provider_error)');
  });

  it('marks a stopped answer as stopped, not a generic failure', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'error', code: 'aborted' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 1]?.role).toBe('system');
    expect(messages[messages.length - 1]?.content).toBe('You stopped this answer.');
  });

  it('treats a thrown adapter as a failed run rather than a crash', async () => {
    bridge.script = () => Promise.reject(new Error('boom'));

    runs.startRun(newChat(), 'question');
    await runs.whenIdle();

    expect(sink.of('error')[0]?.code).toBe('operation_error');
  });

  it('frees the chat once it is over', async () => {
    const chatId = newChat();

    runs.startRun(chatId, 'first');
    await runs.whenIdle();

    expect(runs.startRun(chatId, 'second').ok).toBe(true);
  });
});

describe('stopping a run', () => {
  it('aborts the engine and keeps what had arrived', async () => {
    const chatId = newChat();
    bridge.script = (request) =>
      new Promise((resolve) => {
        request.onEvent({ kind: 'delta', text: 'partial' });
        request.signal.addEventListener('abort', () => {
          request.onEvent({ kind: 'error', code: 'aborted' });
          resolve();
        });
      });

    runs.startRun(chatId, 'slow question');
    expect(runs.stopRun(chatId)).toBe(true);
    await runs.whenIdle();

    expect(sink.of('error')[0]?.code).toBe('aborted');
    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 2]?.content).toBe('partial');
    expect(messages[messages.length - 1]?.content).toBe('You stopped this answer.');
  });

  it('reports nothing to stop when the chat is idle', () => {
    expect(runs.stopRun(newChat())).toBe(false);
  });

  it('quiesces for deployment without aborting the answer already running', async () => {
    let release = (): void => undefined;
    bridge.script = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const first = newChat();
    const second = newChat();
    expect(runs.startRun(first, 'finish this')).toMatchObject({ ok: true });

    runs.quiesce();

    expect(runs.startRun(second, 'too late')).toEqual({
      ok: false,
      reason: 'deployment_pending',
    });
    expect(sink.of('error')).toHaveLength(0);
    release();
    await runs.whenIdle();
    expect(sink.of('done')).toHaveLength(1);
  });
});

describe('the queue', () => {
  beforeEach(() => {
    const clock = new FixedClock();
    runs = new RunService({ chats: repo, journal: new SqliteRunJournalRepo(db), bridge, sink, clock, maxConcurrentRuns: 2 });
  });

  it('holds runs past the ceiling and reports them as queued', () => {
    bridge.script = () => new Promise(() => undefined);
    const ids = [newChat(), newChat(), newChat()];

    for (const [index, chatId] of ids.entries()) {
      expect(runs.startRun(chatId, `question ${String(index)}`).ok).toBe(true);
    }

    const statuses = sink.of('run-status');
    expect(statuses.filter((event) => event.status === 'running')).toHaveLength(2);
    expect(statuses.filter((event) => event.status === 'queued')).toHaveLength(1);
    expect(bridge.seen).toHaveLength(2);
  });

  it('starts a queued run as soon as a slot frees up', async () => {
    const release: (() => void)[] = [];
    bridge.script = () => new Promise<void>((resolve) => release.push(resolve));
    const ids = [newChat(), newChat(), newChat()];
    for (const chatId of ids) runs.startRun(chatId, 'question');

    expect(bridge.seen).toHaveLength(2);
    release[0]?.();
    // A macrotask flush: the released run's post-processing spans a few
    // awaits (attempt, accounting) before the queue drains.
    await new Promise((resolve) => setImmediate(resolve));

    expect(bridge.seen).toHaveLength(3);
    const third = sink.of('run-status').filter((event) => event.status === 'running');
    expect(third).toHaveLength(3);
  });

  it('keeps the model pair snapshotted when a run waits for a global slot', async () => {
    const release: (() => void)[] = [];
    bridge.script = () => new Promise<void>((resolve) => release.push(resolve));
    const ids = [newChat(), newChat(), newChat()];
    const queuedChat = ids[2] as string;
    chats.setModel(queuedChat, 'old/model', 'old-provider');
    for (const chatId of ids) runs.startRun(chatId, 'question');

    chats.setModel(queuedChat, 'new/model', 'new-provider');
    release[0]?.();
    await new Promise((resolve) => setImmediate(resolve));

    expect(bridge.seen[2]).toMatchObject({ provider: 'old-provider', model: 'old/model' });
    release[1]?.();
    release[2]?.();
    await runs.whenIdle();
  });

  it('drops a queued run from the queue instead of aborting the engine', () => {
    bridge.script = () => new Promise(() => undefined);
    const ids = [newChat(), newChat(), newChat()];
    for (const chatId of ids) runs.startRun(chatId, 'question');

    const queuedChat = ids[2] as string;
    expect(runs.stopRun(queuedChat)).toBe(true);

    expect(bridge.seen).toHaveLength(2); // it never reached the engine
    expect(sink.of('error')[0]).toMatchObject({ chatId: queuedChat, code: 'aborted' });
    expect(runs.startRun(queuedChat, 'again').ok).toBe(true);
  });
});

describe('steering a live run', () => {
  it('persists the assistant boundary, inserts the user, and continues the same run', async () => {
    const chatId = newChat();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    bridge.script = async (request) => {
      request.onEvent({ kind: 'delta', text: 'before' });
      request.onControlReady?.({
        steer: async (input) => {
          request.onEvent({ kind: 'steering-delivered', steeringId: input.id });
          request.onEvent({ kind: 'delta', text: 'after' });
          return true;
        },
        cancelSteering: () => true,
        clearSteering: () => undefined,
      });
      await held;
    };

    const started = runs.startRun(chatId, 'first');
    expect(started.ok).toBe(true);
    expect(runs.canSteer(chatId, undefined)).toBe(true);
    expect(
      runs.offerSteering(chatId, {
        id: 'queued-A1b2C3d4E5f',
        clientMessageId: '559f6d60-b8b3-4aa4-a595-c7954423bf91',
        text: 'change course',
        attachments: [],
      }),
    ).toBe(true);

    release();
    await runs.whenIdle();

    expect(
      repo.getMessages(chatId, { limit: 10 }).map((message) => [message.role, message.content]),
    ).toEqual([
      ['user', 'first'],
      ['assistant', 'before'],
      ['user', 'change course'],
      ['assistant', 'after'],
    ]);
    expect(sink.of('steering-delivered')[0]).toMatchObject({
      runId: started.ok ? started.runId : '',
      seq: 1,
      assistant: { content: 'before' },
      user: { content: 'change course', clientMessageId: '559f6d60-b8b3-4aa4-a595-c7954423bf91' },
    });
    expect(repo.getMessages(chatId, { limit: 10 })[2]?.clientMessageId).toBe('559f6d60-b8b3-4aa4-a595-c7954423bf91');
  });

  it('offers multiple steering inputs before the next model call and accepts each by id', async () => {
    const chatId = newChat();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const offered: string[] = [];
    let requestInFlight: AgentRunRequest | undefined;
    bridge.script = async (request) => {
      requestInFlight = request;
      request.onControlReady?.({
        steer: (input) => {
          offered.push(input.id);
          return Promise.resolve(true);
        },
        cancelSteering: () => true,
        clearSteering: () => undefined,
      });
      await held;
    };

    runs.startRun(chatId, 'first');
    expect(
      runs.offerSteering(chatId, {
        id: 'queued-A1b2C3d4E5f',
        text: 'one',
        attachments: [],
      }),
    ).toBe(true);
    expect(
      runs.offerSteering(chatId, {
        id: 'queued-F6g7H8i9J0k',
        text: 'two',
        attachments: [],
      }),
    ).toBe(true);
    expect(offered).toEqual(['queued-A1b2C3d4E5f', 'queued-F6g7H8i9J0k']);

    requestInFlight?.onEvent({
      kind: 'steering-delivered',
      steeringId: 'queued-A1b2C3d4E5f',
    });
    requestInFlight?.onEvent({
      kind: 'steering-delivered',
      steeringId: 'queued-F6g7H8i9J0k',
    });
    release();
    await runs.whenIdle();

    expect(
      repo.getMessages(chatId, { limit: 10 })
        .filter((message) => message.role === 'user')
        .map((message) => [message.role, message.content]),
    ).toEqual([
      ['user', 'first'],
      ['user', 'one'],
      ['user', 'two'],
    ]);
    expect(sink.of('steering-delivered').map((event) => event.user.content)).toEqual(['one', 'two']);
  });

  it('does not lend one terminal hands to an intervention from another client', async () => {
    bridge.script = () => new Promise(() => undefined);
    const chatId = newChat();
    runs.startRun(chatId, 'first', [], { localConnectionId: 'mac' });

    expect(runs.canSteer(chatId, undefined)).toBe(false);
    expect(runs.canSteer(chatId, 'other-mac')).toBe(false);
    expect(runs.canSteer(chatId, 'mac')).toBe(true);
  });
});

describe('automatic titles', () => {
  it('keeps the Chat N starter through the first two user messages', async () => {
    const chatId = newChat();
    const starter = repo.get(chatId)?.title;

    runs.startRun(chatId, 'help me plan the grocery shopping');
    await runs.whenIdle();
    runs.startRun(chatId, 'I need it for Saturday');
    await runs.whenIdle();

    expect(repo.get(chatId)?.title).toBe(starter);
    expect(sink.of('title')).toHaveLength(0);
  });
});

describe('accounting', () => {
  const USAGE = {
    provider: 'openrouter',
    model: 'moonshotai/kimi-k3',
    inputTokens: 400,
    outputTokens: 60,
    cost: 0.0021,
  };

  it('books what the bridge says the run cost', async () => {
    const chatId = newChat();
    bridge.usage = USAGE;

    const started = runs.startRun(chatId, 'how much is this costing?');
    await runs.whenIdle();

    const rows = db.prepare('SELECT * FROM llm_runs').all() as {
      id: string;
      chat_id: string;
      provider: string;
      model: string;
      tokens_in: number;
      tokens_out: number;
      cost: number;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(started.ok ? started.runId : '');
    expect(rows[0]?.chat_id).toBe(chatId);
    expect(rows[0]?.provider).toBe('openrouter');
    expect(rows[0]?.model).toBe('moonshotai/kimi-k3');
    expect(rows[0]?.tokens_in).toBe(400);
    expect(rows[0]?.tokens_out).toBe(60);
    expect(rows[0]?.cost).toBeCloseTo(0.0021, 10);
  });

  it('books delegated worker usage as a separate attributed row', async () => {
    const chatId = newChat();
    bridge.usage = USAGE;
    bridge.additionalUsage = [{
      provider: 'openai-codex',
      model: 'gpt-worker',
      inputTokens: 120,
      outputTokens: 45,
      cost: 0.004,
      purpose: 'subagent:worker',
    }];

    const started = runs.startRun(chatId, 'delegate this implementation');
    await runs.whenIdle();

    const rows = db.prepare(
      'SELECT id, kind, purpose, tokens_in, tokens_out, cost FROM llm_runs ORDER BY id',
    ).all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    const delegated = rows.find((row) => String(row.id).includes('-subagent-1'));
    expect(delegated).toMatchObject({
      id: `${started.ok ? started.runId : ''}-subagent-1`,
      kind: 'chat',
      purpose: 'subagent:worker',
      tokens_in: 120,
      tokens_out: 45,
      cost: 0,
    });
  });

  it('books one attributed ledger row for each parallel worker without an aggregate row', async () => {
    const chatId = newChat();
    bridge.usage = USAGE;
    bridge.additionalUsage = Array.from({ length: 5 }, (_unused, index) => ({
      provider: 'openai-codex',
      model: 'gpt-worker',
      inputTokens: 100 + index,
      outputTokens: 20 + index,
      cost: 0,
      purpose: 'subagent:worker',
    }));

    const started = runs.startRun(chatId, 'delegate five implementation slices');
    await runs.whenIdle();

    const rows = db.prepare(
      'SELECT id, purpose, tokens_in, tokens_out FROM llm_runs WHERE purpose = ? ORDER BY id',
    ).all('subagent:worker') as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.id)).toEqual(
      Array.from(
        { length: 5 },
        (_unused, index) => `${started.ok ? started.runId : ''}-subagent-${String(index + 1)}`,
      ),
    );
    expect(rows.map((row) => row.tokens_in)).toEqual([100, 101, 102, 103, 104]);
  });

  it('books a failed run that still reached the model', async () => {
    // pi bills every model call, including the ones inside a run that ended
    // badly -- the record has to say so.
    const chatId = newChat();
    bridge.usage = USAGE;
    bridge.script = async (request) => {
      request.onEvent({ kind: 'error', code: 'provider_error' });
      await Promise.resolve();
    };

    runs.startRun(chatId, 'doomed');
    await runs.whenIdle();

    expect(db.prepare('SELECT count(*) AS total FROM llm_runs').get()).toEqual({ total: 1 });
  });

  it('books nothing when the engine was never reached', async () => {
    const chatId = newChat();
    bridge.usage = undefined;

    runs.startRun(chatId, 'no provider configured');
    await runs.whenIdle();

    expect(db.prepare('SELECT count(*) AS total FROM llm_runs').get()).toEqual({ total: 0 });
  });
});

describe('the live snapshot', () => {
  it('hands a mounting client everything that already streamed', () => {
    // aw's partial-reply buffer: a reload mid-run must not open on a blank
    // bubble when half the answer has already gone out over the stream.
    const chatId = newChat();
    let finish: (() => void) | undefined;
    bridge.script = (request) => {
      request.onEvent({ kind: 'thinking', text: 'hmm ' });
      request.onEvent({ kind: 'delta', text: 'so far' });
      request.onEvent({ kind: 'tool', name: 'bash', status: 'start', detail: 'ls\n' });
      return new Promise((resolve) => {
        finish = resolve;
      });
    };

    runs.startRun(chatId, 'question');

    const snapshot = runs.liveRun(chatId);
    expect(snapshot?.status).toBe('running');
    expect(snapshot?.seq).toBe(3);
    expect(snapshot?.thinking).toBe('hmm ');
    expect(snapshot?.content).toBe('so far');
    expect(snapshot?.tools).toEqual([{ name: 'bash', status: 'start', detail: 'ls\n' }]);

    finish?.();
  });

  it('is gone once the run is over', async () => {
    const chatId = newChat();

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(runs.liveRun(chatId)).toBeUndefined();
  });

  it('numbers the emitted fragments so the snapshot and the stream agree', async () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'a' });
      request.onEvent({ kind: 'delta', text: 'b' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(sink.of('delta').map((event) => event.seq)).toEqual([1, 2]);
  });
});

describe('confirmation of a risky action', () => {
  it('emits a confirm card and unblocks when the user allows', async () => {
    const chatId = newChat();
    let decision: boolean | undefined;
    bridge.script = async (request) => {
      // The bridge asks mid-run; the run waits on the answer.
      decision = await request.confirm?.({ action: 'run a destructive command', detail: 'rm -rf x' });
      request.onEvent({ kind: 'delta', text: 'done' });
    };

    const started = runs.startRun(chatId, 'do the thing');
    // Let the run reach the confirm await.
    await Promise.resolve();
    await Promise.resolve();

    const card = sink.of('confirm')[0];
    expect(card).toBeDefined();
    expect(card?.action).toBe('run a destructive command');

    const runId = started.ok ? started.runId : '';
    expect(runs.resolveConfirm(chatId, runId, true)).toBe(true);
    await runs.whenIdle();

    expect(decision).toBe(true);
  });

  it('denies on its own after the timeout', async () => {
    runs = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge,
      sink,
      clock: new FixedClock(),
      confirmTimeoutMs: 10,
    });
    const chatId = newChat();
    let decision: boolean | undefined;
    bridge.script = async (request) => {
      decision = await request.confirm?.({ action: 'run a destructive command', detail: 'rm -rf x' });
    };

    runs.startRun(chatId, 'do it');
    await runs.whenIdle();

    expect(decision).toBe(false);
  });

  it('answers false when there is nothing pending', () => {
    const chatId = newChat();
    expect(runs.resolveConfirm(chatId, 'run-nope', true)).toBe(false);
  });
});

describe('a process shutdown mid-run', () => {
  it('parks the partial answer on disk, marked as interrupted', () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'half an answer' });
      return new Promise(() => undefined); // the process dies before this resolves
    };
    runs.startRun(chatId, 'a question');

    runs.flushInterrupted();

    const stored = repo.getMessages(chatId, { limit: 10 });
    const assistant = stored.find((message) => message.role === 'assistant');
    expect(assistant?.content).toContain('half an answer');
    expect(assistant?.content).toContain('interrupted by a server restart');
  });

  it('stores an interruption boundary before the first provider fragment', () => {
    const chatId = newChat();
    bridge.script = () => new Promise(() => undefined);
    runs.startRun(chatId, 'a question');

    runs.flushInterrupted();

    const assistant = repo
      .getMessages(chatId, { limit: 10 })
      .find((message) => message.role === 'assistant');
    expect(assistant?.content).toContain('interrupted by a server restart');
  });

  it('never stores the same words twice if the run still finishes', () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'half an answer' });
      return new Promise(() => undefined);
    };
    runs.startRun(chatId, 'a question');

    runs.flushInterrupted();
    runs.flushInterrupted(); // a second signal must be a no-op

    const stored = repo.getMessages(chatId, { limit: 10 });
    expect(stored.filter((message) => message.role === 'assistant')).toHaveLength(1);
  });
});

describe('recovering the durable run journal after abrupt process loss', () => {
  it('records an interruption even when the provider had not streamed a fragment', () => {
    const chatId = newChat();
    bridge.script = () => new Promise(() => undefined);
    runs.startRun(chatId, 'a question');

    // A new service over the same SQLite state represents a fresh process. The
    // old instance never receives SIGTERM and therefore never flushes memory.
    const restarted = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge: new ScriptedBridge(),
      sink: new RecordingSink(),
      clock,
    });
    restarted.recover();

    const stored = repo.getMessages(chatId, { limit: 10 });
    expect(stored.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(stored.at(-1)?.content).toContain('interrupted by a server restart');
    expect(new SqliteRunJournalRepo(db).list()).toEqual([]);
  });

  it('restores the last projection written before an abrupt crash', () => {
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'thinking', text: 'checking' });
      request.onEvent({ kind: 'delta', text: 'half an answer' });
      request.onEvent({ kind: 'tool', name: 'read', status: 'output', detail: 'partial file' });
      return new Promise(() => undefined);
    };
    runs.startRun(chatId, 'a question');

    const restarted = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge: new ScriptedBridge(),
      sink: new RecordingSink(),
      clock,
    });
    restarted.recover();

    const assistant = repo
      .getMessages(chatId, { limit: 10 })
      .find((message) => message.role === 'assistant');
    expect(assistant).toMatchObject({
      thinking: 'checking',
      tools: [{ name: 'read', status: 'output', detail: 'partial file' }],
    });
    expect(assistant?.content).toContain('half an answer');
    expect(assistant?.content).toContain('interrupted by a server restart');
  });

  it('settles legacy queued work without invoking the agent when its chat is archived', () => {
    const chatId = newChat();
    const waiting = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge,
      sink,
      clock,
      maxConcurrentRuns: 0,
    });
    waiting.startRun(chatId, 'must stay stopped');
    repo.setArchived(chatId, true);
    const recoveryBridge = new ScriptedBridge();

    const restarted = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge: recoveryBridge,
      sink: new RecordingSink(),
      clock,
    });
    restarted.recover();

    expect(recoveryBridge.seen).toEqual([]);
    expect(repo.getMessages(chatId, { limit: 10 }).map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(new SqliteRunJournalRepo(db).list()).toEqual([]);
  });

  it('resumes a globally queued run without duplicating its user turn', async () => {
    const chatId = newChat();
    const waiting = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge,
      sink,
      clock,
      maxConcurrentRuns: 0,
    });
    waiting.startRun(chatId, 'wait safely');
    expect(new SqliteRunJournalRepo(db).list()[0]?.state).toBe('queued');

    const restarted = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge: new ScriptedBridge(),
      sink: new RecordingSink(),
      clock,
    });
    restarted.recover();
    await restarted.whenIdle();

    const stored = repo.getMessages(chatId, { limit: 10 });
    expect(stored.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(stored.filter((message) => message.role === 'assistant')).toHaveLength(1);
    expect(new SqliteRunJournalRepo(db).list()).toEqual([]);
  });
});

describe('failing over between providers (docs/specs/Spec-Pop-General.md §15, fase 2)', () => {
  let penalized: string[];
  let cleared: string[];
  let authFailures: string[];
  let fallbacks: { chatId: string; from: string; to: string; code: string }[];

  /** The service under a fixed two-provider chain, everything recorded. */
  function withChain(chain: { providerId: string; modelId: string }[]): void {
    penalized = [];
    cleared = [];
    authFailures = [];
    fallbacks = [];
    runs = new RunService({
      chats: repo,
      journal: new SqliteRunJournalRepo(db),
      bridge,
      sink,
      clock,
      llmRuns: new SqliteLlmRunsRepo(db),
      resolveChain: () => chain,
      cooldown: {
        penalize: (providerId) => penalized.push(providerId),
        clear: (providerId) => cleared.push(providerId),
      },
      onAuthFailure: (providerId) => authFailures.push(providerId),
      onFallback: (info) => fallbacks.push(info),
      // Short enough that the suite does not wait a real minute.
    });
  }

  const TWO = [
    { providerId: 'p1', modelId: 'p1/model' },
    { providerId: 'p2', modelId: 'p2/model' },
  ];

  it.each([
    { code: 'provider_error', status: 429 },
    { code: 'provider_rate_limit' },
  ])('retries GitHub Copilot with its own model after a Codex usage-limit refusal (%j)', async failure => {
    withChain([
      { providerId: 'openai-codex', modelId: 'gpt-5.6-sol' },
      { providerId: 'github-copilot', modelId: 'gpt-5.6-luna' },
    ]);
    const chatId = newChat();
    bridge.script = (request) => {
      if (request.provider === 'openai-codex') {
        request.onEvent({ kind: 'error', ...failure });
      } else {
        request.onEvent({ kind: 'delta', text: 'Answered by Copilot' });
      }
      return Promise.resolve();
    };
    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen.map(({ provider, model }) => ({ provider, model }))).toEqual([
      { provider: 'openai-codex', model: 'gpt-5.6-sol' },
      { provider: 'github-copilot', model: 'gpt-5.6-luna' },
    ]);
    expect(penalized).toEqual(['openai-codex']);
    expect(authFailures).toEqual([]);
    expect(sink.of('error')).toHaveLength(0);
    expect(sink.of('done')).toHaveLength(1);
    expect(repo.getMessages(chatId, { limit: 10 }).find(message => message.notice)?.notice).toMatchObject({
      kind: 'model-fallback',
      failed: { providerId: 'openai-codex', ...failure },
      fallback: { providerId: 'github-copilot', modelId: 'gpt-5.6-luna' },
    });
  });

  it('forgives a provider on the cooldown ladder after a successful answer', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'answered' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(cleared).toEqual(['p1']);
  });

  it('surfaces an auth-class refusal to the provider layer', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      if (request.provider === 'p1') {
        request.onEvent({ kind: 'error', code: 'provider_error', status: 401 });
      } else {
        request.onEvent({ kind: 'delta', text: 'saved' });
      }
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(authFailures).toEqual(['p1']);
  });

  it('retries the next provider when the first refuses with a 402', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      if (request.provider === 'p1') {
        request.onEvent({ kind: 'error', code: 'provider_error', status: 402 });
      } else {
        request.onEvent({ kind: 'delta', text: 'saved by the second' });
      }
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    // The answer arrived, from the second provider.
    expect(sink.of('done')).toHaveLength(1);
    expect(sink.of('error')).toHaveLength(0);
    expect(bridge.seen.map((request) => request.provider)).toEqual(['p1', 'p2']);
    expect(bridge.seen.map((request) => request.model)).toEqual(['p1/model', 'p2/model']);

    // Loud: the retry is history, placed before the answer it explains.
    const messages = repo.getMessages(chatId, { limit: 10 });
    const mark = messages.find((message) => message.role === 'system');
    expect(mark?.content).toBe('Answer retried via p2 after p1 failed (provider_error).');
    expect(mark?.notice).toEqual({
      kind: 'model-fallback',
      failed: { providerId: 'p1', modelId: 'p1/model', code: 'provider_error', status: 402 },
      fallback: { providerId: 'p2', modelId: 'p2/model' },
    });
    expect(sink.of('system-message')[0]?.message).toEqual(mark);
    expect(messages[messages.length - 1]?.content).toBe('saved by the second');

    // Penalized and journaled.
    expect(penalized).toEqual(['p1']);
    expect(fallbacks).toEqual([
      { chatId, from: 'p1', to: 'p2', code: 'provider_error' },
    ]);
  });

  it('books every billed attempt in llm_runs, under distinct ids', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.usage = { provider: 'fake', model: 'm', inputTokens: 1, outputTokens: 2, cost: 0.1 };
    bridge.script = (request) => {
      if (request.provider === 'p1') {
        request.onEvent({ kind: 'error', code: 'provider_error', status: 429 });
      } else {
        request.onEvent({ kind: 'delta', text: 'ok' });
      }
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    const rows = db.prepare('SELECT id FROM llm_runs ORDER BY id').all() as { id: string }[];
    expect(rows).toHaveLength(2);
    expect(rows[1]?.id).toBe(`${rows[0]?.id ?? ''}-f1`);
  });

  it('does not fail over after thinking was streamed', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'thinking', text: 'weighing options' });
      request.onEvent({ kind: 'error', code: 'provider_error', status: 402 });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen).toHaveLength(1);
    expect(fallbacks).toEqual([]);
  });

  it('does not fail over after a tool call was recorded', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'tool', name: 'bash', status: 'start', detail: 'echo hi\n' });
      request.onEvent({ kind: 'error', code: 'provider_error', status: 402 });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen).toHaveLength(1);
    expect(fallbacks).toEqual([]);
  });

  it('does not retry under the reader: a streamed word pins the run', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'delta', text: 'half an ans' });
      request.onEvent({ kind: 'error', code: 'provider_error', status: 402 });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    // One attempt, failed in place -- but the provider is still penalized.
    expect(bridge.seen).toHaveLength(1);
    expect(sink.of('error')[0]?.code).toBe('provider_error');
    expect(penalized).toEqual(['p1']);
    expect(fallbacks).toEqual([]);
    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 1]?.content).toContain('could not be finished');
  });

  it('never fails over on a 400: wrong is wrong everywhere', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'error', code: 'provider_error', status: 400 });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen).toHaveLength(1);
    expect(penalized).toEqual([]);
    expect(sink.of('error')[0]?.code).toBe('provider_error');
  });

  it('never fails over past the user s own Stop', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'error', code: 'aborted' });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen).toHaveLength(1);
    expect(penalized).toEqual([]);
    const messages = repo.getMessages(chatId, { limit: 10 });
    expect(messages[messages.length - 1]?.content).toBe('You stopped this answer.');
  });

  it('walks the whole chain and fails with the last verdict when everyone refuses', async () => {
    withChain(TWO);
    const chatId = newChat();
    bridge.script = (request) => {
      request.onEvent({ kind: 'error', code: 'provider_error', status: 503 });
      return Promise.resolve();
    };

    runs.startRun(chatId, 'question');
    await runs.whenIdle();

    expect(bridge.seen).toHaveLength(2);
    expect(penalized).toEqual(['p1', 'p2']);
    expect(sink.of('error')[0]?.code).toBe('provider_error');
    // One retry mark (p1 -> p2), then the final failure mark.
    const marks = repo
      .getMessages(chatId, { limit: 10 })
      .filter((message) => message.role === 'system');
    expect(marks.map((message) => message.content)).toEqual([
      'Answer retried via p2 after p1 failed (provider_error).',
      'That answer could not be finished. (provider_error)',
    ]);
    expect(marks[1]?.notice).toEqual({
      kind: 'run-failure',
      failed: { providerId: 'p2', modelId: 'p2/model', code: 'provider_error', status: 503 },
    });
    expect(sink.of('error')[0]?.message).toEqual(marks[1]);
  });
});

it('archives the accepted payload before a provider failure and gives the model its durable path', async () => {
  const saved: string[] = [];
  runs = new RunService({ chats: repo, journal: new SqliteRunJournalRepo(db), bridge, sink, clock,
    attachmentArchive: { save: message => {
      saved.push(message.content);
      return [{ path: 'Attachments/photo.png', name: 'photo.png', chatId: message.chatId, messageId: message.id, type: 'image/png', subject: message.content, description: '', createdAt: message.createdAt }];
    } },
  });
  bridge.script = async request => {
    expect(saved).toEqual(['My photo']);
    expect(request.prompt).toContain('Files/Attachments/photo.png');
    throw new Error('provider unavailable');
  };
  const result = runs.startRun(newChat(), 'My photo', [{ name: 'photo.png', type: 'image/png', dataUri: 'data:image/png;base64,YQ==' }]);
  expect(result.ok).toBe(true);
  if (result.ok) await runs.whenRunEnds(result.runId);
  expect(saved).toEqual(['My photo']);
});
