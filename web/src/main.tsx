import { clearHardRefreshMarker } from './services/hard-refresh';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyFontSize, useFontStore } from './store/font';
import { PALETTES, useThemeStore } from './store/theme';
import { SYSTEM_QUERY } from './store/theme-device';
import { tabId } from './services/appearance';
import { eventStream } from './services/events';
import type { AppearanceChangeEvent, VoiceCallMicrophoneEvent } from '@pop-agent/shared';
import { useVoiceCallStore } from './store/voice-call';
import './services/pwa-install';
import './styles/index.css';

clearHardRefreshMarker();

// index.html already set the theme before the first paint; this keeps the
// store and the document in step once React takes over.
useThemeStore.getState().refresh();
window.matchMedia?.(SYSTEM_QUERY).addEventListener('change', () => {
  if (useThemeStore.getState().choice === 'system') useThemeStore.getState().refresh();
});
applyFontSize(useFontStore.getState().choice);

// The agent can change the theme or the mode on the device it is being talked
// to from. The request names one tab; every other tab lets it pass.
eventStream.subscribe((received) => {
  const event = received as unknown as AppearanceChangeEvent;
  if (event.kind !== 'appearance-change' || event.target !== tabId()) return;
  const theme = PALETTES.find((entry) => entry.id === event.theme)?.id;
  if (theme !== undefined) useThemeStore.getState().setPalette(theme);
  if (event.mode === 'system' || event.mode === 'light' || event.mode === 'dark') useThemeStore.getState().setChoice(event.mode);
});

// The server closes the call's microphone while it answers; the call bar shows it.
eventStream.subscribe((received) => {
  const event = received as unknown as VoiceCallMicrophoneEvent;
  if (event.kind === 'voice-call-microphone') useVoiceCallStore.getState().microphoneChanged(event.callId, event.open === true);
});

const container = document.getElementById('root');
if (container === null) throw new Error('index.html must provide #root');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
