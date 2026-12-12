import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PALETTES } from '../store/theme';

const styles = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

type Mode = 'dark' | 'light';
const MODES: readonly Mode[] = ['dark', 'light'];

/** The declarations of the rule whose selector list contains `selector`. */
function block(selector: string): string {
  for (const match of styles.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((entry) => entry.trim());
    if (selectors.includes(selector)) return match[2] ?? '';
  }
  throw new Error(`No rule for ${selector}`);
}

function tokens(declarations: string): Map<string, string> {
  return new Map([...declarations.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((match) => [match[1] ?? '', (match[2] ?? '').trim()]));
}

function palette(id: string, mode: Mode): Map<string, string> {
  return tokens(block(`[data-palette='${id}'][data-theme='${mode}']`));
}

/** Shape and shadow belong to the mode; a theme owns colour only. */
const isColour = (name: string): boolean => !name.startsWith('radius-') && !name.startsWith('shadow-');

function luminance(hex: string): number {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (value === undefined) throw new Error(`Not an opaque hex colour: ${hex}`);
  const channel = (offset: number): number => {
    const part = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((left, right) => right - left) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const dark = tokens(block(":root[data-theme='dark']"));
const light = tokens(block(":root[data-theme='light']"));

describe('theme tokens', () => {
  it('defines the same semantic tokens in both modes', () => {
    expect([...light.keys()].sort()).toEqual([...dark.keys()].sort());
  });

  it('keeps the light canvas distinct from its raised surfaces', () => {
    expect(light.get('bg')).toBe('#f7f5f2');
    expect(light.get('panel-bg')).toBe('#ffffff');
    expect(light.get('shadow-panel')).toBeDefined();
  });

  it('preserves the charcoal surfaces and the separate, high-contrast owner bubble', () => {
    expect(Object.fromEntries(palette('charcoal-indigo', 'dark'))).toMatchObject({
      bg: '#181819', 'panel-bg': '#1f1f20', 'panel-hover': '#262627', 'input-bg': '#323232',
    });
    const bubble = tokens(block("[data-palette='charcoal-indigo'] .user-bubble"));
    expect(Object.fromEntries(bubble)).toEqual({ accent: '#4d4de7', 'accent-fg': '#ffffff' });
    expect(contrast(bubble.get('accent')!, bubble.get('accent-fg')!)).toBeGreaterThanOrEqual(4.5);
  });

  it('lets the default theme be shown inside another, for previews', () => {
    expect(tokens(block("[data-palette='pop'][data-theme='dark']"))).toEqual(dark);
    expect(tokens(block("[data-palette='pop'][data-theme='light']"))).toEqual(light);
  });
});

describe.each(PALETTES.flatMap((entry) => MODES.map((mode) => [entry.id, mode] as const)))('%s %s', (id, mode) => {
  const map = palette(id, mode);
  const value = (name: string): string => {
    const found = map.get(name);
    if (found === undefined) throw new Error(`${id} ${mode} lacks --${name}`);
    return found;
  };

  it('defines every colour token, and nothing else', () => {
    // The default theme is the mode itself, so its rule also carries shape and shadow.
    expect([...map.keys()].filter(isColour).sort()).toEqual([...dark.keys()].filter(isColour).sort());
    if (id !== 'pop') expect([...map.keys()].every(isColour)).toBe(true);
  });

  it('keeps text readable on every surface it sits on', () => {
    for (const surface of ['bg', 'panel-bg', 'input-bg', 'panel-hover', 'notice-bg']) {
      expect(contrast(value('screen-fg'), value(surface)), `text on ${surface}`).toBeGreaterThanOrEqual(7);
      expect(contrast(value('key-fg-dim'), value(surface)), `secondary text on ${surface}`).toBeGreaterThanOrEqual(7);
    }
    for (const surface of ['bg', 'panel-bg', 'input-bg']) {
      expect(contrast(value('muted'), value(surface)), `muted text on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the accent, its text and the status colours readable', () => {
    expect(contrast(value('accent-fg'), value('accent')), 'text on accent').toBeGreaterThanOrEqual(4.5);
    expect(contrast(value('accent-fg'), value('accent-hover')), 'text on hovered accent').toBeGreaterThanOrEqual(4.5);
    for (const surface of ['bg', 'panel-bg']) {
      expect(contrast(value('accent'), value(surface)), `accent on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(value('danger'), value(surface)), `danger on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(value('success'), value(surface)), `success on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the switch thumb visible on the accent track', () => {
    // A shape, not text: the default theme's white thumb on light blue sets the floor.
    expect(contrast(value('switch-thumb-on'), value('accent'))).toBeGreaterThanOrEqual(2);
  });

  it('never themes the document canvas, which shows other people\'s pages', () => {
    expect(value('document-bg')).toBe('#ffffff');
  });
});
