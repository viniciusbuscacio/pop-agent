import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, setupTestSession } from '../../testing/app-fixture.js';
import { SdkA2aClientFactory } from '../../infrastructure/a2a/sdk-a2a-client.js';
import { A2aInboundService } from '../../application/a2a/a2a-inbound-service.js';
import { A2aSettingsService } from '../../application/a2a/a2a-settings.js';
import type { A2aAgent } from '../../application/ports/a2a-repo.js';
import * as sourceIp from './rest-client-ip.js';
afterEach(() => vi.restoreAllMocks());
const origin = 'https://peer.example';
const auth = (secret: string) => ({ authorization: 'Bearer ' + secret, 'content-type': 'application/json' });
function fixture() {
  const f = createTestApp();
  const { peer, secret: key } = f.a2aSettings.createPeer('Legatus Admin');
  f.a2aSettings.configure({ serverEnabled: true });
  vi.spyOn(sourceIp, 'restClientIp').mockReturnValue('127.0.0.1');
  const agent = {
    id: 'peer', name: 'Peer', baseUrl: origin, agentCardPath: '.well-known/agent-card.json',
    authKind: 'bearer', enabled: true, timeoutMs: 5000,
  } as A2aAgent;
  const client = new SdkA2aClientFactory({ fetchDeps: {
    resolve: async () => ['8.8.8.8'],
    retrieve: async request => f.app.request(request),
  } }).create(agent, key);
  const rpc = (method: string, params: Record<string, unknown>, secret = key) =>
    f.app.request(origin + '/a2a/rpc', { method: 'POST', headers: auth(secret),
      body: JSON.stringify({ jsonrpc: '2.0', id: 'request', method, params }) });
  return { ...f, key, peer, client, rpc };
}
describe('inbound A2A', () => {
  it('interoperates with the official client, creates a labeled chat and retains results', async () => {
    const f = fixture();
    const card = await f.client.discover();
    expect(card.protocolVersion).toBe('1.0');
    const result = await f.client.sendText('A2A hello');
    expect(result.state).toBe('completed');
    expect(result.responseText).toContain('staged reply');
    const incoming = f.chats.list({ archived: false })[0]!;
    expect(f.chats.getMessages(incoming.id, { limit: 10 })?.find(message => message.role === 'user')?.content).toBe('A2A hello');
    expect(f.chats.list({ archived: false })[0]?.title).toMatch(/^A2A/);
    expect((await f.client.getTask(result.remoteTaskId)).state).toBe('completed');
    const restored = new A2aInboundService({ repo: f.a2aInboundRepo, clock: f.clock, chats: f.chats, runs: f.runs, integrations: f.integrations });
    expect(restored.get(f.peer.id, result.remoteTaskId).text).toBe(result.responseText);
  });
  it('deduplicates identical message IDs and refuses changed retries or owner chat IDs', async () => {
    const f = fixture();
    const input = { messageId: 'same', contextId: '', taskId: '', text: 'hello' };
    const first = f.a2aInbound.send(f.peer, input);
    expect(f.a2aInbound.send(f.peer, input).id).toBe(first.id);
    expect(() => f.a2aInbound.send(f.peer, { ...input, text: 'changed' })).toThrow('different content');
    const ownerChat = f.chats.create();
    expect(() => f.a2aInbound.send(f.peer, { ...input, messageId: 'next', contextId: ownerChat.id })).toThrow('No such A2A context');
    expect(() => f.a2aInbound.get(f.peer.id, ownerChat.id)).toThrow('No such A2A task');
    await f.a2aInbound.wait(f.peer.id, first.id, new AbortController().signal, () => undefined);
  });
  it('keeps switches and keys separate and denies disallowed source IPs', async () => {
    const f = fixture();
    const fresh = new A2aSettingsService({ get: () => undefined, set: () => undefined }, f.secrets);
    expect(fresh.get()).toEqual({ serverEnabled: false, clientEnabled: false });
    const owner = await setupTestSession(f.app);
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(owner) })).status).toBe(401);
    const restKey = f.integrations.ensureAccessKey();
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(restKey) })).status).toBe(401);
    const replacement = f.a2aSettings.rotatePeer(f.peer.id);
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(f.key) })).status).toBe(401);
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(replacement) })).status).toBe(200);
    vi.mocked(sourceIp.restClientIp).mockReturnValue('100.70.1.2');
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(replacement) })).status).toBe(403);
    f.a2aSettings.setAllowedIps(['100.70.1.2/32']);
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(replacement) })).status).toBe(200);
    f.a2aSettings.configure({ serverEnabled: false, clientEnabled: true });
    expect((await f.app.request(origin + '/.well-known/agent-card.json', { headers: auth(replacement) })).status).toBe(503);
    expect(f.a2aSettings.get().clientEnabled).toBe(true);
  });
  it('cancels only the referenced A2A task and retains honest status', async () => {
    const f = fixture();
    const task = f.a2aInbound.send(f.peer, { messageId: 'slow', contextId: '', taskId: '', text: 'slow: cancel this' });
    f.a2aInbound.cancel(f.peer.id, task.id);
    const ended = await f.a2aInbound.wait(f.peer.id, task.id, new AbortController().signal, () => undefined);
    expect(ended.state).toBe('canceled');
    expect(() => f.a2aInbound.cancel(f.peer.id, task.id)).toThrow('already finished');
  });
  it('requires owner authentication for configuration and rejects oversized protocol bodies', async () => {
    const f = fixture();
    for (const path of ['/v1/a2a/settings', '/v1/a2a/server/peers', `/v1/a2a/server/peers/${f.peer.id}/key`, '/v1/a2a/server/allowed-ips', '/v1/a2a/client/allowed-ips'])
      expect((await f.app.request(path, { headers: auth(f.key) })).status).toBe(401);
    expect((await f.app.request(origin + '/a2a/rpc', { method: 'POST', headers: auth(f.key), body: 'x'.repeat(129 * 1024) })).status).toBe(413);
  });
});

