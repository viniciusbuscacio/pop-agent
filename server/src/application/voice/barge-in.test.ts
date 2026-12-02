import { describe, expect, it } from 'vitest';
import { isEchoTail, isFillerOnly } from './barge-in.js';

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

describe('isEchoTail', () => {
  it('recognises the last words of what was just said', () => {
    expect(isEchoTail('Momento.', 'Um momento.')).toBe(true);
    expect(isEchoTail('a negação', 'O ponto principal é a negação.')).toBe(true);
    expect(isEchoTail('NEGACAO', 'O ponto principal é a negação.')).toBe(true);
  });

  it('does not swallow an answer or a long sentence', () => {
    expect(isEchoTail('Sim', 'Quer começar pelos verbos?')).toBe(false);
    expect(isEchoTail('pelos verbos sim', 'Quer começar pelos verbos?')).toBe(false);
    expect(isEchoTail('o ponto principal é a negação', 'O ponto principal é a negação.')).toBe(false);
    expect(isEchoTail('', 'Um momento.')).toBe(false);
  });
});
