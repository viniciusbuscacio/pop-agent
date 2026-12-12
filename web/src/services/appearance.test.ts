// @vitest-environment happy-dom
import { APPEARANCE_THEMES, parseAppearance, formatAppearance } from '@pop-agent/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { PALETTES } from '../store/theme';
import { currentAppearance, tabId } from './appearance';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.dataset['theme'] = 'dark';
  delete document.documentElement.dataset['palette'];
});

describe('appearance report', () => {
  it('offers in Settings exactly the themes the server knows', () => {
    expect(PALETTES.map((entry) => entry.id)).toEqual([...APPEARANCE_THEMES]);
  });

  it('names this tab once and keeps the name', () => {
    const first = tabId();
    expect(first).toMatch(/^tab-[A-Za-z0-9-]{8,44}$/);
    expect(tabId()).toBe(first);
  });

  it('reports what is on screen, in a form the server accepts', () => {
    document.documentElement.dataset['palette'] = 'charcoal-indigo';
    localStorage.setItem('pop-agent.theme', 'dark');
    const appearance = currentAppearance();
    expect(appearance).toMatchObject({ theme: 'charcoal-indigo', mode: 'dark', choice: 'dark' });
    expect(parseAppearance(formatAppearance(appearance!))).toEqual(appearance);
  });

  it('defaults to Pop following the system', () => {
    expect(currentAppearance()).toMatchObject({ theme: 'pop', mode: 'dark', choice: 'system' });
  });

  it('reports nothing before the document has a mode', () => {
    delete document.documentElement.dataset['theme'];
    expect(currentAppearance()).toBeUndefined();
  });
});
