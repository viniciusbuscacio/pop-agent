// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { LocalMachineAccessDTO, StreamEvent } from '@pop-agent/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeChatTarget, readChatTarget } from '../services/chat-local-target';
import { eventStream } from '../services/events';
import { localAccessService } from '../services/local-access';
import { ChatTarget } from './chat-target';

vi.mock('../services/chat-local-target', () => ({ changeChatTarget: vi.fn(), readChatTarget: vi.fn() }));
vi.mock('../services/local-access', () => ({ localAccessService: { machines: vi.fn() } }));
vi.mock('../services/events', () => ({ eventStream: { subscribe: vi.fn(), onResume: () => () => undefined } }));

const laptop: LocalMachineAccessDTO = { machineId: 'laptop', hostname: 'My laptop', enabled: true, connected: false,
  platform: 'linux', arch: 'amd64', clientVersion: '1' };
const retired = { ...laptop, hostname: 'Retired', machineId: 'retired', enabled: false };
let notify: (event: StreamEvent) => void;
const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Computer for this chat' });
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { finish, promise };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(eventStream.subscribe).mockImplementation(listener => { notify = listener; return () => undefined; });
  vi.mocked(readChatTarget).mockResolvedValue({ machineId: null });
  vi.mocked(localAccessService.machines).mockResolvedValue({ machines: [laptop, retired] });
});
afterEach(cleanup);

describe('ChatTarget', () => {
  it('only offers authorized machines, allows offline selection and explicitly returns to server only', async () => {
    vi.mocked(changeChatTarget).mockImplementation(async (_chat, machineId) => ({ machineId }));
    render(<ChatTarget chatId="c" />);
    expect(picker().disabled).toBe(true);
    await screen.findByRole('option', { name: 'My laptop (offline)' });
    expect(picker().value).toBe('');
    expect(screen.queryByRole('option', { name: 'Retired' })).toBeNull();
    expect(changeChatTarget).not.toHaveBeenCalled();
    fireEvent.change(picker(), { target: { value: 'laptop' } });
    expect(picker().disabled).toBe(true);
    await waitFor(() => expect(picker().value).toBe('laptop'));
    fireEvent.change(picker(), { target: { value: '' } });
    await waitFor(() => expect(picker().disabled).toBe(false));
    expect(vi.mocked(changeChatTarget).mock.calls).toEqual([['c', 'laptop'], ['c', null]]);
  });

  it('keeps a removed or revoked target visible without silently writing a fallback', async () => {
    vi.mocked(readChatTarget).mockResolvedValue({ machineId: 'retired' });
    render(<ChatTarget chatId="c" />);
    const revoked = await screen.findByRole<HTMLOptionElement>('option', { name: 'Retired (access revoked)' });
    expect(revoked.disabled).toBe(true); expect(picker().value).toBe('retired');
    vi.mocked(localAccessService.machines).mockResolvedValue({ machines: [laptop] });
    act(() => notify({ kind: 'local-machines-changed' }));
    await screen.findByRole('option', { name: 'Selected computer (access revoked)' });
    expect(picker().value).toBe('retired');
    expect(changeChatTarget).not.toHaveBeenCalled();
  });

  it('disables an unverified selector, hides raw errors, and reconciles an ambiguous save', async () => {
    vi.mocked(readChatTarget).mockRejectedValueOnce(new Error('private-load'));
    render(<ChatTarget chatId="c" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not verify/);
    expect(picker().disabled).toBe(true);
    fireEvent(window, new Event('focus'));
    await screen.findByRole('option', { name: 'Server only' });
    vi.mocked(changeChatTarget).mockRejectedValue(new Error('private-save'));
    vi.mocked(readChatTarget).mockResolvedValue({ machineId: 'laptop' });
    fireEvent.change(picker(), { target: { value: 'laptop' } });
    await waitFor(() => expect(picker().value).toBe('laptop'));
    expect(screen.getByRole('alert').textContent).toMatch(/Could not confirm/);
    expect(screen.queryByText(/private-/)).toBeNull();
  });

  it('ignores refreshes superseded by a write and completions from the previous chat', async () => {
    const stale = pending<{ machineId: string | null }>();
    const write = pending<{ machineId: string | null }>();
    vi.mocked(changeChatTarget).mockReturnValue(write.promise);
    const view = render(<ChatTarget chatId="a" />);
    await screen.findByRole('option', { name: 'Server only' });
    vi.mocked(readChatTarget).mockReturnValueOnce(stale.promise);
    fireEvent(window, new Event('focus'));
    fireEvent.change(picker(), { target: { value: 'laptop' } });
    await act(async () => stale.finish({ machineId: 'retired' }));
    expect(picker().value).toBe(''); expect(picker().disabled).toBe(true);
    view.rerender(<ChatTarget chatId="b" />);
    await screen.findByRole('option', { name: 'Server only' });
    await act(async () => write.finish({ machineId: 'laptop' }));
    expect(picker().value).toBe(''); expect(picker().disabled).toBe(false);
    expect(changeChatTarget).toHaveBeenCalledWith('a', 'laptop');
  });
});
