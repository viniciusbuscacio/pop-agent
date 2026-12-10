import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { LocalAccess, type LocalAccessEvent } from './local-access.js';

interface Fixture {
  server: Server;
  sockets: WebSocketServer;
  url: string;
}

const fixtures: Fixture[] = [];

async function fixture(rejectStatus?: number): Promise<Fixture> {
  const server = createServer();
  const sockets = new WebSocketServer({ server, path: '/v1/local-tools',
    verifyClient: (_info, done) => { done(rejectStatus === undefined, rejectStatus); },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const value = { server, sockets, url: `http://127.0.0.1:${String(address.port)}` };
  fixtures.push(value);
  return value;
}

async function eventually(assertion: () => void, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

afterEach(async () => {
  for (const value of fixtures.splice(0)) {
    for (const socket of value.sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => value.sockets.close(() => resolve()));
    await new Promise<void>((resolve) => value.server.close(() => resolve()));
  }
});

describe('LocalAccess reconnection', () => {
  it('bounds completed-call replay state for a long-lived tray', () => {
    const localAccess = new LocalAccess({ url: 'https://pop.example', token: 'session', version: '1.0.0' });
    const internal = localAccess as unknown as {
      completedCalls: Map<string, Record<string, unknown>>;
      rememberCompleted(callId: string, event: Record<string, unknown>): void;
    };
    for (let index = 0; index < 1_025; index += 1) {
      internal.rememberCompleted(`call-${String(index)}`, { kind: 'result', ok: true });
    }
    expect(internal.completedCalls.size).toBe(1_024);
    expect(internal.completedCalls.has('call-0')).toBe(false);
    expect(internal.completedCalls.has('call-1024')).toBe(true);
  });

  it('reattaches after the WebSocket drops and exposes the new connection id', async () => {
    const value = await fixture();
    const events: LocalAccessEvent[] = [];
    let connections = 0;

    value.sockets.on('connection', (socket) => {
      connections += 1;
      const number = connections;
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as { kind?: string };
        if (frame.kind !== 'attach') return;
        socket.send(JSON.stringify({ kind: 'attached', id: `local-${String(number)}` }));
        if (number === 1) setTimeout(() => socket.close(), 5);
      });
    });

    const localAccess = new LocalAccess({
      url: value.url,
      token: 'session',
      version: '0.2.3',
      reconnectDelayMs: 10,
      onEvent: (event) => events.push(event),
    });
    localAccess.connect();

    await eventually(() => {
      expect(connections).toBe(2);
      expect(localAccess.connectionId).toBe('local-2');
    });
    expect(events.filter((event) => event.kind === 'closed')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'attached')).toHaveLength(2);
    localAccess.close();
  });

  it('reattaches when an attached WebSocket silently stops receiving server heartbeats', async () => {
    const value = await fixture();
    const events: LocalAccessEvent[] = [];
    let connections = 0;

    value.sockets.on('connection', (socket) => {
      connections += 1;
      const number = connections;
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as { kind?: string };
        if (frame.kind !== 'attach') return;
        socket.send(JSON.stringify({ kind: 'attached', id: `local-${String(number)}` }));
      });
    });

    const localAccess = new LocalAccess({
      url: value.url,
      token: 'session',
      version: '0.2.20',
      reconnectDelayMs: 5,
      localLeaseMs: 20,
      onEvent: (event) => events.push(event),
    });
    localAccess.connect();

    await eventually(() => {
      expect(connections).toBeGreaterThanOrEqual(2);
      expect(localAccess.connectionId).toBe('local-2');
    });
    expect(events.some((event) => event.kind === 'closed')).toBe(true);
    localAccess.close();
  });

  it('falls back to authenticated HTTPS after two pre-attach WebSocket failures', async () => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    const events: LocalAccessEvent[] = [];
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      expect((init?.headers as Record<string, string>)['authorization']).toBe('Bearer session');
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        return Response.json({ connectionId: 'local-http', frames: [] }, { status: 201 });
      }
      if (url.endsWith('/poll')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      throw new Error(`unexpected request: ${url}`);
    };
    const localAccess = new LocalAccess({
      url: value.url,
      token: 'session',
      version: '99.0.0',
      reconnectDelayMs: 5,
      fetch: http,
      onEvent: (event) => events.push(event),
    });
    localAccess.connect();
    await eventually(() => expect(localAccess.connectionId).toBe('local-http'));
    expect(events).toContainEqual({
      kind: 'attached',
      connectionId: 'local-http',
      transport: 'https-long-poll',
    });
    localAccess.close();
  });

  it.each(['session_revoked', 'session_expired', 'close-code'])('stops on %s and reconnects with a replacement credential', async (reason) => {
    const value = await fixture();
    const events: LocalAccessEvent[] = [];
    let connections = 0;
    let token = 'revoked-token';
    value.sockets.on('connection', (socket) => {
      const number = ++connections;
      socket.on('message', () => {
        socket.send(JSON.stringify({ kind: 'attached', id: `local-${String(number)}` }));
        if (number !== 1) return;
        if (reason !== 'close-code') socket.send(JSON.stringify({ kind: 'closing', code: reason }));
        socket.close(4004, reason);
      });
    });
    const local = new LocalAccess({ url: value.url, token: () => token, version: '99.0.0',
      reconnectDelayMs: 5, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(events.at(-1)?.kind).toBe('authentication-required'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(connections).toBe(1);
    expect(local.connectionId).toBeUndefined();
    expect(local.rejectedCredential).toBe('revoked-token');
    expect(events.slice(-2).map((event) => event.kind)).toEqual(['closed', 'authentication-required']);
    expect(JSON.stringify(events)).not.toContain(token);
    local.connect(); // Even an explicit reconnect must not replay the rejected credential.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connections).toBe(1);
    token = 'replacement';
    local.close();
    local.connect();
    await eventually(() => expect(local.connectionId).toBe('local-2'));
    local.close();
  });

  it.each([401, 403])('stops immediately on WebSocket upgrade %s without fallback', async (status) => {
    const value = await fixture(status);
    const events: LocalAccessEvent[] = [];
    let fallback = false;
    const local = new LocalAccess({ url: value.url, token: 'rejected', version: '99.0.0', reconnectDelayMs: 5,
      fetch: async () => { fallback = true; return new Response(null, { status: 204 }); },
      onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(events.at(-1)?.kind).toBe('authentication-required'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fallback).toBe(false);
    expect(events.filter((event) => event.kind === 'authentication-required')).toHaveLength(1);
    local.close();
  });

  it.each(['probe', 'attach', 'poll', 'events', 'closing'])('stops HTTPS fallback on authentication refusal at %s', async (stage) => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    const events: LocalAccessEvent[] = [];
    let requests = 0;
    const http: typeof fetch = async (input, init) => {
      requests++;
      const url = String(input);
      if (url.endsWith('/session/refresh')) return new Response(null, { status: stage === 'probe' ? 401 : 204 });
      if (url.endsWith('/connections')) return stage === 'attach' ? new Response(null, { status: 403 })
        : Response.json({ connectionId: 'http', frames: [] });
      if (url.endsWith('/events')) return new Response(null, { status: 403 });
      if (stage === 'poll') return new Response(null, { status: 401 });
      if (stage === 'closing') return Response.json({ frames: [{ seq: 1, frame: { kind: 'closing', code: 'session_revoked' } }] });
      local.setAccessEnabled(true);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    };
    const local = new LocalAccess({ url: value.url, token: 'rejected', version: '99.0.0', reconnectDelayMs: 5,
      fetch: http, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(events.at(-1)?.kind).toBe('authentication-required'));
    const refusedAt = requests;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(requests).toBe(refusedAt);
    expect(local.connectionId).toBeUndefined();
    expect(local.rejectedCredential).toBe('rejected');
    local.close();
  });

  it('keeps a long-poll connection through transient request failures', async () => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    const events: LocalAccessEvent[] = [];
    let attaches = 0;
    let polls = 0;
    let pongAttempts = 0;
    const pongBodies: string[] = [];
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        attaches++;
        return Response.json({ connectionId: 'local-http', frames: [] }, { status: 201 });
      }
      if (url.endsWith('/poll')) {
        polls++;
        if (polls <= 2) throw new TypeError('fetch failed');
        if (polls === 3) return Response.json({ frames: [{ seq: 1, frame: { kind: 'ping', pingId: 7 } }] });
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      if (url.endsWith('/events')) {
        pongAttempts++;
        pongBodies.push(String(init?.body));
        if (pongAttempts === 1) throw new TypeError('fetch failed');
        return Response.json({ acceptedEventIds: [] });
      }
      throw new Error(`unexpected request: ${url}`);
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      httpRetryDelayMs: 5, fetch: http, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(pongAttempts).toBe(2));
    await eventually(() => expect(polls).toBe(4));
    expect(local.connectionId).toBe('local-http');
    expect(attaches).toBe(1);
    const sinceAttach = events.slice(events.findIndex((event) => event.kind === 'attached'));
    expect(sinceAttach.map((event) => event.kind)).not.toContain('closed');
    // The repeat carries the same event ID, so the server can discard a duplicate.
    expect(pongBodies[1]).toBe(pongBodies[0]);
    expect(pongBodies[0]).toContain('"pingId":7');
    local.close();
  });

  it('reattaches when long-poll requests keep failing past the retry window', async () => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    const events: LocalAccessEvent[] = [];
    let attaches = 0;
    const http: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        attaches++;
        return Response.json({ connectionId: `local-http-${String(attaches)}`, frames: [] }, { status: 201 });
      }
      throw new TypeError('fetch failed');
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      httpRetryDelayMs: 5, httpRetryWindowMs: 30, fetch: http, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(attaches).toBeGreaterThanOrEqual(2));
    expect(events.map((event) => event.kind)).toContain('closed');
    local.close();
  });

  it('does not repeat a long-poll request the server answered with a status', async () => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    let attaches = 0;
    let polls = 0;
    const http: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        attaches++;
        return Response.json({ connectionId: `local-http-${String(attaches)}`, frames: [] }, { status: 201 });
      }
      polls++;
      return new Response(null, { status: 409 });
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      httpRetryDelayMs: 5, fetch: http });
    local.connect();
    await eventually(() => expect(attaches).toBeGreaterThanOrEqual(3));
    // One poll per attachment: a status is never repeated.
    expect(polls).toBeLessThanOrEqual(attaches);
    local.close();
  });

  it('returns from long polling to WebSocket once the upgrade works again', async () => {
    const value = await fixture();
    let connections = 0;
    value.sockets.on('connection', (socket) => {
      const number = ++connections;
      if (number <= 2) { socket.close(); return; }
      socket.on('message', () => socket.send(JSON.stringify({ kind: 'attached', connectionId: 'local-wss' })));
    });
    const events: LocalAccessEvent[] = [];
    const deleted: string[] = [];
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        return Response.json({ connectionId: 'local-http', frames: [] }, { status: 201 });
      }
      if (init?.method === 'DELETE') {
        deleted.push(url);
        return new Response(null, { status: 204 });
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      wssRetryMs: 30, fetch: http, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(local.connectionId).toBe('local-wss'));
    expect(events.filter((event) => event.kind === 'attached').map((event) => event.transport))
      .toEqual(['https-long-poll', 'wss']);
    const sinceAttach = events.slice(events.findIndex((event) => event.kind === 'attached'));
    expect(sinceAttach.map((event) => event.kind)).not.toContain('closed');
    expect(deleted).toEqual([`${value.url}/v1/local-tools/connections/local-http`]);
    // The probe socket never attached; only the real one did.
    expect(connections).toBe(4);
    local.close();
  });

  it('stays on long polling while the WebSocket upgrade is still refused', async () => {
    const value = await fixture(503);
    let attaches = 0;
    let upgrades = 0;
    value.server.on('upgrade', () => { upgrades++; });
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/v1/local-tools/connections')) {
        attaches++;
        return Response.json({ connectionId: 'local-http', frames: [] }, { status: 201 });
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      wssRetryMs: 20, fetch: http });
    local.connect();
    await eventually(() => expect(upgrades).toBeGreaterThanOrEqual(4));
    expect(local.connectionId).toBe('local-http');
    expect(attaches).toBe(1);
    local.close();
  });

  it('ignores a late HTTP refusal from the previous connection generation', async () => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    const events: LocalAccessEvent[] = [];
    let release: ((response: Response) => void) | undefined;
    let attaches = 0;
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/session/refresh')) return new Response(null, { status: 204 });
      if (url.endsWith('/connections')) return Response.json({ connectionId: `http-${String(++attaches)}` });
      if (attaches === 1) return new Promise<Response>((resolve) => { release = resolve; });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      fetch: http, onEvent: (event) => events.push(event) });
    local.connect();
    await eventually(() => expect(release).toBeDefined());
    local.close();
    local.connect();
    await eventually(() => expect(local.connectionId).toBe('http-2'));
    release?.(new Response(null, { status: 401 }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(local.connectionId).toBe('http-2');
    expect(events.some((event) => event.kind === 'authentication-required')).toBe(false);
    local.close();
  });

  it('bounds a WebSocket that upgrades but never acknowledges attach', async () => {
    const value = await fixture();
    let connections = 0;
    value.sockets.on('connection', () => { connections++; });
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0',
      requestTimeoutMs: 30, reconnectDelayMs: 5 });
    try {
      local.connect();
      await eventually(() => expect(connections).toBeGreaterThanOrEqual(2));
    } finally { local.close(); }
  });

  it.each(['probe', 'attach', 'poll', 'events'])('bounds hung HTTPS %s and retains network retries', async (stage) => {
    const value = await fixture();
    value.sockets.on('connection', (socket) => socket.close());
    let hungRequests = 0;
    let abortedRequests = 0;
    const events: LocalAccessEvent[] = [];
    const http: typeof fetch = async (input, init) => {
      const url = String(input);
      const current = url.endsWith('/session/refresh') ? 'probe' : url.endsWith('/connections') ? 'attach'
        : url.endsWith('/poll') ? 'poll' : 'events';
      if (current === stage || current === 'poll') {
        if (current === stage) hungRequests++;
        if (stage === 'events' && current === 'poll') local.setAccessEnabled(true);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => { abortedRequests++; reject(new Error('aborted')); }, { once: true });
        });
      }
      return current === 'attach' ? Response.json({ connectionId: 'http' }) : new Response(null, { status: 204 });
    };
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0',
      fetch: http, requestTimeoutMs: 30, reconnectDelayMs: 5, onEvent: (event) => events.push(event) });
    try {
      local.connect();
      await eventually(() => expect(hungRequests).toBeGreaterThanOrEqual(2));
      expect(abortedRequests).toBeGreaterThan(0);
      expect(events.some((event) => event.kind === 'authentication-required')).toBe(false);
    } finally { local.close(); }
  });

  it('bounds HTTP response bodies, not only response headers', async () => {
    const value = await fixture(503);
    let attaches = 0;
    value.server.on('request', (request, response) => {
      if (request.url?.endsWith('/session/refresh')) { response.writeHead(204).end(); return; }
      if (request.url?.endsWith('/connections')) {
        attaches++;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{'); // Never finish this body.
      }
    });
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0',
      requestTimeoutMs: 40, reconnectDelayMs: 5 });
    try {
      local.connect();
      await eventually(() => expect(attaches).toBeGreaterThanOrEqual(2));
    } finally { local.close(); value.server.closeAllConnections(); }
  });

  it('cancels an in-flight HTTPS probe on explicit close without retrying', async () => {
    const value = await fixture(503);
    let signal: AbortSignal | null | undefined;
    let calls = 0;
    const local = new LocalAccess({ url: value.url, token: 'session', version: '99.0.0', reconnectDelayMs: 5,
      fetch: async (_input, init) => {
        calls++;
        signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      } });
    local.connect();
    await eventually(() => expect(signal).toBeDefined());
    local.close();
    expect(signal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(1);
  });

  it('hides local tools while disabled and sends tray changes over the secure channel', async () => {
    const value = await fixture();
    const received: Record<string, unknown>[] = [];
    value.sockets.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as Record<string, unknown>;
        received.push(frame);
        if (frame.kind === 'attach') {
          socket.send(JSON.stringify({ kind: 'attached', id: 'local-disabled', accessEnabled: false }));
          socket.send(JSON.stringify({ kind: 'access_policy', enabled: false }));
        }
      });
    });
    const events: LocalAccessEvent[] = [];
    const localAccess = new LocalAccess({
      url: value.url, token: 'session', version: '0.2.34', onEvent: (event) => events.push(event),
    });
    localAccess.connect();
    await eventually(() => expect(events).toContainEqual({ kind: 'access-policy', enabled: false }));
    expect(localAccess.connectionId).toBeUndefined();

    localAccess.setAccessEnabled(true);
    await eventually(() => expect(received).toContainEqual({ kind: 'set_access', enabled: true }));
    localAccess.close();
  });

  it('does not reconnect after an explicit close', async () => {
    const value = await fixture();
    let connections = 0;
    value.sockets.on('connection', (socket) => {
      connections += 1;
      socket.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as { kind?: string };
        if (frame.kind === 'attach') {
          socket.send(JSON.stringify({ kind: 'attached', id: 'local-one' }));
        }
      });
    });

    const localAccess = new LocalAccess({
      url: value.url,
      token: 'session',
      version: '0.2.3',
      reconnectDelayMs: 10,
    });
    localAccess.connect();
    await eventually(() => expect(localAccess.connectionId).toBe('local-one'));
    localAccess.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connections).toBe(1);
  });
});


