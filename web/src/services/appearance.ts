import { APPEARANCE_MODES, APPEARANCE_THEMES, type AppearanceMode, type AppearanceTheme, type ClientAppearance } from '@pop-agent/shared';

/**
 * What this tab looks like, as reported to the server with each request, so
 * the agent knows the theme and can change it on this device when asked
 * (docs/specs/Spec-Pop-Style-Guide.md, "Design-system authority").
 */

const TAB_KEY = 'pop-agent.tab';
let volatileTab: string | undefined;

/** A random name for this tab. It identifies nothing but the tab, and dies with it. */
export function tabId(): string {
  try {
    const stored = sessionStorage.getItem(TAB_KEY);
    if (stored !== null && /^[A-Za-z0-9-]{8,48}$/.test(stored)) return stored;
    const created = `tab-${crypto.randomUUID()}`;
    sessionStorage.setItem(TAB_KEY, created);
    return created;
  } catch {
    volatileTab ??= `tab-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
    return volatileTab;
  }
}

/** Read from the document, which is what is actually on screen. */
export function currentAppearance(): ClientAppearance | undefined {
  if (typeof document === 'undefined') return undefined;
  const { theme: mode, palette, customPalette } = document.documentElement.dataset;
  if (mode !== 'light' && mode !== 'dark') return undefined;
  let choice: AppearanceMode = 'system';
  try {
    const stored = localStorage.getItem('pop-agent.theme');
    if (APPEARANCE_MODES.includes(stored as AppearanceMode)) choice = stored as AppearanceMode;
  } catch {
    // Without storage the choice is whatever the session started with.
  }
  const theme = APPEARANCE_THEMES.includes(palette as AppearanceTheme) ? (palette as AppearanceTheme) : 'pop';
  return { theme: customPalette === 'true' ? 'custom' : theme, mode, choice, target: tabId() };
}
