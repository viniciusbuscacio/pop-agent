import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Chat } from '../../domain/chat/chat.js';
import {
  VoiceCallError,
  type VoiceCallGateway,
  type VoiceCallOpenInput,
  type VoiceCallSession,
} from '../../application/ports/voice-call-gateway.js';
import { VoiceCallService } from '../../application/voice/voice-call-service.js';
import { createTestApp, setupTestSession } from '../../testing/app-fixture.js';
import { createVoiceCallRoutes } from './voice-call-routes.js';

const CHAT = 'chat-AAAAAAAAAAA';
const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n';

class FakeGateway implements VoiceCallGateway {
  state: 'ok' | 'not_allowed' | 'no_key' = 'ok';
  failure: VoiceCallError | undefined;
  opened: VoiceCallOpenInput[] = [];
  closes = 0;
  availability(): 'ok' | 'not_allowed' | 'no_key' {
    return this.state;
  }
  open(input: VoiceCallOpenInput): Promise<VoiceCallSession> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    this.opened.push(input);
    return Promise.resolve({
      sdpAnswer: 'v=0 answer',
      speak: () => undefined,
      hold: () => undefined,
      stopSpeaking: () => false,
      close: () => {
        this.closes += 1;
        return Promise.resolve();
      },
    });
  }
}

let gateway: FakeGateway;
let chats: Map<string, Chat>;
let started: { text: string; options: unknown }[];
let now: number;
let app: Hono;
let noted: [string, unknown][];

