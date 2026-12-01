import { describe, expect, it } from 'vitest';
import { isEchoOf, remainingSpeech, speakableText } from './speakable-text.js';

describe('speakableText', () => {
  it('leaves a plain sentence alone', () => {
    expect(speakableText('Done. The file is saved.')).toEqual({ text: 'Done. The file is saved.', partial: false });
  });

  it('drops Markdown marks and keeps the words', () => {
    const result = speakableText('## Result\n\n- **Two** files changed\n- See [the report](https://example.com/r)\n\n1. `npm test` passed');
    expect(result.text).toBe('Result. Two files changed. See the report. 1. npm test passed.');
    expect(result.partial).toBe(false);
  });

  it('never reads code blocks or tables aloud, and says so', () => {
    const result = speakableText('Here it is:\n\n```ts\nconst secret = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThat is all.');
    expect(result.text).toBe('Here it is: That is all.');
    expect(result.partial).toBe(true);
  });

  it('treats an unterminated code fence as code to the end', () => {
    expect(speakableText('Start.\n```\nrm -rf /').text).toBe('Start.');
  });

  it('drops bare links', () => {
    const result = speakableText('Read https://example.com/a/very/long/path now.');
    expect(result.text).toBe('Read now.');
    expect(result.partial).toBe(true);
  });

  it('cuts a long answer at a sentence and marks it partial', () => {
    const long = Array.from({ length: 40 }, (_, index) => `Sentence number ${String(index)} is here.`).join(' ');
    const result = speakableText(long, 200);
    expect(result.partial).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(200);
    expect(result.text.endsWith('.')).toBe(true);
  });

  it('returns nothing for an answer that is only code', () => {
    expect(speakableText('```\nx\n```')).toEqual({ text: '', partial: true });
  });
});

describe('remainingSpeech', () => {
  const text = 'O tema foi o passé composé. Você praticou être e avoir. O ponto principal é a negação.';

  it('starts over when almost nothing had played', () => {
    expect(remainingSpeech(text, { fraction: 0.02, playedMs: 300 })).toBe(text);
    expect(remainingSpeech(text, { fraction: 0, playedMs: 0 })).toBe(text);
  });

  it('goes back to the start of the sentence that was being spoken', () => {
    expect(remainingSpeech(text, { fraction: 0.5, playedMs: 4000 })).toBe('Você praticou être e avoir. O ponto principal é a negação.');
    expect(remainingSpeech(text, { fraction: 0.8, playedMs: 6000 })).toBe('O ponto principal é a negação.');
  });

  it('repeats the sentence that had only just ended rather than risk skipping one', () => {
    const justAfterFirst = (text.indexOf('Você') + 1) / text.length;
    expect(remainingSpeech(text, { fraction: justAfterFirst, playedMs: 2500 })).toBe(text);
  });

  it('has nothing left when it had all but finished', () => {
    expect(remainingSpeech(text, { fraction: 0.98, playedMs: 8000 })).toBe('');
    expect(remainingSpeech('', { playedMs: 0 })).toBe('');
  });

  it('estimates from the time played when the duration is unknown, erring towards repeating', () => {
    // 3 s at 12 characters per second is 36 characters: still inside the second sentence.
    expect(remainingSpeech(text, { playedMs: 3_000 })).toBe('Você praticou être e avoir. O ponto principal é a negação.');
    expect(remainingSpeech(text, { playedMs: 60_000 })).toBe('');
  });
});

describe('isEchoOf', () => {
  const spoken = 'Pronto. Criei o arquivo na pasta Projetos, com três seções.';

  it('recognises the call hearing its own sentence', () => {
    expect(isEchoOf('criei o arquivo na pasta projetos', spoken)).toBe(true);
    expect(isEchoOf('Pronto, criei o arquivo na pasta Projetos com tres seções', spoken)).toBe(true);
  });

  it('does not mistake an answer for an echo', () => {
    expect(isEchoOf('Agora apague esse arquivo, por favor.', spoken)).toBe(false);
    expect(isEchoOf('sim', spoken)).toBe(false);
    expect(isEchoOf('na pasta', spoken)).toBe(false);
  });
});
