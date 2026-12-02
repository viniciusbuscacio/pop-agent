import { clearHardRefreshMarker } from './services/hard-refresh';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyFontSize, useFontStore } from './store/font';
import { applyTheme, PALETTES, useThemeStore } from './store/theme';
import { tabId } from './services/appearance';
import { eventStream } from './services/events';
import './services/pwa-install';
import './styles/index.css';

clearHardRefreshMarker();

// index.html already set the theme before the first paint; this keeps the
// store and the document in step once React takes over.
applyTheme(useThemeStore.getState().choice, useThemeStore.getState().palette);
applyFontSize(useFontStore.getState().choice);

// The agent can change the theme or the mode on the device it is being talked
// to from. The request names one tab; every other tab lets it pass.
eventStream.subscribe((event) => {
  if (event.kind !== 'appearance-change' || event.target !== tabId()) return;
  const theme = PALETTES.find((entry) => entry.id === event.theme)?.id;
  if (theme !== undefined) useThemeStore.getState().setPalette(theme);
  if (event.mode !== undefined) useThemeStore.getState().setChoice(event.mode);
});

const container = document.getElementById('root');
if (container === null) throw new Error('index.html must provide #root');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