it.each(['owner', 'agent'] as const)('retains reported %s authorship in the incoming chat DTO', async author => {
  const f = fixture();
  const result = await f.client.sendText('origin test', undefined, author);
  expect(result.state).toBe('completed');
  const owner = await setupTestSession(f.app);
  const chat = f.chats.list({ archived: false })[0]!;
  const response = await f.app.request('/v1/chats/' + chat.id + '/messages', { headers: auth(owner) });
  expect(response.status).toBe(200);
  const body = await response.json() as { messages: { role: string; a2aAuthor?: string; a2aPeerName?: string }[] };
  expect(body.messages.find(message => message.role === 'user')).toMatchObject({ a2aAuthor: author, a2aPeerName: 'Legatus Admin' });
});
it.each(['rotate', 'revoke', 'ip'] as const)('stops an outstanding wait on %s without claiming cancellation', async change => {
  const f = fixture();
  // Exercise the actual blocking RPC and response check independently of model speed.
  vi.spyOn(f.a2aInbound, 'get').mockReturnValue({ id: 'wait', contextId: 'context', state: 'working', text: '', timestamp: new Date().toISOString() });
  const waiting = vi.spyOn(f.a2aInbound, 'wait');
  const stop = vi.spyOn(f.runs, 'stopRun');
  const pending = f.rpc('SendMessage', { message: { messageId: 'blocking', role: 'ROLE_USER', parts: [{ text: 'hello' }] } });
  await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
  if (change === 'rotate') f.a2aSettings.rotatePeer(f.peer.id);
  else if (change === 'revoke') f.a2aSettings.revokePeer(f.peer.id);
  else f.a2aSettings.setAllowedIps(['192.0.2.1/32']);
  expect((await pending).status).toBe(change === 'ip' ? 403 : 401);
  expect(stop).not.toHaveBeenCalled();
});
it('deduplicates a task after service reconstruction and keeps the answer after activity pruning', async () => {
  const f = fixture();
  const input = { messageId: 'persist', contextId: '', taskId: '', text: 'keep this' };
  const task = f.a2aInbound.send(f.peer, input);
  const ended = await f.a2aInbound.wait(f.peer.id, task.id, new AbortController().signal, () => undefined);
  f.integrations.repo.prune(Date.now() + 365 * 86400000);
  const restored = new A2aInboundService({ repo: f.a2aInboundRepo, clock: f.clock, chats: f.chats, runs: f.runs, integrations: f.integrations });
  expect(restored.send(f.peer, input)).toEqual(ended);
  expect(f.chats.list({ archived: false })).toHaveLength(1);
});

