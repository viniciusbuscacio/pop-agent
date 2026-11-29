import { describe, expect, it } from 'vitest';
import { agentAttachments } from './chat.js';

describe('agentAttachments', () => {
  it('drops voice recordings and keeps every other file in order', () => {
    const photo = { name: 'photo.png', type: 'image/png', dataUri: 'data:image/png;base64,YQ==' };
    const voice = { name: 'Voice note.webm', type: 'audio/webm', dataUri: 'data:audio/webm;base64,YQ==', voice: true };
    const song = { name: 'song.mp3', type: 'audio/mpeg', dataUri: 'data:audio/mpeg;base64,YQ==' };
    expect(agentAttachments([photo, voice, song])).toEqual([photo, song]);
  });
});
