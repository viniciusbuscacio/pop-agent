import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { CLIENT_BROWSER_HEADER, CLIENT_HEADER, LOCAL_CONNECTION_HEADER, type MessageDTO, type MessageReceiptResponse } from '@pop-agent/shared';
import { createTestApp, setupTestSession, type TestApp } from '../../testing/app-fixture.js';

let fixture: TestApp;
let token: string;
const chats: string[] = [];

async function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return fixture.app.request(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function chat() {
  const value = await (await request('/v1/chats', {})).json() as { id: string };
  chats.push(value.id);
  return value.id;
}
function send(id: string, body: unknown, headers?: Record<string, string>) {
  return request(`/v1/chats/${id}/messages`, body, headers);
}
async function history(id: string) {
  return (await (await request(`/v1/chats/${id}/messages`)).json() as { messages: MessageDTO[] }).messages;
}

beforeEach(async () => {
  fixture = createTestApp();
  token = await setupTestSession(fixture.app, 'correct horse battery');
});
afterEach(() => {
  fixture.runs.stopLlm();
  chats.length = 0;
});

describe('a conversation started offline', () => {
  it('is adopted under the id the client made, once, and bad ids are refused', async () => {
    const id = 'chat-AbCdEfGhIjK';
    const first = await request('/v1/chats', { id });
    expect(first.status).toBe(201);
    expect((await first.json() as { id: string }).id).toBe(id);
    const again = await request('/v1/chats', { id });
    expect(again.status).toBe(200);
    const list = await (await request('/v1/chats?archived=false')).json() as { chats: { id: string }[] };
    expect(list.chats.filter(entry => entry.id === id)).toHaveLength(1);
    expect((await request('/v1/chats', { id: '../etc' })).status).toBe(400);
    const plain = await fixture.app.request('/v1/chats', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    expect(plain.status).toBe(201);
  });
});

describe('opt-in durable message admission', () => {
  it('rejects a delayed send after explicit chat selection drift without admission', async () => {
    const id = await chat();
    const response = await send(id, { text: 'saved', clientMessageId: randomUUID(), expectedChat: { provider: 'changed', model: 'changed' } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'delivery_context_changed' } });
    expect(await history(id)).toHaveLength(0);
  });

  it('preserves an already admitted queue identity when execution is stopped', async () => {
    const id = await chat();
    const clientMessageId = randomUUID();
    fixture.runs.stopLlm();
    expect(fixture.runs.startRun(id, 'previously admitted input', [], { clientMessageId }))
      .toEqual({ ok: false, reason: 'llm_stopped' });
    expect((await history(id)).find(message => message.role === 'user'))
      .toMatchObject({ clientMessageId, content: 'previously admitted input' });
  });
  it('reconciles concurrent sends, a lost HTTP acknowledgement and late retries without a second run', async () => {
    const id = await chat();
    const body = { text: 'slow: once', clientMessageId: randomUUID(), deliveryDeadline: fixture.clock.now() + 300_000 };
    const events: Record<string, unknown>[] = [];
    const unsubscribe = fixture.hub.subscribe(payload => events.push(JSON.parse(payload) as Record<string, unknown>));
    const responses = await Promise.all(Array.from({ length: 8 }, () => send(id, body)));
    expect(responses.map(response => response.status)).toEqual(Array(8).fill(202));
    const receipts = await Promise.all(responses.map(response => response.json()));
    expect(receipts.every(value => JSON.stringify(value) === JSON.stringify(receipts[0]))).toBe(true);
    expect(receipts[0]).toMatchObject({ accepted: true, clientMessageId: body.clientMessageId, receipt: { kind: 'run' } });
    expect((await history(id)).filter(message => message.role === 'user')).toHaveLength(1);
    expect(fixture.queuedMessages.list(id)).toEqual([]);
    const starts = events.filter(event => event['kind'] === 'run-started');
    expect(starts).toHaveLength(1);
    expect(starts[0]?.['user']).toMatchObject({ clientMessageId: body.clientMessageId });
    fixture.clock.advance(300_001);
    expect(await (await send(id, body)).json()).toEqual(receipts[0]);
    expect(fixture.runs.liveRun(id)).toBeDefined(); // Delivery expiry never stops an accepted run.
    expect(await (await send(id, { ...body, deliveryDeadline: fixture.clock.now() + 300_000 })).json()).toEqual(receipts[0]);
    unsubscribe();
  });

  it.each([
    { text: 'changed' },
    { delivery: 'follow_up' },
    { executionMode: 'plan' },
    { filePaths: ['missing.txt'] },
    { attachments: [{ name: 'photo.png', type: 'image/png', dataUri: 'data:image/png;base64,aGVsbG8=' }] },
  ])('rejects changed accepted payload %j before mutable validation', async change => {
    const id = await chat();
    const body = { text: 'slow: original', clientMessageId: randomUUID() };
    await send(id, body);
    const response = await send(id, { ...body, ...change });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'message_id_conflict' } });
    expect((await history(id)).filter(message => message.role === 'user')).toHaveLength(1);
  });

  it('binds the stable machine selector and client context, but not changing network IP', async () => {
    const id = await chat();
    const body = { text: 'slow: original', clientMessageId: randomUUID() };
    const first = await (await send(id, body, { [CLIENT_HEADER]: 'pwa', 'x-forwarded-for': '127.0.0.1' })).json();
    expect(await (await send(id, body, { [CLIENT_HEADER]: 'pwa', 'x-forwarded-for': '10.0.0.2' })).json()).toEqual(first);
    expect((await send(id, body, { [CLIENT_HEADER]: 'pwa', [CLIENT_BROWSER_HEADER]: 'unknown' })).status).toBe(202);
    expect((await send(id, body, { [CLIENT_HEADER]: 'pwa', [CLIENT_BROWSER_HEADER]: 'edge' })).status).toBe(409);
    const changed = await send(id, body, { [CLIENT_HEADER]: 'pwa', [LOCAL_CONNECTION_HEADER]: 'different-machine' });
    expect(await changed.json()).toMatchObject({ error: { code: 'message_id_conflict' } });
  });

  it('binds the exact title snapshot to retry identity and refuses malformed or non-web input', async () => {
    const id = await chat();
    const tabs = { titles: ['One', 'Two'], activeIndex: 1, omitted: 0 };
    const body = { text: 'slow: original', clientMessageId: randomUUID(), sidebarContext: { browser: 'edge', tabs } };
    const web = { [CLIENT_HEADER]: 'web' };
    expect((await send(id, body, { [CLIENT_HEADER]: 'desktop' })).status).toBe(400);
    for (const invalid of [{ ...tabs, activeIndex: 2 }, { ...tabs, url: 'https://private.invalid' },
      { ...tabs, titles: ['x'.repeat(161)] }, { ...tabs, titles: Array(513).fill('tab') }]) {
      expect((await send(id, { ...body, sidebarContext: { browser: 'edge', tabs: invalid } }, web)).status).toBe(400);
    }
    const first = await send(id, body, web);
    expect(first.status).toBe(202);
    expect(await (await send(id, body, web)).json()).toEqual(await first.json());
    body.sidebarContext.tabs.activeIndex = 0;
    expect((await send(id, body, web)).status).toBe(409);
  });

  it('persists one queue admission even after edit, cancellation and replay', async () => {
    const id = await chat();
    await send(id, { text: 'slow: running' });
    const body = { text: 'queued original', delivery: 'follow_up', clientMessageId: randomUUID() };
    const responses = await Promise.all([send(id, body), send(id, body)]);
    const first = await responses[0]!.json() as MessageReceiptResponse;
    expect(first.receipt.kind).toBe('queued');
    expect(await responses[1]!.json()).toEqual(first);
    const pending = fixture.queuedMessages.list(id);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.clientMessageId).toBe(body.clientMessageId);
    fixture.queuedMessages.update(id, pending[0]!.id, { text: 'edited', attachments: [], filePaths: [] });
    expect(await (await send(id, body)).json()).toEqual(first);
    fixture.queuedMessages.cancel(id, pending[0]!.id);
    expect(await (await send(id, body)).json()).toEqual(first);
    expect(fixture.queuedMessages.list(id)).toEqual([]);
  });

  it('retains queued identity through drain, run completion and archive without re-admitting it', async () => {
    const id = await chat();
    await send(id, { text: 'slow: running' });
    const body = { text: 'slow: following', delivery: 'follow_up', clientMessageId: randomUUID() };
    const receipt = await (await send(id, body)).json();
    expect(fixture.runs.stopRun(id)).toBe(true);
    await fixture.runs.whenIdle();
    const users = (await history(id)).filter(message => message.role === 'user');
    expect(users).toHaveLength(2);
    expect(users[1]?.clientMessageId).toBe(body.clientMessageId);
    expect(fixture.queuedMessages.list(id)).toEqual([]);
    fixture.chats.setArchived(id, true);
    expect(await (await send(id, body)).json()).toEqual(receipt);
    expect(fixture.runs.liveRun(id)).toBeUndefined();
  });

  it('reconciles an accepted Files reference without reading its now-changed contents', async () => {
    const id = await chat();
    fixture.files.write('context.txt', Buffer.from('original bytes'));
    const body = { text: 'slow: file', filePaths: ['context.txt'], clientMessageId: randomUUID() };
    const receipt = await (await send(id, body)).json();
    fixture.files.write('context.txt', Buffer.from('new bytes'));
    expect(await (await send(id, body)).json()).toEqual(receipt);
    expect((await history(id))[0]?.attachments[0]?.dataUri).toBe(`data:text/plain;base64,${Buffer.from('original bytes').toString('base64')}`);
  });

  it('returns a durable accepted-stopped receipt; legacy stopped sends retain the 503 contract', async () => {
    const id = await chat();
    fixture.runs.stopLlm();
    const body = { text: 'keep these words', clientMessageId: randomUUID() };
    const first = await send(id, body);
    expect(first.status).toBe(202);
    const receipt = await first.json();
    expect(receipt).toMatchObject({ accepted: true, receipt: { kind: 'llm_stopped' } });
    expect(await (await send(id, body)).json()).toEqual(receipt);
    expect(await history(id)).toHaveLength(2);
    fixture.runs.startLlm();
    expect(await (await send(id, body)).json()).toEqual(receipt);
    expect(fixture.runs.liveRun(id)).toBeUndefined();
    fixture.runs.stopLlm();
    expect((await send(id, { text: 'legacy' })).status).toBe(503);
  });

  it('refuses new admission at 300s, but manual Resend can renew the deadline with the same UUID', async () => {
    const id = await chat();
    const body = { text: 'slow: expired', clientMessageId: randomUUID(), deliveryDeadline: fixture.clock.now() + 300_000 };
    fixture.clock.advance(300_000);
    const expired = await send(id, body);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ error: { code: 'delivery_expired' } });
    expect(await history(id)).toEqual([]);
    const renewed = await send(id, { ...body, deliveryDeadline: fixture.clock.now() + 300_000 });
    expect(renewed.status).toBe(202);
    expect((await history(id))[0]?.clientMessageId).toBe(body.clientMessageId);
  });

  it('accepts just before the deadline and preserves voice and photo bytes', async () => {
    const id = await chat();
    const attachments = [
      { name: 'voice.webm', type: 'audio/webm', dataUri: 'data:audio/webm;base64,aGVsbG8=', voice: true },
      { name: 'photo.png', type: 'image/png', dataUri: 'data:image/png;base64,aGVsbG8=' },
    ];
    const body = { text: 'slow: transcript', attachments, clientMessageId: randomUUID(), deliveryDeadline: fixture.clock.now() + 300_000 };
    fixture.clock.advance(299_999);
    const first = await (await send(id, body)).json();
    expect(await (await send(id, body)).json()).toEqual(first);
    expect((await history(id))[0]).toMatchObject({ attachments, clientMessageId: body.clientMessageId });
  });

  it('requires authentication even for receipt replay, and does not reserve keys on permanent refusal', async () => {
    const id = await chat();
    const body = { text: 'slow: owner', clientMessageId: randomUUID() };
    const invalid = await send(id, body, { [CLIENT_HEADER]: 'pwa', [LOCAL_CONNECTION_HEADER]: 'unknown' });
    expect(invalid.status).toBe(409);
    expect(await history(id)).toEqual([]);
    const accepted = await send(id, body);
    expect(accepted.status).toBe(202);
    expect((await send(id, body, { Authorization: 'Bearer invalid' })).status).toBe(401);
    const other = await chat();
    expect((await send(other, body)).status).toBe(202); // Chat-scoped identity.
  });

  it('does not extend keyed replay to queue edits or accept deadlines without a key', async () => {
    const id = await chat();
    expect((await send(id, { text: 'bad', deliveryDeadline: fixture.clock.now() })).status).toBe(400);
    expect((await send(id, { text: 'bad', clientMessageId: 'not-a-uuid' })).status).toBe(400);
    const response = await fixture.app.request(`/v1/chats/${id}/queue`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'bad', clientMessageId: randomUUID() }),
    });
    expect(response.status).toBe(400);
  });
});