it('isolates protocol resources and retries by verified peer, not by message metadata', async () => {
  const f = fixture();
  const other = f.a2aSettings.createPeer('Other');
  const legacy = 'old-shared-key';
  f.secrets.set('a2a.server-key', legacy);
  const events: string[] = [];
  const unsubscribe = f.hub.subscribe(event => events.push(event));
  const send = async (secret: string, messageId: string, contextId = '') => (await f.rpc('SendMessage', {
    message: { role: 'ROLE_USER', messageId, contextId, parts: [{ text: 'hello' }],
      metadata: { popAgent: { author: 'agent', peerId: other.peer.id, peerName: 'Spoofed' } } },
  }, secret)).json() as Promise<{ result?: { task: { id: string; contextId: string } }; error?: { code: number } }>;
  const first = (await send(f.key, 'same')).result!.task;
  const second = (await send(other.secret, 'same')).result!.task;
  expect(second.id).not.toBe(first.id);
  expect(second.contextId).not.toBe(first.contextId);
  expect((await send(f.key, 'same')).result!.task.id).toBe(first.id);
  expect((await f.rpc('GetTask', { id: first.id }, legacy)).status).toBe(401);
  for (const method of ['GetTask', 'CancelTask'])
    expect(await (await f.rpc(method, { id: first.id }, other.secret)).json()).toMatchObject({ error: { message: 'No such A2A task.' } });
  expect(await send(other.secret, 'continue', first.contextId)).toMatchObject({ error: { message: 'No such A2A context.' } });
  const rotated = f.a2aSettings.rotatePeer(f.peer.id);
  expect((await send(rotated, 'continue', first.contextId)).result!.task.contextId).toBe(first.contextId);
  expect((await send(other.secret, 'same')).result!.task.id).toBe(second.id);
  const started = events.map(event => JSON.parse(event) as { kind: string; user?: Record<string, unknown> }).filter(event => event.kind === 'run-started');
  expect(started.map(event => event.user)).toEqual([
    expect.objectContaining({ a2aPeerName: 'Legatus Admin', a2aAuthor: 'agent' }),
    expect.objectContaining({ a2aPeerName: 'Other', a2aAuthor: 'agent' }),
    expect.objectContaining({ a2aPeerName: 'Legatus Admin', a2aAuthor: 'agent' }),
  ]);
  expect(events.join('')).not.toContain('Spoofed');
  expect(events.join('')).not.toContain(f.key);
  unsubscribe();
});

it('manages inbound-only pairings through owner routes without creating or resurrecting a shared key', async () => {
  const f = createTestApp();
  const owner = await setupTestSession(f.app);
  const api = (method: string, suffix: string, body?: Record<string, unknown>) => f.app.request('/v1/a2a/' + suffix, {
    method, headers: auth(owner), ...(body ? { body: JSON.stringify(body) } : {}),
  });
  await api('PATCH', 'settings', { serverEnabled: true });
  expect(await (await api('GET', 'server/peers')).json()).toEqual({ peers: [] });
  for (const method of ['GET', 'POST']) expect((await api(method, 'server/key')).status).toBe(404);
  expect(f.secrets.get('a2a.server-key')).toBeUndefined();
  expect((await api('POST', 'server/peers', { name: '  ' })).status).toBe(400);
  expect((await api('POST', 'server/peers', { name: 'One', id: 'legacy' })).status).toBe(400);
  const response = await api('POST', 'server/peers', { name: 'One' });
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const { peer, secret } = await response.json() as { peer: { id: string; name: string }; secret: string };
  const keyPath = `server/peers/${peer.id}/key`;
  expect(await (await api('GET', 'server/peers')).json()).toEqual({ peers: [peer] });
  expect(new A2aSettingsService(f.settingsRepo, f.secrets).authorize(secret, '127.0.0.1')).toEqual(peer);
  const rotation = await api('POST', keyPath);
  expect(rotation.headers.get('cache-control')).toBe('no-store');
  const { secret: replacement } = await rotation.json() as { secret: string };
  expect(replacement).not.toBe(secret);
  expect(await (await api('GET', keyPath)).json()).toEqual({ secret: replacement });
  expect(() => f.a2aSettings.authorize(secret, '127.0.0.1')).toThrow('invalid_a2a_key');
  expect((await api('DELETE', 'server/peers/' + peer.id)).status).toBe(204);
  expect(() => f.a2aSettings.authorize(replacement, '127.0.0.1')).toThrow('invalid_a2a_key');
  expect((await api('POST', keyPath)).status).toBe(404);
  f.secrets.set('a2a.server-key', 'old');
  expect(() => f.a2aSettings.authorize('old', '127.0.0.1')).toThrow('invalid_a2a_key');
  expect(await (await api('GET', 'server/peers')).json()).toEqual({ peers: [] });
  for (const method of ['GET', 'POST']) expect((await api(method, 'server/key')).status).toBe(404);
});
