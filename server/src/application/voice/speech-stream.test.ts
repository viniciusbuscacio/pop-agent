import { describe, expect, it } from 'vitest';
import { SpeechStream } from './speech-stream.js';

function feed(stream: SpeechStream, pieces: string[]): string[] {
  return pieces.map((piece) => stream.push(piece));
}

describe('SpeechStream', () => {
  it('releases each sentence as soon as it is complete, however the text is cut', () => {
    const stream = new SpeechStream();
    expect(feed(stream, ['Vou veri', 'ficar seus arquivos. Um ', 'instante', '. Pronto'])).toEqual([
      '',
      'Vou verificar seus arquivos. ',
      '',
      'Um instante. ',
    ]);
    expect(stream.flush()).toBe('Pronto. ');
    expect(stream.omitted).toBe(false);
  });

  it('waits for the space after a full stop, so a number or a file name is not split', () => {
    const stream = new SpeechStream();
    expect(stream.push('O arquivo notas.md tem 3.5 MB')).toBe('');
    expect(stream.push(' e foi salvo. ')).toBe('O arquivo notas.md tem 3.5 MB e foi salvo. ');
  });

  it('does not mistake a list number for the end of a sentence', () => {
    const stream = new SpeechStream();
    expect(stream.push('1. Primeiro passo\n2. Segundo passo\n')).toBe('1. Primeiro passo. 2. Segundo passo. ');
  });

  it('speaks headings and list items as sentences, without the marks', () => {
    const stream = new SpeechStream();
    expect(stream.push('## Resultado\n\n- **Dois** arquivos mudaram\n- Veja [o relatório](https://example.com/r)\n')).toBe(
      'Resultado. Dois arquivos mudaram. Veja o relatório. ',
    );
  });

  it('never reads a code block, even when it arrives in pieces, and remembers it was there', () => {
    const stream = new SpeechStream();
    const said = feed(stream, ['Rode isto:\n``', '`sh\nnpm test. Agora\nrm -rf /\n`', '``\nDepois me avise. ']).join('');
    expect(said).toBe('Rode isto: Depois me avise. ');
    expect(stream.omitted).toBe(true);
  });

  it('never reads a table, and waits for the end of a line that starts like one', () => {
    const stream = new SpeechStream();
    expect(stream.push('Como mostrei nesta tabela:\n| Nome | Valor. Total |')).toBe('Como mostrei nesta tabela: ');
    expect(stream.push('\n|---|---|\n| a | 1 |\n\nO total é 1. ')).toBe('O total é 1. ');
    expect(stream.omitted).toBe(true);
  });

  it('drops bold marks split across two sentences instead of saying them', () => {
    const stream = new SpeechStream();
    expect(stream.push('**Sim. Consegui** ler tudo. ')).toBe('Sim. Consegui ler tudo. ');
  });

  it('keeps snake_case words whole and drops bare links', () => {
    const stream = new SpeechStream();
    expect(stream.push('Use `voice_call_id` aqui. Veja https://example.com/x agora. ')).toBe('Use voice_call_id aqui. Veja agora. ');
    expect(stream.omitted).toBe(true);
  });

  it('says nothing for an answer that is only code', () => {
    const stream = new SpeechStream();
    expect(stream.push('```\nx = 1\n```\n') + stream.flush()).toBe('');
    expect(stream.omitted).toBe(true);
  });

  it('can be flushed in the middle and carry on', () => {
    const stream = new SpeechStream();
    expect(stream.push('Vou verificar os arquivos')).toBe('');
    // A tool is about to run: what was written so far is said now.
    expect(stream.flush()).toBe('Vou verificar os arquivos. ');
    expect(stream.push('Encontrei três. ')).toBe('Encontrei três. ');
  });
});
