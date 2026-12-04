import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../services/api';
import { VoiceCallDeviceError } from '../services/voice-call';
import { useNotificationsStore } from './notifications';
import { useVoiceCallStore } from './voice-call';

const state = vi.fn();
const connect = vi.fn();
const end = vi.fn();
const silence = vi.fn();
const listen = vi.fn();
const sounds = { ring: vi.fn(), stopRing: vi.fn(), connected: vi.fn(), ended: vi.fn() };
vi.mock('../services/call-sounds', () => ({ callSounds: { ring: () => { sounds.ring(); return sounds.stopRing; }, connected: () => sounds.connected(), ended: () => sounds.ended() } }));

vi.mock('../services/voice-call', async (original) => ({
  ...(await original<typeof import('../services/voice-call')>()),
  voiceCallService: {
    state: () => state() as Promise<unknown>,
    connect: (chatId: string, onEnded: () => void, onSpeaking: (speaking: boolean) => void, reconnect: unknown) => connect(chatId, onEnded, onSpeaking, reconnect) as Promise<unknown>,
    silence: (chatId: string) => silence(chatId) as Promise<unknown>,
    listen: (callId: string) => listen(callId) as Promise<unknown>,
    end: (callId: string) => end(callId) as Promise<unknown>,
  },
}));

const CHAT = 'chat-AAAAAAAAAAA';
let setMuted: ReturnType<typeof vi.fn>;
let close: ReturnType<typeof vi.fn>;
let ended: () => void;
let speakingChanged: (speaking: boolean) => void;
let reconnect: { onReconnecting(): void; onReconnected(call: { id: string }): void };

function toast(): string | undefined {
  return useNotificationsStore.getState().toast?.message;
}

beforeEach(async () => {
  await useVoiceCallStore.getState().hangUp();
  useVoiceCallStore.setState({ available: false });
  for (const sound of Object.values(sounds)) sound.mockClear();
  useNotificationsStore.setState({ toast: undefined });
  setMuted = vi.fn();
  close = vi.fn();
  state.mockReset().mockResolvedValue({ available: true, call: null });
  end.mockReset().mockResolvedValue(undefined);
  silence.mockReset().mockResolvedValue(undefined);
  listen.mockReset().mockResolvedValue(undefined);
  connect.mockReset().mockImplementation((_chatId: string, onEnded: () => void, onSpeaking: (speaking: boolean) => void, handlers: typeof reconnect) => {
    reconnect = handlers;
    ended = onEnded;
    speakingChanged = onSpeaking;
    return Promise.resolve({ call: { id: 'call-1', chatId: CHAT, startedAt: '', endsAt: '' }, setMuted, close });
  });
});

