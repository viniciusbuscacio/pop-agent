import { describe, expect, it } from 'vitest';
import { colorKeys, contrastIssue, importPalette, isColor, MAX_JSON, MODES, PALETTES, resolvedColors } from './custom-palettes';

const example = { name: 'Evening', base: 'charcoal-indigo', dark: {}, light: {} } as const;

describe('portable palettes', () => {
  it.each(PALETTES)('can duplicate $name without losing a color or failing contrast', ({ id }) => {
    const palette = { ...example, base: id };
    expect(contrastIssue(palette)).toBeUndefined();
    for (const mode of MODES) {
      const colors = resolvedColors(palette, mode);
      expect(colorKeys.every((key) => isColor(colors[key]))).toBe(true);
    }
  });

  it('accepts sparse maps and normalizes literals', () => {
    expect(importPalette(JSON.stringify({ ...example, light: { accent: '#FAFAFA' } })).light).toEqual({ accent: '#fafafa' });
  });

  it.each([
    null, [], {}, { ...example, id: 'custom-from-another-device' }, { ...example, name: ' ' },
    { ...example, name: 'x'.repeat(65) }, { ...example, base: 'unknown' }, { ...example, light: [] },
    { ...example, light: { bg: 'url(https://example.invalid)' } }, { ...example, light: { bg: '#fff; color:red' } },
    { ...example, light: { bg: '#ffffff\n' } }, { ...example, dark: { bg: 'var(--accent)' } },
    { ...example, dark: { accent: 0 } }, { ...example, light: { '--bg': '#fffaaa' } },
    { ...example, light: { 'document-bg': '#123456' } }, { ...example, light: { constructor: '#ffffff' } },
  ])('rejects malformed input rather than accepting arbitrary CSS', (value) => {
    expect(() => importPalette(JSON.stringify(value))).toThrow();
  });

  it('rejects invalid JSON, prototype keys and oversized input', () => {
    for (const text of ['{', JSON.stringify(example).replace('"dark":{}', '"dark":{"__proto__":"#abcdef"}'), ' '.repeat(MAX_JSON + 1)]) {
      expect(() => importPalette(text)).toThrow();
    }
  });
});
