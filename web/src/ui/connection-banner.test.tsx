// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const health = vi.hoisted(() => {
  let state = { kind: 'ok' };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    checkNow: vi.fn(),
    set(kind: string) {
      state = { kind };
      for (const listener of listeners) listener();
    },
  };
});
vi.mock('../services/health', () => ({ healthMonitor: health }));

import { ConnectionBanner } from './connection-banner';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  health.set('ok');
  vi.clearAllMocks();
  vi.useRealTimers();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('ConnectionBanner', () => {
  it.each(['offline', 'device-offline'])('delays %s until exactly five observed minutes', (kind) => {
    health.set(kind);
    render(<ConnectionBanner />);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    advance(299_999);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    advance(1);
    expect(screen.getByTestId('connection-banner').getAttribute('data-state')).toBe(kind);
    act(() => health.set('ok'));
    expect(screen.getByTestId('connection-banner').getAttribute('data-state')).toBe('recovered');
    advance(3_000);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
  });

  it('never announces recovery for a short outage and resets the delay', () => {
    render(<ConnectionBanner />);
    act(() => health.set('offline'));
    advance(299_999);
    act(() => health.set('ok'));
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    advance(300_000);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    act(() => health.set('offline'));
    advance(299_999);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    advance(1);
    fireEvent.click(screen.getByTestId('connection-retry'));
    expect(health.checkNow).toHaveBeenCalledOnce();
  });

  it('keeps timing a continuous outage when its diagnosis changes', () => {
    render(<ConnectionBanner />);
    act(() => health.set('offline'));
    advance(150_000);
    act(() => health.set('device-offline'));
    advance(150_000);
    expect(screen.getByTestId('connection-banner').getAttribute('data-state')).toBe('device-offline');
    act(() => health.set('degraded'));
    expect(screen.getByTestId('connection-banner').getAttribute('data-state')).toBe('recovered');
    act(() => health.set('offline'));
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    advance(1_000);
    act(() => health.set('ok'));
    expect(screen.queryByTestId('connection-banner')).toBeNull();
  });

  it('cancels the pending announcement on unmount', () => {
    health.set('offline');
    const view = render(<ConnectionBanner />);
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
