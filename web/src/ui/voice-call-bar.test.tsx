// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceCallStore } from '../store/voice-call';
import { VoiceCallBar } from './voice-call-bar';

const CHAT = 'chat-AAAAAAAAAAA';
const hangUp = vi.fn(() => Promise.resolve());
const toggleMuted = vi.fn();

function show(chatId = CHAT) {
  return render(<MemoryRouter><VoiceCallBar chatId={chatId} /></MemoryRouter>);
}

beforeEach(() => {
  hangUp.mockClear();
  toggleMuted.mockClear();
  useVoiceCallStore.setState({ status: 'idle', chatId: undefined, callId: undefined, muted: false, listening: true, speaking: false, startedAt: undefined, hangUp, toggleMuted });
});
afterEach(cleanup);

describe('VoiceCallBar', () => {
  it('shows nothing when there is no call', () => {
    show();
    expect(screen.queryByTestId('voice-call-bar')).toBeNull();
  });

  it('lets a call that is still connecting be cancelled, but not muted', async () => {
    useVoiceCallStore.setState({ status: 'connecting', chatId: CHAT });
    show();
    expect(screen.getByTestId('voice-call-status').textContent).toBe('Starting the call…');
    expect(screen.queryByTestId('voice-call-mute')).toBeNull();
    await userEvent.click(screen.getByTestId('voice-call-end'));
    expect(hangUp).toHaveBeenCalledTimes(1);
  });

  it('says it is reconnecting, and can still be ended', async () => {
    useVoiceCallStore.setState({ status: 'reconnecting', chatId: CHAT, callId: 'call-1', startedAt: Date.now() });
    show();
    expect(screen.getByTestId('voice-call-status').textContent).toBe('Reconnecting…');
    expect(screen.queryByTestId('voice-call-mute')).toBeNull();
    await userEvent.click(screen.getByTestId('voice-call-end'));
    expect(hangUp).toHaveBeenCalledTimes(1);
  });

  it('shows the elapsed time and the mute state of an active call', async () => {
    useVoiceCallStore.setState({ status: 'active', chatId: CHAT, callId: 'call-1', startedAt: Date.now() - 75_000 });
    show();
    expect(screen.getByTestId('voice-call-status').textContent).toBe('On a call');
    const live = screen.getByTestId('voice-call-live');
    expect(live.className).toContain('call-live');
    expect(live.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('voice-call-elapsed').textContent).toContain('1:15');
    const mute = screen.getByTestId('voice-call-mute');
    expect(mute.textContent).toBe('Mute');
    expect(mute.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(mute);
    expect(toggleMuted).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('voice-call-chat')).toBeNull();
  });

  it('offers to unmute while the call is answering, without saying more', async () => {
    useVoiceCallStore.setState({ status: 'active', chatId: CHAT, callId: 'call-1', startedAt: Date.now(), listening: false });
    show();
    expect(screen.getByTestId('voice-call-status').textContent).toBe('On a call');
    const mute = screen.getByTestId('voice-call-mute');
    expect(mute.textContent).toBe('Unmute');
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(mute);
    expect(toggleMuted).toHaveBeenCalledTimes(1);
  });

  it('says muted and offers to unmute', () => {
    useVoiceCallStore.setState({ status: 'active', chatId: CHAT, callId: 'call-1', startedAt: Date.now(), muted: true });
    show();
    expect(screen.getByTestId('voice-call-status').textContent).toBe('On a call · muted');
    expect(screen.getByTestId('voice-call-mute').textContent).toBe('Unmute');
  });

  it('stays visible on another chat, with the way back and the way out', () => {
    useVoiceCallStore.setState({ status: 'active', chatId: CHAT, callId: 'call-1', startedAt: Date.now() });
    show('chat-BBBBBBBBBBB');
    expect(screen.getByTestId('voice-call-chat').getAttribute('href')).toBe(`/chat/${CHAT}`);
    expect(screen.getByTestId('voice-call-end')).toBeTruthy();
  });
});
