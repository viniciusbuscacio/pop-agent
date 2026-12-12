// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import html from '../../index.html?raw';
import { applyTheme, PALETTES, useThemeStore } from './theme';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset['palette'];
  useThemeStore.setState({ choice: 'system', palette: 'pop' });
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
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    if (!script) throw new Error('Missing first-paint script');
    for (const id of [...PALETTES.map((entry) => entry.id), 'unknown']) {
      localStorage.setItem('pop-agent.theme', 'dark');
      localStorage.setItem('pop-agent.palette', id);
      runInNewContext(script, { document, localStorage });
      expect(document.documentElement.dataset['palette']).toBe(id === 'unknown' ? 'pop' : id);
    }
  });

  it('falls back to the default for a theme this version does not know', async () => {
    localStorage.setItem('pop-agent.palette', 'neon-from-the-future');
    vi.resetModules();
    const fresh = await import('./theme');
    expect(fresh.useThemeStore.getState().palette).toBe('pop');
  });
});