describe('voice call store', () => {
  it('learns availability from the server and keeps the last answer when offline', async () => {
    await useVoiceCallStore.getState().refresh();
    expect(useVoiceCallStore.getState().available).toBe(true);
    state.mockRejectedValue(new Error('offline'));
    await useVoiceCallStore.getState().refresh();
    expect(useVoiceCallStore.getState().available).toBe(true);
  });

  it('goes from connecting to active on the chat that started it', async () => {
    const starting = useVoiceCallStore.getState().start(CHAT);
    expect(useVoiceCallStore.getState()).toMatchObject({ status: 'connecting', chatId: CHAT });
    await starting;
    expect(useVoiceCallStore.getState()).toMatchObject({ status: 'active', chatId: CHAT, callId: 'call-1', muted: false });
    expect(useVoiceCallStore.getState().startedAt).toBeTypeOf('number');
  });

  it('rings while connecting, chimes when it connects and when it ends', async () => {
    const starting = useVoiceCallStore.getState().start(CHAT);
    expect(sounds.ring).toHaveBeenCalledTimes(1);
    expect(sounds.stopRing).not.toHaveBeenCalled();
    await starting;
    expect(sounds.stopRing).toHaveBeenCalledTimes(1);
    expect(sounds.connected).toHaveBeenCalledTimes(1);
    expect(sounds.ended).not.toHaveBeenCalled();
    await useVoiceCallStore.getState().hangUp();
    expect(sounds.ended).toHaveBeenCalledTimes(1);
    // Nothing to hang up: no sound.
    await useVoiceCallStore.getState().hangUp();
    expect(sounds.ended).toHaveBeenCalledTimes(1);
  });

  it('stops ringing and sounds the end when the call is cancelled, refused or lost', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    connect.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const cancelled = useVoiceCallStore.getState().start(CHAT);
    await useVoiceCallStore.getState().hangUp();
    expect([sounds.stopRing.mock.calls.length, sounds.ended.mock.calls.length, sounds.connected.mock.calls.length]).toEqual([1, 1, 0]);
    resolve({ call: { id: 'call-late', chatId: CHAT, startedAt: '', endsAt: '' }, setMuted, close });
    await cancelled;
    expect(sounds.connected).not.toHaveBeenCalled();

    connect.mockRejectedValueOnce(new VoiceCallDeviceError('mic_denied'));
    await useVoiceCallStore.getState().start(CHAT);
    expect([sounds.stopRing.mock.calls.length, sounds.ended.mock.calls.length]).toEqual([2, 2]);

    await useVoiceCallStore.getState().start(CHAT);
    ended();
    expect(sounds.ended).toHaveBeenCalledTimes(3);
  });

  it('never opens a second call on top of the first', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    await useVoiceCallStore.getState().start('chat-BBBBBBBBBBB');
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('mutes and unmutes the microphone only while active', async () => {
    useVoiceCallStore.getState().toggleMuted();
    expect(useVoiceCallStore.getState().muted).toBe(false);
    await useVoiceCallStore.getState().start(CHAT);
    useVoiceCallStore.getState().toggleMuted();
    expect(setMuted).toHaveBeenLastCalledWith(true);
    expect(useVoiceCallStore.getState().muted).toBe(true);
    useVoiceCallStore.getState().toggleMuted();
    expect(setMuted).toHaveBeenLastCalledWith(false);
  });

  it('shows the microphone the server closed, and Unmute asks the call to listen', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    expect(useVoiceCallStore.getState().listening).toBe(true);
    useVoiceCallStore.getState().microphoneChanged('call-other', false);
    expect(useVoiceCallStore.getState().listening).toBe(true);
    useVoiceCallStore.getState().microphoneChanged('call-1', false);
    expect(useVoiceCallStore.getState().listening).toBe(false);

    useVoiceCallStore.getState().toggleMuted();
    expect(listen).toHaveBeenCalledWith('call-1');
    expect(setMuted).toHaveBeenLastCalledWith(false);
    // Shown as open at once, and nothing was cancelled.
    expect(useVoiceCallStore.getState()).toMatchObject({ muted: false, listening: true });
    expect(silence).not.toHaveBeenCalled();
  });

  it('opens by itself when the answer ends, but never undoes a mute the owner chose', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    useVoiceCallStore.getState().microphoneChanged('call-1', false);
    useVoiceCallStore.getState().microphoneChanged('call-1', true);
    expect(useVoiceCallStore.getState()).toMatchObject({ muted: false, listening: true });

    useVoiceCallStore.getState().toggleMuted();
    useVoiceCallStore.getState().microphoneChanged('call-1', false);
    useVoiceCallStore.getState().microphoneChanged('call-1', true);
    expect(useVoiceCallStore.getState().muted).toBe(true);
    // With the server already listening, unmuting is local.
    useVoiceCallStore.getState().toggleMuted();
    expect(useVoiceCallStore.getState().muted).toBe(false);
    expect(listen).not.toHaveBeenCalled();
  });

  it('keeps the call when the request to listen cannot reach the server', async () => {
    listen.mockRejectedValue(new Error('offline'));
    await useVoiceCallStore.getState().start(CHAT);
    useVoiceCallStore.getState().microphoneChanged('call-1', false);
    useVoiceCallStore.getState().toggleMuted();
    await Promise.resolve();
    expect(useVoiceCallStore.getState().status).toBe('active');
  });

  it('follows whether the voice is audible, and Stop silences it through the chat', async () => {
    await useVoiceCallStore.getState().silence();
    expect(silence).not.toHaveBeenCalled();

    await useVoiceCallStore.getState().start(CHAT);
    speakingChanged(true);
    expect(useVoiceCallStore.getState().speaking).toBe(true);
    await useVoiceCallStore.getState().silence();
    expect(silence).toHaveBeenCalledWith(CHAT);
    expect(useVoiceCallStore.getState().speaking).toBe(false);

    // Offline: nothing breaks, and the call stays up.
    silence.mockRejectedValue(new Error('offline'));
    await useVoiceCallStore.getState().silence();
    expect(useVoiceCallStore.getState().status).toBe('active');

    await useVoiceCallStore.getState().hangUp();
    expect(useVoiceCallStore.getState().speaking).toBe(false);
  });

  it('hangs up here first and then on the server, even if the server is unreachable', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    end.mockRejectedValue(new Error('offline'));
    await useVoiceCallStore.getState().hangUp();
    expect(close).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith('call-1');
    expect(useVoiceCallStore.getState()).toMatchObject({ status: 'idle', chatId: undefined, callId: undefined });
  });

  it('shows a dropped connection as reconnecting and comes back to the call', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    const startedAt = useVoiceCallStore.getState().startedAt;
    speakingChanged(true);
    reconnect.onReconnecting();
    expect(useVoiceCallStore.getState()).toMatchObject({ status: 'reconnecting', chatId: CHAT, speaking: false, startedAt });
    expect(sounds.ended).not.toHaveBeenCalled();

    sounds.connected.mockClear();
    reconnect.onReconnected({ id: 'call-2' });
    expect(useVoiceCallStore.getState()).toMatchObject({ status: 'active', callId: 'call-2', startedAt });
    expect(sounds.connected).toHaveBeenCalledTimes(1);

    // Hanging up while reconnecting ends it like any other call.
    reconnect.onReconnecting();
    await useVoiceCallStore.getState().hangUp();
    expect(useVoiceCallStore.getState().status).toBe('idle');
    expect(end).toHaveBeenCalledWith('call-2');
    reconnect.onReconnected({ id: 'call-3' });
    expect(useVoiceCallStore.getState().status).toBe('idle');
  });

  it('returns to idle and says so when the connection is lost', async () => {
    await useVoiceCallStore.getState().start(CHAT);
    ended();
    expect(useVoiceCallStore.getState().status).toBe('idle');
    expect(toast()).toBe('Call ended. Anything already accepted continues in the chat.');
    // Nothing left to end on the server from here.
    await useVoiceCallStore.getState().hangUp();
    expect(end).not.toHaveBeenCalled();
  });

  it('closes a call that finishes connecting after it was cancelled', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    connect.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const starting = useVoiceCallStore.getState().start(CHAT);
    await useVoiceCallStore.getState().hangUp();
    expect(useVoiceCallStore.getState().status).toBe('idle');

    resolve({ call: { id: 'call-late', chatId: CHAT, startedAt: '', endsAt: '' }, setMuted, close });
    await starting;
    expect(useVoiceCallStore.getState().status).toBe('idle');
    expect(close).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith('call-late');
  });

  it('stays quiet when a cancelled attempt fails afterwards', async () => {
    let reject: (error: unknown) => void = () => undefined;
    connect.mockImplementation(() => new Promise((_done, fail) => { reject = fail; }));
    const starting = useVoiceCallStore.getState().start(CHAT);
    await useVoiceCallStore.getState().hangUp();
    reject(new VoiceCallDeviceError('mic_denied'));
    await starting;
    expect(toast()).toBeUndefined();
  });

  it('explains a refused microphone', async () => {
    connect.mockRejectedValue(new VoiceCallDeviceError('mic_denied'));
    await useVoiceCallStore.getState().start(CHAT);
    expect(useVoiceCallStore.getState().status).toBe('idle');
    expect(toast()).toBe('The microphone was not allowed. Allow it for this site and try again.');
  });

  it('shows the server refusal as written and hides the control when calls are not allowed', async () => {
    useVoiceCallStore.setState({ available: true });
    connect.mockRejectedValue(new ApiError('voice_calls_not_allowed', 'Allow "Voice calls" in Settings.', 403));
    await useVoiceCallStore.getState().start(CHAT);
    expect(toast()).toBe('Allow "Voice calls" in Settings.');
    expect(useVoiceCallStore.getState().available).toBe(false);
  });

  it('keeps the control when the refusal is only that a call is already up', async () => {
    useVoiceCallStore.setState({ available: true });
    connect.mockRejectedValue(new ApiError('voice_call_active', 'A voice call is already in progress.', 409));
    await useVoiceCallStore.getState().start(CHAT);
    expect(toast()).toBe('A voice call is already in progress.');
    expect(useVoiceCallStore.getState().available).toBe(true);
  });

  it('falls back to a plain sentence when the server cannot be reached', async () => {
    connect.mockRejectedValue(new ApiError('server_unreachable', 'reconnecting', 0));
    await useVoiceCallStore.getState().start(CHAT);
    expect(toast()).toBe('The call could not be started.');
  });
});
