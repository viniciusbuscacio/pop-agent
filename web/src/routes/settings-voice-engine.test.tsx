// @vitest-environment happy-dom
import { settingsResources } from '../services/settings-resources';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsDTO } from '@pop-agent/shared';
import { SettingsPage } from './settings-page';

const read = vi.fn();
const update = vi.fn();
const providers = vi.fn();

vi.mock('../services/pwa-update', () => ({
  applyUpdate: vi.fn(),
  checkForUpdateNow: vi.fn(),
}));

vi.mock('../services/settings', () => ({
  settingsService: {
    read: () => read() as Promise<SettingsDTO>,
    update: (patch: Partial<SettingsDTO>) => update(patch) as Promise<SettingsDTO>,
  },
}));

vi.mock('../services/providers', async (original) => ({
  ...(await original<typeof import('../services/providers')>()),
  providersService: { list: () => providers() as Promise<unknown> },
}));

vi.mock('../services/voice', () => ({
  voiceService: { models: () => Promise.resolve({ models: [], selected: 'base' }), select: vi.fn() },
}));

const SETTINGS: SettingsDTO = {
  language: 'en',
  defaultProvider: 'openai-codex',
  defaultModel: 'test',
  customInstructions: '',
  voiceModel: 'base',
  voiceCleanup: false,
  voiceCleanupModel: '',
  voiceEngine: 'local',
  voiceCloudModel: 'gpt-transcribe',
  autoSkillsEnabled: false,
  piUpdatePolicy: 'recommended',
};

function openai(configured: boolean, transcriptionAllowed = true) {
  return { providers: [{ id: 'openai', name: 'OpenAI', authType: 'api-key', configured, defaultModel: 'm', serviceModel: 'm', allowCustomModel: true, order: 0, enabled: false, transcriptionAllowed }] };
}

beforeEach(() => {
  settingsResources.clear();
  window.history.replaceState({}, '', '/settings?section=audio');
  read.mockReset().mockResolvedValue(SETTINGS);
  providers.mockReset().mockResolvedValue(openai(true));
  update.mockReset().mockImplementation((patch: Partial<SettingsDTO>) =>
    Promise.resolve({ ...SETTINGS, ...patch }),
  );
});

afterEach(cleanup);

describe('Settings voice engine', () => {
  it('starts on the server and says audio stays there', async () => {
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    const select = await screen.findByTestId('voice-engine') as HTMLSelectElement;
    expect(select.value).toBe('local');
    expect(screen.getByText(/never leave your server/)).toBeTruthy();
    expect(screen.queryByTestId('voice-engine-key-missing')).toBeNull();
  });

  it('switches to OpenAI and discloses where the audio goes', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    await user.selectOptions(await screen.findByTestId('voice-engine'), 'openai');

    await waitFor(() => { expect(update).toHaveBeenCalledWith({ voiceEngine: 'openai' }); });
    await waitFor(() => { expect(screen.getByText(/sent to OpenAI \(gpt-transcribe\)/)).toBeTruthy(); });
    expect(screen.queryByTestId('voice-engine-key-missing')).toBeNull();
  });

  it('warns when OpenAI is selected without an API key', async () => {
    read.mockResolvedValue({ ...SETTINGS, voiceEngine: 'openai' });
    providers.mockResolvedValue(openai(false));
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    expect(await screen.findByTestId('voice-engine-key-missing')).toBeTruthy();
  });

  it('offers OpenAI only once the provider allows audio transcription', async () => {
    providers.mockResolvedValue(openai(true, false));
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    const select = await screen.findByTestId('voice-engine') as HTMLSelectElement;
    await waitFor(() => { expect(select.options[1]!.disabled).toBe(true); });
    expect(select.options[1]!.textContent).toMatch(/switch on "Audio transcription"/);
  });

  it('says why voice notes fail when the permission was withdrawn after the choice', async () => {
    read.mockResolvedValue({ ...SETTINGS, voiceEngine: 'openai' });
    providers.mockResolvedValue(openai(true, false));
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    expect(await screen.findByTestId('voice-engine-not-allowed')).toBeTruthy();
    expect((screen.getByTestId('voice-engine') as HTMLSelectElement).options[1]!.disabled).toBe(false);
  });

  it('offers the whisper model only while the server engine is chosen', async () => {
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    expect(await screen.findByTestId('voice-model')).toBeTruthy();
    cleanup();
    settingsResources.clear();

    read.mockResolvedValue({ ...SETTINGS, voiceEngine: 'openai' });
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    await screen.findByTestId('voice-engine');
    await waitFor(() => { expect(screen.queryByTestId('voice-model')).toBeNull(); });
  });

  it('treats a server older than the field as local', async () => {
    const older: SettingsDTO = { ...SETTINGS };
    delete older.voiceEngine;
    delete older.voiceCloudModel;
    read.mockResolvedValue(older);
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    expect((await screen.findByTestId('voice-engine') as HTMLSelectElement).value).toBe('local');
  });
});

describe('Settings voice call pause', () => {
  it('shows two seconds for a server that does not say, and saves the choice', async () => {
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);

    const select = await screen.findByTestId('voice-call-pause') as HTMLSelectElement;
    expect(select.value).toBe('2');
    expect([...select.options].map((option) => option.textContent)).toEqual(['1 second', '2 seconds', '3 seconds', '4 seconds']);
    await userEvent.selectOptions(select, '3');
    await waitFor(() => { expect(update).toHaveBeenCalledWith({ voiceCallPauseSeconds: 3 }); });
    await waitFor(() => { expect((screen.getByTestId('voice-call-pause') as HTMLSelectElement).value).toBe('3'); });
  });

  it('shows the pause the server has stored', async () => {
    read.mockResolvedValue({ ...SETTINGS, voiceCallPauseSeconds: 4 });
    render(<MemoryRouter><SettingsPage /></MemoryRouter>);
    expect((await screen.findByTestId('voice-call-pause') as HTMLSelectElement).value).toBe('4');
  });
});
