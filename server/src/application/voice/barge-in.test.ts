import { describe, expect, it } from 'vitest';
import { isFillerOnly, shouldInterrupt } from './barge-in.js';

describe('isFillerOnly', () => {
  it.each(['Hum.', 'hmm', 'Hmmmm…', 'mm', 'Ah', 'ahn', 'Ahh.', 'uh', 'Eh', 'Hã?', 'hum hum', '', '...', '是'])(
    'treats %j as a sound, not words',
    (text) => {
      expect(isFillerOnly(text)).toBe(true);
    },
  );

  it.each(['Uhum.', 'Sim', 'é', 'ok', 'Hum, pode ser', 'não', '42', 'a', 'Ana'])('treats %j as something said', (text) => {
    expect(isFillerOnly(text)).toBe(false);
  });
});

describe('shouldInterrupt', () => {
  it.each(['Hum.', 'ahn', '', 'ok', 'Sim.', 'certo', 'Uhum', 'é', 'Hum ok', 'Qual'])('keeps talking through %j', (text) => {
    expect(shouldInterrupt(text)).toBe(false);
  });

  it.each(['Para!', 'PARE', 'Pára.', 'espera', 'Peraí', 'chega', 'Calma.', 'Não', 'Silêncio', 'stop', 'Wait', 'no'])(
    'stops on the single word %j',
    (text) => {
      expect(shouldInterrupt(text)).toBe(true);
    },
  );

  it.each(['Espera, deixa eu falar', 'Qual é', 'já entendi', 'hum, na verdade não', 'ok obrigado'])(
    'stops on two or more real words: %j',
    (text) => {
      expect(shouldInterrupt(text)).toBe(true);
    },
  );
});
