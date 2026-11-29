// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNotificationsStore } from '../store/notifications';

const health = vi.hoisted(() => {
  let state: { kind: string } = { kind: 'ok' };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(kind: string) {
      state = { kind };
      for (const listener of listeners) listener();
    },
  };
});

vi.mock('../services/health', () => ({
  healthMonitor: {
    getState: health.getState,
    subscribe: health.subscribe,
  },
}));

import { ServerAvailabilityGate } from './server-availability-gate';

afterEach(() => {
  cleanup();
  health.set('ok');
});

describe('ServerAvailabilityGate', () => {
  it('keeps setup retry controls usable during an outage', () => {
    health.set('offline');
    render(<ServerAvailabilityGate bypass><button type="button">Try again</button></ServerAvailabilityGate>);
    expect(screen.getByTestId('server-availability-gate').hasAttribute('inert')).toBe(false);
  });

  it('says "Server offline" when a blocked control is tapped, but not for local ones', () => {
    const notify = vi.fn<(message: string) => void>();
    useNotificationsStore.setState({ notify });
    render(
      <ServerAvailabilityGate>
        <div data-testid="surface">
          <button type="button">Server action</button>
          <button type="button" data-offline-local="true">Send</button>
        </div>
      </ServerAvailabilityGate>,
    );
    fireEvent.click(screen.getByTestId('surface'));
    expect(notify).not.toHaveBeenCalled();

    act(() => health.set('offline'));
    fireEvent.click(screen.getByText('Send'));
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('surface'));
    fireEvent.click(screen.getByTestId('surface'));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Server offline');
  });

  it('keeps loaded content visible but inert until the server reconnects', () => {
    render(
      <ServerAvailabilityGate>
        <button type="button">Server action</button>
      </ServerAvailabilityGate>,
    );
    const gate = screen.getByTestId('server-availability-gate');
    expect(gate.hasAttribute('inert')).toBe(false);

    act(() => health.set('offline'));
    expect(gate.hasAttribute('inert')).toBe(true);
    expect(gate.getAttribute('data-server-unavailable')).toBe('true');
    expect(screen.getByRole('button', { hidden: true }).textContent).toBe('Server action');

    act(() => health.set('ok'));
    expect(gate.hasAttribute('inert')).toBe(false);
    expect(gate.getAttribute('data-server-unavailable')).toBe('false');
  });
});


describe('local offline exceptions', () => {
  it.each(['offline', 'device-offline'])('allows only explicitly marked controls during %s', (kind) => {
    health.set(kind);
    const local = vi.fn();
    const remote = vi.fn();
    render(
      <ServerAvailabilityGate>
        <section>
          <button onClick={remote}>Remote setting</button>
          <div data-offline-local="true">
            <button onClick={remote}>Unmarked model action</button>
            <textarea aria-label="Draft" data-offline-local="true" />
            <button data-offline-local="true" onClick={local}><span>Local send</span></button>
            <button disabled data-offline-local="true">Locked local</button>
          </div>
        </section>
      </ServerAvailabilityGate>,
    );
    const draft = screen.getByRole('textbox');
    expect(draft.closest('[inert]')).toBeNull();
    draft.focus();
    expect(document.activeElement).toBe(draft);
    fireEvent.change(draft, { target: { value: 'Offline draft' } });
    expect((draft as HTMLTextAreaElement).value).toBe('Offline draft');
    fireEvent.click(screen.getByText('Local send'));
    expect(local).toHaveBeenCalledOnce();
    for (const label of ['Remote setting', 'Unmarked model action']) {
      const button = screen.getByText(label);
      expect(button.closest('[inert]')).not.toBeNull();
      fireEvent.click(button);
    }
    expect(remote).not.toHaveBeenCalled();
    expect((screen.getByText('Locked local') as HTMLButtonElement).disabled).toBe(true);
    act(() => health.set('ok'));
    expect(screen.getByText('Remote setting').closest('[inert]')).toBeNull();
    fireEvent.click(screen.getByText('Remote setting'));
    expect(remote).toHaveBeenCalledOnce();
  });

  it('updates inert branches when controls mount or lose their marker offline', async () => {
    health.set('offline');
    const view = render(<ServerAvailabilityGate><button>Remote</button></ServerAvailabilityGate>);
    expect(screen.getByTestId('server-availability-gate').hasAttribute('inert')).toBe(true);
    view.rerender(<ServerAvailabilityGate><button>Remote</button><textarea aria-label="Draft" data-offline-local="true" /></ServerAvailabilityGate>);
    await waitFor(() => expect(screen.getByRole('textbox').closest('[inert]')).toBeNull());
    expect(screen.getByText('Remote').closest('[inert]')).not.toBeNull();
    view.rerender(<ServerAvailabilityGate><button>Remote</button><textarea aria-label="Draft" /></ServerAvailabilityGate>);
    await waitFor(() => expect(screen.getByTestId('server-availability-gate').hasAttribute('inert')).toBe(true));
  });

  it('preserves independently inert branches after recovery', () => {
    health.set('offline');
    render(<ServerAvailabilityGate><div inert><textarea aria-label="Locked draft" data-offline-local="true" /></div><button>Remote</button></ServerAvailabilityGate>);
    const draft = screen.getByRole('textbox', { hidden: true });
    expect(draft.closest('[inert]')).not.toBeNull();
    act(() => health.set('ok'));
    expect(draft.closest('[inert]')).not.toBeNull();
    expect(screen.getByText('Remote').closest('[inert]')).toBeNull();
  });
});
