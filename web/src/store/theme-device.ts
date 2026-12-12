import { colorKeys, isBuiltin, readLibrary, resolvedColors, type Builtin, type CustomId, type Mode, type Palette, type SavedPalette } from './custom-palettes';

export type ThemeChoice = 'system' | Mode;
export type PaletteChoice = Builtin | CustomId;
export const THEME_KEY = 'pop-agent.theme';
export const PALETTE_KEY = 'pop-agent.palette';
export const LIBRARY_KEY = 'pop-agent.custom-palettes.v1';
export const SYSTEM_QUERY = '(prefers-color-scheme: light)';

export function readDevice() {
  let choice: ThemeChoice = 'system', palette: PaletteChoice = 'pop';
  let saved: SavedPalette[] = [];
  try {
    const value = localStorage.getItem(THEME_KEY);
    if (value === 'light' || value === 'dark') choice = value;
    const selected = localStorage.getItem(PALETTE_KEY);
    if (isBuiltin(selected)) palette = selected;
    saved = readLibrary(localStorage.getItem(LIBRARY_KEY));
    palette = saved.find(({ id }) => id === selected)?.id ?? palette;
  } catch { /* Unavailable or damaged device storage falls back to built-ins. */ }
  return { choice, palette, saved, mode: resolve(choice) };
}

export function resolve(choice: ThemeChoice): Mode {
  if (choice !== 'system') return choice;
  return typeof window !== 'undefined' && window.matchMedia?.(SYSTEM_QUERY).matches ? 'light' : 'dark';
}

/** Names are chosen by code, never from user JSON; all values are validated hex literals. */
export function paletteProperties(palette: Palette, mode: Mode): Record<string, string> {
  const values = resolvedColors(palette, mode);
  return Object.fromEntries(colorKeys.map((key) => [`--${key}`, values[key]]));
}

export function applyTheme(choice: ThemeChoice, palette: PaletteChoice = 'pop', saved: SavedPalette[] = []): void {
  const root = document.documentElement;
  const mode = resolve(choice);
  const custom = saved.find(({ id }) => id === palette)?.palette;
  root.dataset['theme'] = mode;
  root.dataset['palette'] = custom?.base ?? (isBuiltin(palette) ? palette : 'pop');
  if (custom) {
    root.dataset['customPalette'] = 'true';
    for (const [property, value] of Object.entries(paletteProperties(custom, mode))) root.style.setProperty(property, value);
  } else {
    delete root.dataset['customPalette'];
    for (const key of colorKeys) root.style.removeProperty(`--${key}`);
  }
  const canvas = custom ? resolvedColors(custom, mode).bg : getComputedStyle(root).getPropertyValue('--bg').trim();
  if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
}
