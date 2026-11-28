import { describe, expect, it } from 'vitest';
import { TranscriberError, type Transcriber } from '../ports/transcriber.js';
import type { VoiceEngine } from '../settings/settings-service.js';
import { SelectingTranscriber } from './selecting-transcriber.js';

const JOB = { audioBase64: 'AAAA', format: 'webm' };

function setup(engine: VoiceEngine, openai?: Transcriber) {
  const calls: string[] = [];
  const named = (name: string): Transcriber => ({
    transcribe: () => {
      calls.push(name);
      return Promise.resolve(`${name} words`);
    },
  });
  let current = engine;
  const transcriber = new SelectingTranscriber({
    engine: () => current,
    local: named('local'),
    openai: openai ?? named('openai'),
  });
  return { transcriber, calls, choose: (next: VoiceEngine) => { current = next; } };
}

describe('selecting transcriber', () => {
  it('keeps audio on the server while the engine is local', async () => {
    const { transcriber, calls } = setup('local');
    await expect(transcriber.transcribe(JOB)).resolves.toBe('local words');
    expect(calls).toEqual(['local']);
  });

  it('follows a changed setting on the next recording, without a restart', async () => {
    const { transcriber, calls, choose } = setup('local');
    await transcriber.transcribe(JOB);
    choose('openai');
    await expect(transcriber.transcribe(JOB)).resolves.toBe('openai words');
    expect(calls).toEqual(['local', 'openai']);
  });

  it('does not fall back to local when the cloud engine fails', async () => {
    const { transcriber, calls } = setup('openai', {
      transcribe: () => Promise.reject(new TranscriberError('The OpenAI API account has no credit left.')),
    });
    await expect(transcriber.transcribe(JOB)).rejects.toThrow(/no credit left/);
    expect(calls).toEqual([]);
  });
});
