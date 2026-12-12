import { create } from 'zustand';
import { contrastIssue, MAX_PALETTES, validatePalette, type CustomId, type Mode, type Palette, type SavedPalette } from './custom-palettes';
import { applyTheme, LIBRARY_KEY, PALETTE_KEY, readDevice, resolve, THEME_KEY, type PaletteChoice, type ThemeChoice } from './theme-device';

export { PALETTES } from './custom-palettes';
export { applyTheme, type PaletteChoice, type ThemeChoice } from './theme-device';

interface ThemeState {
  choice: ThemeChoice;
  palette: PaletteChoice;
  saved: SavedPalette[];
  mode: Mode;
  refresh: () => void;
  setChoice: (choice: ThemeChoice) => void;
  setPalette: (palette: PaletteChoice) => void;
  save: (draft: Palette, id?: CustomId) => CustomId;
  remove: (id: CustomId) => void;
}

function remember(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* Session preference still works. */ }
}

function newId(): CustomId {
  // getRandomValues also works for a self-hosted page on an HTTP LAN address.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `custom-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  ...readDevice(),
  refresh: () => {
    const { choice, palette, saved } = get();
    applyTheme(choice, palette, saved);
    set({ mode: resolve(choice) });
  },
  setChoice: (choice) => {
    remember(THEME_KEY, choice);
    applyTheme(choice, get().palette, get().saved);
    set({ choice, mode: resolve(choice) });
  },
  setPalette: (palette) => {
    remember(PALETTE_KEY, palette);
    applyTheme(get().choice, palette, get().saved);
    set({ palette });
  },
  save: (draft, id) => {
    const palette = validatePalette(draft);
    const issue = contrastIssue(palette);
    if (issue) throw Error(issue);
    // Re-read before mutation: another tab may have edited this device's library.
    const current = readDevice().saved;
    if (id && !current.some((entry) => entry.id === id)) throw Error('Theme no longer exists.');
    if (!id && current.length >= MAX_PALETTES) throw Error(`This device already has ${MAX_PALETTES} custom themes.`);
    const key = id ?? newId();
    const saved = id ? current.map((entry) => entry.id === id ? { id: key, palette } : entry) : [...current, { id: key, palette }];
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(saved));
    set({ saved });
    get().setPalette(key);
    return key;
  },
  remove: (id) => {
    const saved = readDevice().saved.filter((entry) => entry.id !== id);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(saved));
    set({ saved });
    if (get().palette === id) get().setPalette('pop');
  },
}));
