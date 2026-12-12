import { create } from 'zustand';

/**
 * Appearance is a property of the device, not of the account (docs/specs/Spec-Pop-General.md §14): it
 * never travels to the server, so the phone can be dark while the desktop is
 * light. The same values are read by the inline script in index.html before
 * the first paint.
 *
 * Two independent choices: the mode (light, dark, or whatever the system
 * says) and the theme, a family of colours that has both a light and a dark
 * map. "System" therefore keeps working whichever theme is chosen.
 */

export type ThemeChoice = 'system' | 'light' | 'dark';

/** The themes, in the order Settings offers them. The first is the default. */
export const PALETTES = [
  { id: 'pop', name: 'Pop' },
  { id: 'graphite', name: 'Graphite' },
  { id: 'clay', name: 'Clay' },
  { id: 'midnight', name: 'Midnight' },
  { id: 'forest', name: 'Forest' },
  { id: 'charcoal-indigo', name: 'Carvão & Índigo' },
] as const;

export type PaletteChoice = (typeof PALETTES)[number]['id'];

const STORAGE_KEY = 'pop-agent.theme';
const PALETTE_KEY = 'pop-agent.palette';

function storedChoice(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
  } catch {
    return 'system';
  }
}

function storedPalette(): PaletteChoice {
  try {
    const value = localStorage.getItem(PALETTE_KEY);
    // A theme this version does not know (an older or newer build wrote it)
    // is not an error: the default is.
    return PALETTES.find((entry) => entry.id === value)?.id ?? 'pop';
  } catch {
    return 'pop';
  }
}

function prefersLight(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)').matches
    : false;
}

function resolve(choice: ThemeChoice): 'light' | 'dark' {
  return choice === 'dark' || (choice === 'system' && !prefersLight()) ? 'dark' : 'light';
}

export function applyTheme(choice: ThemeChoice, palette: PaletteChoice = 'pop'): void {
  const root = document.documentElement;
  root.dataset['theme'] = resolve(choice);
  root.dataset['palette'] = palette;
  // The browser and the phone's status bar take their colour from this tag;
  // it follows the canvas so the app does not sit under a strip of another colour.
  const canvas = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (canvas.length > 0) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
}

interface ThemeState {
  choice: ThemeChoice;
  palette: PaletteChoice;
  /** The mode actually on screen, for previews that must match it. */
  mode: 'light' | 'dark';
  setChoice: (choice: ThemeChoice) => void;
  setPalette: (palette: PaletteChoice) => void;
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A device that refuses storage still gets the choice for this session.
  }
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  choice: storedChoice(),
  palette: storedPalette(),
  mode: resolve(storedChoice()),
  setChoice: (choice) => {
    remember(STORAGE_KEY, choice);
    applyTheme(choice, get().palette);
    set({ choice, mode: resolve(choice) });
  },
  setPalette: (palette) => {
    remember(PALETTE_KEY, palette);
    applyTheme(get().choice, palette);
    set({ palette });
  },
}));