beforeEach(() => {
  gateway = new FakeGateway();
  chats = new Map([[CHAT, { id: CHAT, archived: false } as Chat]]);
  started = [];
  now = 1_000;
  const voiceCalls = new VoiceCallService({
    gateway,
    chats: { get: (id) => chats.get(id), getMessages: () => [] },
    runs: {
      startRun: (_chatId, text, _attachments, options) => {
        started.push({ text, options });
        return { ok: true, runId: 'run-1', userMessageId: 'message-1' };
      },
      liveRun: () => undefined,
    },
    queue: { enqueue: () => ({ ok: false }) },
    clock: { now: () => now },
    timer: { every: () => () => undefined },
    language: () => undefined,
  });
  app = new Hono();
  noted = [];
  app.route('/v1', createVoiceCallRoutes({ voiceCalls, localConnections: {} as never, clock: { now: () => now }, appearance: { note: (chatId, appearance) => noted.push([chatId, appearance]) } }));
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    app.request('/v1/voice/calls', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  );
}

describe('/v1/voice/calls', () => {
  it('is mounted behind the session guard in the real app', async () => {
    const fixture = createTestApp();
    expect((await fixture.app.request('/v1/voice/models')).status).toBe(401);
    const token = await setupTestSession(fixture.app, 'correct horse battery');
    // The fixture wires no voice provider, so the call routes do not exist there.
    const res = await fixture.app.request('/v1/voice/calls', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(404);
  });

  it('reports availability and no call when idle', async () => {
    expect(await (await app.request('/v1/voice/calls')).json()).toEqual({ available: true, call: null });
    gateway.state = 'not_allowed';
    expect(await (await app.request('/v1/voice/calls')).json()).toEqual({ available: false, call: null });
  });

  it('starts a call and returns only the answer and Pop Agent identifiers', async () => {
    const res = await post({ chatId: CHAT, sdp: OFFER }, { 'x-pop-agent-client': 'pwa' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { call: { id: string; chatId: string; startedAt: string; endsAt: string }; sdp: string };
    expect(Object.keys(body).sort()).toEqual(['call', 'sdp']);
    expect(Object.keys(body.call).sort()).toEqual(['chatId', 'endsAt', 'id', 'startedAt']);
    expect(body.sdp).toBe('v=0 answer');
    expect(body.call.id).toMatch(/^call-[0-9a-f]{16}$/);
    expect(gateway.opened[0]?.sdp).toBe(OFFER);

    const state = (await (await app.request('/v1/voice/calls')).json()) as { call: { id: string } | null };
    expect(state.call?.id).toBe(body.call.id);
  });

  it('notes how the calling device looks, and nothing when it does not say or says nonsense', async () => {
    await post({ chatId: CHAT, sdp: OFFER }, { 'x-pop-agent-client': 'pwa', 'x-pop-agent-appearance': 'graphite;dark;system;tab-phone-0001' });
    await post({ chatId: CHAT, sdp: OFFER }, { 'x-pop-agent-client': 'pwa', 'x-pop-agent-appearance': 'neon;dark;system;tab-phone-0001' });
    await post({ chatId: CHAT, sdp: OFFER });
    expect(noted).toEqual([
      [CHAT, { theme: 'graphite', mode: 'dark', choice: 'system', target: 'tab-phone-0001' }],
      [CHAT, undefined],
      [CHAT, undefined],
    ]);
  });

  it('refuses a malformed body', async () => {
    expect((await post({ chatId: CHAT })).status).toBe(400);
    expect((await post({ chatId: 'nope', sdp: OFFER })).status).toBe(400);
    expect((await post({ chatId: CHAT, sdp: 'hello there, not sdp' })).status).toBe(400);
    expect((await post({ chatId: CHAT, sdp: OFFER, model: 'gpt-other' })).status).toBe(400);
    expect((await post({ chatId: CHAT, sdp: `v=0${'x'.repeat(20_001)}` })).status).toBe(400);
    expect(gateway.opened).toHaveLength(0);
  });

  it('maps each refusal to a code the screen can act on', async () => {
    const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

    const missing = await post({ chatId: 'chat-BBBBBBBBBBB', sdp: OFFER });
    expect([missing.status, await code(missing)]).toEqual([404, 'chat_not_found']);

    chats.set('chat-CCCCCCCCCCC', { id: 'chat-CCCCCCCCCCC', archived: true } as Chat);
    const archived = await post({ chatId: 'chat-CCCCCCCCCCC', sdp: OFFER });
    expect([archived.status, await code(archived)]).toEqual([409, 'chat_archived']);

    gateway.failure = new VoiceCallError('not_allowed', 'Allow it first.');
    const forbidden = await post({ chatId: CHAT, sdp: OFFER });
    expect([forbidden.status, await code(forbidden)]).toEqual([403, 'voice_calls_not_allowed']);

    gateway.failure = new VoiceCallError('no_key', 'Add a key.');
    const keyless = await post({ chatId: CHAT, sdp: OFFER });
    expect([keyless.status, await code(keyless)]).toEqual([409, 'voice_calls_no_key']);

    gateway.failure = new VoiceCallError('unreachable', 'OpenAI could not be reached.');
    const down = await post({ chatId: CHAT, sdp: OFFER });
    expect([down.status, await code(down)]).toEqual([502, 'operation_error']);

    gateway.failure = undefined;
    expect((await post({ chatId: CHAT, sdp: OFFER })).status).toBe(201);
    // A second start replaces the call in progress instead of being refused.
    expect((await post({ chatId: CHAT, sdp: OFFER })).status).toBe(201);
    expect(gateway.closes).toBe(1);
  });

  it('refuses a start that races another start still opening', async () => {
    const first = post({ chatId: CHAT, sdp: OFFER });
    const second = await post({ chatId: CHAT, sdp: OFFER });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe('voice_call_active');
    expect((await first).status).toBe(201);
  });

  it('resumes the call a device lost, and refuses one that was ended', async () => {
    const started = (await (await post({ chatId: CHAT, sdp: OFFER })).json()) as { call: { id: string } };
    const resumed = await post({ chatId: CHAT, sdp: OFFER, resume: started.call.id });
    expect(resumed.status).toBe(201);
    expect(((await resumed.json()) as { call: { id: string } }).call.id).toBe(started.call.id);
    expect((await post({ chatId: CHAT, sdp: OFFER, resume: 'nonsense' })).status).toBe(400);

    await app.request(`/v1/voice/calls/${started.call.id}`, { method: 'DELETE' });
    const refused = await post({ chatId: CHAT, sdp: OFFER, resume: started.call.id });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('voice_call_ended');
  });

  it('ends the call it is asked to end, and only that one', async () => {
    const started = (await (await post({ chatId: CHAT, sdp: OFFER })).json()) as { call: { id: string } };
    expect(await (await app.request('/v1/voice/calls/call-0000000000000000', { method: 'DELETE' })).json()).toEqual({ ended: false });
    expect(gateway.closes).toBe(0);
    expect(await (await app.request(`/v1/voice/calls/${started.call.id}`, { method: 'DELETE' })).json()).toEqual({ ended: true });
    expect(gateway.closes).toBe(1);
    expect(await (await app.request('/v1/voice/calls')).json()).toEqual({ available: true, call: null });
  });

  it('opens the microphone of the call it is asked to, and only that one', async () => {
    const started = (await (await post({ chatId: CHAT, sdp: OFFER })).json()) as { call: { id: string } };
    expect(await (await app.request('/v1/voice/calls/call-0000000000000000/listen', { method: 'POST' })).json()).toEqual({ listening: false });
    expect(await (await app.request(`/v1/voice/calls/${started.call.id}/listen`, { method: 'POST' })).json()).toEqual({ listening: true });
    // Nothing was ended or cancelled.
    expect(gateway.closes).toBe(0);
  });

  it('rate limits call starts, and the window reopens', async () => {
    gateway.failure = new VoiceCallError('unreachable', 'down');
    for (let attempt = 0; attempt < 12; attempt += 1) {
      expect((await post({ chatId: CHAT, sdp: OFFER })).status).toBe(502);
    }
    const limited = await post({ chatId: CHAT, sdp: OFFER });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    now += 10 * 60_000 + 1;
    expect((await post({ chatId: CHAT, sdp: OFFER })).status).toBe(502);
  });
});
