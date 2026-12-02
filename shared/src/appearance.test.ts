import { describe, expect, it } from 'vitest';
import { formatAppearance, parseAppearance } from './appearance.js';

describe('appearance header', () => {
  const appearance = { theme: 'graphite', mode: 'dark', choice: 'system', target: 'tab-1234abcd' } as const;

  it('round-trips', () => {
    expect(formatAppearance(appearance)).toBe('graphite;dark;system;tab-1234abcd');
    expect(parseAppearance(formatAppearance(appearance))).toEqual(appearance);
  });

  it.each([
    undefined,
    '',
    'neon;dark;system;tab-1234abcd',
    'graphite;dim;system;tab-1234abcd',
    'graphite;dark;auto;tab-1234abcd',
    'graphite;dark;system;short',
    'graphite;dark;system;tab 1234 abcd',
    'graphite;dark;system;tab-1234abcd;extra',
    'graphite;dark;system',
    `graphite;dark;system;${'a'.repeat(200)}`,
  ])('refuses %j rather than guess', (value) => {
    expect(parseAppearance(value)).toBeUndefined();
  });
});
