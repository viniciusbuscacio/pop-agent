// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiRequest: (path: string, init?: unknown) => request(path, init) as Promise<unknown>,
}));

import { ApiError } from './api';
import { RECONNECT_WINDOW_MS, voiceCallService } from './voice-call';

const CHAT = 'chat-AAAAAAAAAAA';

class FakePeer {
  connectionState = 'new';
  onconnectionstatechange: (() => void) | null = null;
  ontrack: unknown = null;
  localDescription: { sdp: string } | undefined;
  closed = false;
  constructor() { peers.push(this); }
  addTrack(): void { /* audio only */ }
  createOffer(): Promise<{ sdp: string }> { return Promise.resolve({ sdp: 'v=0 offer' }); }
  setLocalDescription(offer: { sdp: string }): Promise<void> { this.localDescription = offer; return Promise.resolve(); }
  setRemoteDescription(): Promise<void> { return Promise.resolve(); }
  getStats(): Promise<Map<string, unknown>> { return Promise.resolve(new Map()); }
  close(): void { this.closed = true; }
  become(state: string): void { this.connectionState = state; this.onconnectionstatechange?.(); }
}

let peers: FakePeer[];
let stops: number;
let ended: ReturnType<typeof vi.fn>;
let reconnecting: ReturnType<typeof vi.fn>;
let reconnected: ReturnType<typeof vi.fn>;

function posts(): { resume?: string }[] {
  return request.mock.calls.filter(([path, init]) => path === '/voice/calls' && (init as { method?: string }).method === 'POST').map(([, init]) => (init as { body: { resume?: string } }).body);
}

let opened: { close(): void }[] = [];

async function open() {
  const connection = await voiceCallService.connect(CHAT, ended, () => undefined, { onReconnecting: reconnecting, onReconnected: reconnected });
  opened.push(connection);
  peers[0]!.become('connected');
  return connection;
}

beforeEach(() => {
  peers = [];
  stops = 0;
  ended = vi.fn();
  reconnecting = vi.fn();
  reconnected = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: () => { stops += 1; } }], getAudioTracks: () => [] }) } });
  request.mockReset().mockImplementation((_path: string, init: { method?: string; body?: { resume?: string } }) =>
    init.method === 'DELETE'
      ? Promise.resolve({ ended: true })
      : Promise.resolve({ call: { id: init.body?.resume ?? 'call-1', chatId: CHAT, startedAt: '', endsAt: '' }, sdp: 'v=0 answer' }));
});
afterEach(() => {
  // A call left open would keep listening to the page for the next test.
  for (const connection of opened) connection.close();
  opened = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('voiceCallService.connect', () => {
  it('lets a short drop come back by itself', async () => {
    await open();
    peers[0]!.become('disconnected');
    await vi.advanceTimersByTimeAsync(5_000);
    peers[0]!.become('connected');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reconnecting).not.toHaveBeenCalled();
    expect(peers).toHaveLength(1);
  });

  it('makes the connection again for the same call, keeping the microphone', async () => {
    const connection = await open();
    peers[0]!.become('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(reconnecting).toHaveBeenCalledTimes(1);
    expect(peers[0]!.closed).toBe(true);
    expect(peers).toHaveLength(2);
    expect(posts()[1]).toMatchObject({ resume: 'call-1' });
    expect(reconnected).not.toHaveBeenCalled();

    peers[1]!.become('connected');
    expect(reconnected).toHaveBeenCalledWith(expect.objectContaining({ id: 'call-1' }));
    expect(stops).toBe(0);
    expect(ended).not.toHaveBeenCalled();
    connection.close();
    expect(stops).toBe(1);
  });

  it('keeps trying while the server is out of reach, and gives up after a minute', async () => {
    await open();
    request.mockRejectedValue(new ApiError('server_unreachable', 'offline', 0));
    peers[0]!.become('failed');
    expect(reconnecting).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RECONNECT_WINDOW_MS - 5_000);
    expect(ended).not.toHaveBeenCalled();
    expect(posts().length).toBeGreaterThan(5);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(stops).toBe(1);
    const attempts = posts().length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(posts()).toHaveLength(attempts);
  });

  it('comes back when the network does', async () => {
    await open();
    request.mockRejectedValueOnce(new ApiError('server_unreachable', 'offline', 0));
    peers[0]!.become('failed');
    await vi.advanceTimersByTimeAsync(3_000);
    peers.at(-1)!.become('connected');
    expect(reconnected).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ended).not.toHaveBeenCalled();
  });

  it('tries again when the server answered but audio never flowed', async () => {
    await open();
    peers[0]!.become('failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(peers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(13_000);
    expect(peers[1]!.closed).toBe(true);
    expect(peers).toHaveLength(3);
    expect(ended).not.toHaveBeenCalled();
  });

  it('ends at once when the server says the call is over', async () => {
    await open();
    request.mockRejectedValue(new ApiError('voice_call_ended', 'That call has ended.', 409));
    peers[0]!.become('failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(posts()).toHaveLength(2);
  });

  it('asks for the screen to stay on again whenever the system took that back', async () => {
    let requests = 0;
    const locks: { release: ReturnType<typeof vi.fn>; released?: () => void }[] = [];
    (navigator as unknown as { wakeLock: unknown }).wakeLock = {
      request: () => {
        requests += 1;
        const lock: (typeof locks)[number] & { addEventListener(type: string, listener: () => void): void } = {
          release: vi.fn(() => Promise.resolve()),
          addEventListener: (_type, listener) => { lock.released = listener; },
        };
        locks.push(lock);
        return Promise.resolve(lock);
      },
    };
    const connection = await open();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(1);

    // Coming back to the app with the lock still held asks for nothing.
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(1);

    // The system released it: it is asked for again.
    locks[0]!.released?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(2);

    connection.close();
    expect(locks[1]!.release).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toBe(2);
  });

  it('asks the browser to hold a second of audio and tells the server, where it can', async () => {
    await open();
    expect(posts()[0]).not.toHaveProperty('playoutDelayMs');

    vi.stubGlobal('RTCRtpReceiver', class { jitterBufferTarget = null; static { Object.defineProperty(this.prototype, 'jitterBufferTarget', { value: null, writable: true }); } });
    request.mockClear();
    opened.push(await voiceCallService.connect(CHAT, ended));
    expect(posts()[0]).toMatchObject({ playoutDelayMs: 1_000 });
    const receiver = { jitterBufferTarget: null as number | null };
    (peers.at(-1)!.ontrack as (event: unknown) => void)({ receiver, streams: [new MediaStream()], track: {} });
    expect(receiver.jitterBufferTarget).toBe(1_000);
  });

  it('stops reconnecting when the owner hangs up', async () => {
    const connection = await open();
    request.mockRejectedValue(new ApiError('server_unreachable', 'offline', 0));
    peers[0]!.become('failed');
    connection.close();
    const attempts = posts().length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(posts()).toHaveLength(attempts);
    expect(ended).not.toHaveBeenCalled();
  });
});
