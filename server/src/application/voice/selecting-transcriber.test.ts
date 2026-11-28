import { describe, expect, it } from 'vitest';
import { TranscriberError, type DetailedTranscriber, type Transcriber } from '../ports/transcriber.js';
import type { VoiceEngine } from '../settings/settings-service.js';
import { SelectingTranscriber, type TranscriptionReport } from './selecting-transcriber.js';

const JOB = { audioBase64: Buffer.from('twelve bytes').toString('base64'), format: 'webm' };

function setup(engine: VoiceEngine, openai?: Partial<DetailedTranscriber>, openaiModel = 'gpt-transcribe') {
  const calls: string[] = [];
  const reports: TranscriptionReport[] = [];
  const local: Transcriber = {
    transcribe: () => {
      calls.push('local');
      return Promise.resolve('local words');
    },
  };
  const cloud: DetailedTranscriber = {
    transcribe: () => Promise.reject(new Error('the meter must ask for the detail')),
    transcribeDetailed: () => {
      calls.push('openai');
      return Promise.resolve({ text: 'openai words', audioSeconds: 30 });
    },
    ...openai,
  };
  let current = engine;
  let clock = 1_000;
  const transcriber = new SelectingTranscriber({
    engine: () => current,
    local,
    openai: cloud,
    models: () => ({ local: 'base', openai: openaiModel }),
    // Each reading is 250 ms after the last: one transcription takes 250 ms.
    now: () => (clock += 250),
    report: (report) => reports.push(report),
  });
  return { transcriber, calls, reports, choose: (next: VoiceEngine) => { current = next; } };
}

describe('selecting transcriber', () => {
  it('keeps audio on the server while the engine is local, and reports it as free', async () => {
    const { transcriber, calls, reports } = setup('local');
    await expect(transcriber.transcribe(JOB)).resolves.toBe('local words');
    expect(calls).toEqual(['local']);
    expect(reports).toEqual([
      { engine: 'local', model: 'base', format: 'webm', audioBytes: 12, tookMs: 250, ok: true, usd: 0 },
    ]);
  });

  it('follows a changed setting on the next recording, without a restart', async () => {
    const { transcriber, calls, choose } = setup('local');
    await transcriber.transcribe(JOB);
    choose('openai');
    await expect(transcriber.transcribe(JOB)).resolves.toBe('openai words');
    expect(calls).toEqual(['local', 'openai']);
  });

  it('reports what a cloud transcription measured and estimates its price', async () => {
    const { transcriber, reports } = setup('openai');
    await transcriber.transcribe(JOB);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      engine: 'openai', model: 'gpt-transcribe', format: 'webm', audioBytes: 12, tookMs: 250, ok: true, audioSeconds: 30,
    });
    // Thirty seconds at $0.0045 a minute.
    expect(reports[0]?.usd).toBeCloseTo(0.00225, 10);
  });

  it('does not invent a price for an unknown model or an unmeasured recording', async () => {
    const unknownModel = setup('openai', undefined, 'some-future-model');
    await unknownModel.transcriber.transcribe(JOB);
    expect(unknownModel.reports[0]).not.toHaveProperty('usd');

    const unmeasured = setup('openai', { transcribeDetailed: () => Promise.resolve({ text: 'words', tokensIn: 40, tokensOut: 9 }) });
    await unmeasured.transcriber.transcribe(JOB);
    expect(unmeasured.reports[0]).toMatchObject({ ok: true, tokensIn: 40, tokensOut: 9 });
    expect(unmeasured.reports[0]).not.toHaveProperty('usd');
    expect(unmeasured.reports[0]).not.toHaveProperty('audioSeconds');
  });

  it('does not fall back to local when the cloud engine fails, and reports the failure', async () => {
    const { transcriber, calls, reports } = setup('openai', {
      transcribeDetailed: () => Promise.reject(new TranscriberError('The OpenAI API account has no credit left.')),
    });
    await expect(transcriber.transcribe(JOB)).rejects.toThrow(/no credit left/);
    expect(calls).toEqual([]);
    expect(reports).toEqual([
      { engine: 'openai', model: 'gpt-transcribe', format: 'webm', audioBytes: 12, tookMs: 250, ok: false, failure: 'The OpenAI API account has no credit left.' },
    ]);
  });

  it('never carries the words, and never lets a broken report break the voice note', async () => {
    const { transcriber, reports } = setup('openai');
    await transcriber.transcribe(JOB);
    expect(JSON.stringify(reports)).not.toContain('openai words');

    const throwing = new SelectingTranscriber({
      engine: () => 'local',
      local: { transcribe: () => Promise.resolve('still delivered') },
      openai: { transcribe: () => Promise.resolve(''), transcribeDetailed: () => Promise.resolve({ text: '' }) },
      models: () => ({ local: 'base', openai: 'gpt-transcribe' }),
      now: () => 0,
      report: () => { throw new Error('log is full'); },
    });
    await expect(throwing.transcribe(JOB)).resolves.toBe('still delivered');
  });
});
