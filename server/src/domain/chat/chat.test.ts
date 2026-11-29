import { describe, expect, it } from 'vitest';
import { agentAttachments, chatPreview } from './chat.js';

describe('agentAttachments', () => {
  it('drops voice recordings and keeps every other file in order', () => {
    const photo = { name: 'photo.png', type: 'image/png', dataUri: 'data:image/png;base64,YQ==' };
    const voice = { name: 'Voice note.webm', type: 'audio/webm', dataUri: 'data:audio/webm;base64,YQ==', voice: true };
    const song = { name: 'song.mp3', type: 'audio/mpeg', dataUri: 'data:audio/mpeg;base64,YQ==' };
    expect(agentAttachments([photo, voice, song])).toEqual([photo, song]);
  });
});

describe('chatPreview', () => {
  it('turns a Markdown answer into one line of plain words', () => {
    expect(chatPreview('Olhei agora, **às 12:40**. Veja `chat-1` e [o guia](https://example.com).')).toBe(
      'Olhei agora, às 12:40. Veja chat-1 e o guia.',
    );
    expect(chatPreview('## Plano\n\n- primeiro\n- segundo\n\n| Opção | Limite |\n|---|---|\n| Pro | *nenhum* |')).toBe(
      'Plano primeiro segundo Opção Limite Pro nenhum',
    );
  });

  it('keeps arithmetic and snake_case intact and bounds the length', () => {
    expect(chatPreview('2 * 3 = 6 and my_var_name')).toBe('2 * 3 = 6 and my_var_name');
    const long = chatPreview('word '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(241);
    expect(long.endsWith('…')).toBe(true);
  });
});
