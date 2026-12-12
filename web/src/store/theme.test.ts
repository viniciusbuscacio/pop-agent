// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIBRARY_KEY, readDevice } from './theme-device';
import { colorKeys, type Palette } from './custom-palettes';
import { applyTheme, PALETTES, useThemeStore } from './theme';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset['palette'];
  useThemeStore.setState({ choice: 'system', palette: 'pop', saved: [] });
});

describe('theme', () => {
  it('writes the choice onto the document so the tokens switch', () => {
    applyTheme('light');
    expect(document.documentElement.dataset['theme']).toBe('light');

    applyTheme('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });

  it('remembers the choice on this device only', () => {
    useThemeStore.getState().setChoice('light');

    expect(localStorage.getItem('pop-agent.theme')).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(useThemeStore.getState().choice).toBe('light');
    expect(useThemeStore.getState().mode).toBe('light');
  });

  it('offers the default theme first', () => {
    expect(PALETTES[0].id).toBe('pop');
    expect(new Set(PALETTES.map((entry) => entry.id)).size).toBe(PALETTES.length);
  });

  it('applies the theme next to the mode, and each changes without the other', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset['palette']).toBe('pop');

    useThemeStore.getState().setChoice('dark');
    useThemeStore.getState().setPalette('graphite');
    expect(document.documentElement.dataset['palette']).toBe('graphite');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem('pop-agent.palette')).toBe('graphite');

    useThemeStore.getState().setChoice('light');
    expect(document.documentElement.dataset['palette']).toBe('graphite');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('applies each known stored theme before first paint and falls back for unknown IDs', () => {
    for (const id of [...PALETTES.map((entry) => entry.id), 'unknown']) {
      localStorage.setItem('pop-agent.theme', 'dark');
      localStorage.setItem('pop-agent.palette', id);
      const init = readDevice();
      applyTheme(init.choice, init.palette, init.saved);
      expect(document.documentElement.dataset['palette']).toBe(id === 'unknown' ? 'pop' : id);
    }
  });

  it('restores a saved theme, resolves System and clears every override on a built-in switch', () => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    let light = false;
    const mock = vi.spyOn(window, 'matchMedia').mockImplementation(() => ({ ...media, matches: light }) as MediaQueryList);
    try {
      const store = useThemeStore.getState();
      const draft: Palette = { name: 'Private', base: 'graphite', dark: { bg: '#141414' }, light: { bg: '#fdfdfd' } };
      const id = store.save(draft);
      const init = readDevice();
      expect(init).toMatchObject({ palette: id, saved: [{ id, palette: draft }], choice: 'system' });
      const root = document.documentElement;
      applyTheme('dark');
      applyTheme(init.choice, init.palette, init.saved);
      expect(root.dataset['customPalette']).toBe('true');
      expect(root.style.getPropertyValue('--bg')).toBe('#141414');
      light = true;
      store.refresh();
      expect(root.style.getPropertyValue('--bg')).toBe('#fdfdfd');
      expect(useThemeStore.getState().mode).toBe('light');
      store.setChoice('dark');
      expect(root.style.getPropertyValue('--bg')).toBe('#141414');
      store.setPalette('clay');
      expect(root.dataset['palette']).toBe('clay');
      expect(root.dataset['customPalette']).toBeUndefined();
      expect(colorKeys.every((key) => !root.style.getPropertyValue(`--${key}`))).toBe(true);
      expect(readDevice().saved).toHaveLength(1);
    } finally { mock.mockRestore(); }
  });

  it('falls back for missing, malformed, unsafe or unreadable local palettes', () => {
    const id = 'custom-00000000000000000000000000000000';
    localStorage.setItem('pop-agent.palette', id);
    for (const map of [{ accent: 'url(example)' }, { 'screen-fg': '#181819' }, { 'shadow-menu': '#123456' }]) {
      localStorage.setItem(LIBRARY_KEY, JSON.stringify([{ id, palette: { name: 'X', base: 'charcoal-indigo', dark: map, light: {} } }]));
      expect(readDevice()).toMatchObject({ palette: 'pop', saved: [] });
    }
    localStorage.setItem(LIBRARY_KEY, '{');
    expect(readDevice()).toMatchObject({ palette: 'pop', saved: [] });
    localStorage.removeItem(LIBRARY_KEY);
    expect(readDevice().palette).toBe('pop');
  });

  it('falls back to the default for a theme this version does not know', async () => {
    localStorage.setItem('pop-agent.palette', 'neon-from-the-future');
    vi.resetModules();
    const fresh = await import('./theme');
    expect(fresh.useThemeStore.getState().palette).toBe('pop');
  });
});
