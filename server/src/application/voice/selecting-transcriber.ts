import {
  TranscriberError,
  type DetailedTranscriber,
  type Transcriber,
  type TranscriptionJob,
} from '../ports/transcriber.js';
import type { VoiceEngine } from '../settings/settings-service.js';

/**
 * What one transcription amounted to. It carries measurements only -- never
 * the audio or the words -- so it can be logged and booked as usage.
 */
export interface TranscriptionReport {
  engine: VoiceEngine;
  /** The whisper model name or the OpenAI model id that did the work. */
  model: string;
  format: string;
  audioBytes: number;
  /** Wall-clock time the engine took, in milliseconds. */
  tookMs: number;
  ok: boolean;
  /** Present when the engine measured the audio (OpenAI does; whisper does not). */
  audioSeconds?: number;
  tokensIn?: number;
  tokensOut?: number;
  /**
   * Estimated US dollars: the audio duration times the model's published
   * per-minute price. Absent when either is unknown; zero for the local
   * engine. An estimate, never an invoice.
   */
  usd?: number;
  /** The engine's own actionable sentence on failure; never provider text. */
  failure?: string;
}

/** Published per-minute prices of OpenAI file transcription, in US dollars. */
export const OPENAI_TRANSCRIPTION_USD_PER_MINUTE: Readonly<Record<string, number>> = {
  'gpt-transcribe': 0.0045,
};

export interface SelectingTranscriberDeps {
  /** The owner's current choice, read per recording so a change needs no restart. */
  engine: () => VoiceEngine;
  local: Transcriber;
  openai: DetailedTranscriber;
  /** The model each engine would use right now, for the report. */
  models: () => { local: string; openai: string };
  now: () => number;
  /** Called once per recording, success or failure. Must not throw. */
  report?: (report: TranscriptionReport) => void;
}

/**
 * Routes each recording to the engine the owner chose (docs/specs/Spec-Pop-Frontend.md,
 * "Composer, pending input and voice") and measures it. There is deliberately
 * no fallback in either direction: a failed cloud call must not quietly become
 * minutes of local CPU, and audio must never leave the server because the
 * local engine failed. The failure reaches the owner with the words to act on.
 */
export class SelectingTranscriber implements Transcriber {
  constructor(private readonly deps: SelectingTranscriberDeps) {}

  async transcribe(job: TranscriptionJob): Promise<string> {
    const engine = this.deps.engine();
    const model = this.deps.models()[engine];
    const started = this.deps.now();
    const base = {
      engine,
      model,
      format: job.format,
      audioBytes: Buffer.byteLength(job.audioBase64, 'base64'),
    };
    try {
      const detail = engine === 'openai'
        ? await this.deps.openai.transcribeDetailed(job)
        : { text: await this.deps.local.transcribe(job) };
      const perMinute = engine === 'openai' ? OPENAI_TRANSCRIPTION_USD_PER_MINUTE[model] : undefined;
      const usd = engine === 'local'
        ? 0
        : perMinute !== undefined && detail.audioSeconds !== undefined
          ? (detail.audioSeconds / 60) * perMinute
          : undefined;
      this.report({
        ...base,
        tookMs: this.deps.now() - started,
        ok: true,
        ...(detail.audioSeconds === undefined ? {} : { audioSeconds: detail.audioSeconds }),
        ...(detail.tokensIn === undefined ? {} : { tokensIn: detail.tokensIn }),
        ...(detail.tokensOut === undefined ? {} : { tokensOut: detail.tokensOut }),
        ...(usd === undefined ? {} : { usd }),
      });
      return detail.text;
    } catch (error) {
      this.report({
        ...base,
        tookMs: this.deps.now() - started,
        ok: false,
        // The cloud adapter writes fixed sentences. A local failure can quote
        // a tool's stderr, which may name paths, so it is not repeated here.
        failure: engine === 'openai' && error instanceof TranscriberError ? error.message : 'failed',
      });
      throw error;
    }
  }

  private report(report: TranscriptionReport): void {
    try {
      this.deps.report?.(report);
    } catch {
      // Measuring must never break a voice note.
    }
  }
}
