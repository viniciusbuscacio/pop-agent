import type { Transcriber, TranscriptionJob } from '../ports/transcriber.js';
import type { VoiceEngine } from '../settings/settings-service.js';

export interface SelectingTranscriberDeps {
  /** The owner's current choice, read per recording so a change needs no restart. */
  engine: () => VoiceEngine;
  local: Transcriber;
  openai: Transcriber;
}

/**
 * Routes each recording to the engine the owner chose (docs/specs/Spec-Pop-Frontend.md,
 * "Composer, pending input and voice"). There is deliberately no fallback in
 * either direction: a failed cloud call must not quietly become minutes of
 * local CPU, and audio must never leave the server because the local engine
 * failed. The failure reaches the owner with the words to act on.
 */
export class SelectingTranscriber implements Transcriber {
  constructor(private readonly deps: SelectingTranscriberDeps) {}

  transcribe(job: TranscriptionJob): Promise<string> {
    return this.deps.engine() === 'openai'
      ? this.deps.openai.transcribe(job)
      : this.deps.local.transcribe(job);
  }
}