describe('LocalAccess file operation dispatch', () => {
  it('completes access, read and mkdir prerequisites and returns errors instead of hanging', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pop-local-dispatch-'));
    const localAccess = new LocalAccess({ url: 'https://pop.example', token: 'session', version: '1.0.0' });
    const internal = localAccess as unknown as {
      handleServerFrame(frame: Record<string, unknown>, send: (frame: Record<string, unknown>) => void): Promise<void>;
    };
    const results: Record<string, unknown>[] = [];
    const send = (frame: Record<string, unknown>): void => { results.push(frame); };
    try {
      await internal.handleServerFrame({ kind: 'access_policy', enabled: true }, send);
      const path = join(directory, 'input.txt');
      await writeFile(path, 'local contents');
      const invoke = async (callId: string, tool: string, input: unknown): Promise<Record<string, unknown>> => {
        const before = results.length;
        await internal.handleServerFrame({ kind: 'call', callId, tool, input }, send);
        expect(results).toHaveLength(before + 1);
        expect(results.at(-1)).toMatchObject({ kind: 'result', callId });
        return results.at(-1)!;
      };
      expect(await invoke('access', 'access', { path })).toMatchObject({ ok: true });
      expect(await invoke('read', 'read', { path })).toMatchObject({ ok: true, output: Buffer.from('local contents').toString('base64') });
      const nested = join(directory, 'new', 'nested');
      expect(await invoke('mkdir', 'mkdir', { path: nested })).toMatchObject({ ok: true });
      expect((await stat(nested)).isDirectory()).toBe(true);
      expect(await invoke('missing', 'access', { path: join(directory, 'missing') })).toMatchObject({ ok: false, error: { code: 'not_found', message: expect.any(String) } });
      expect(await invoke('unknown', 'unsupported_operation', {})).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('Unknown local tool') } });
      await internal.handleServerFrame({ kind: 'access_policy', enabled: false }, send);
      expect(await invoke('disabled', 'mkdir', { path: join(directory, 'denied') })).toMatchObject({ ok: false, error: expect.stringContaining('disabled') });
    } finally {
      localAccess.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
