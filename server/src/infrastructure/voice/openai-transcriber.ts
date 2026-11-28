import {
  TranscriberError,
  type DetailedTranscriber,
  type TranscriptionDetail,
  type TranscriptionJob,
} from '../../application/ports/transcriber.js';

/**
 * The optional cloud voice route (docs/specs/Spec-Pop-Frontend.md, "Composer,
 * pending input and voice"): the recording goes to OpenAI's file transcription
 * endpoint and comes back as text. It exists for speed; the local whisper.cpp
 * adapter stays the default and is never replaced by this one silently.
 *
 * The recording is forwarded in the container the browser produced -- OpenAI
 * accepts the same formats MediaRecorder emits -- so nothing touches the disk
 * and ffmpeg is not involved. Neither the audio, the transcript nor the key is
 * ever written to a log or carried in an error.
 */

const TRANSCRIBE_TIMEOUT_MS = 60_000;
/** OpenAI documents 25 MB (decimal), a little under the local 25 MiB cap. */
export const MAX_OPENAI_AUDIO_BYTES = 25_000_000;

/** Container names as the browser sends them, mapped to what OpenAI accepts. */
const FORMATS: Record<string, { extension: string; mime: string }> = {
  webm: { extension: 'webm', mime: 'audio/webm' },
  mp4: { extension: 'mp4', mime: 'audio/mp4' },
  m4a: { extension: 'm4a', mime: 'audio/mp4' },
  xm4a: { extension: 'm4a', mime: 'audio/mp4' },
  wav: { extension: 'wav', mime: 'audio/wav' },
  xwav: { extension: 'wav', mime: 'audio/wav' },
  wave: { extension: 'wav', mime: 'audio/wav' },
  mp3: { extension: 'mp3', mime: 'audio/mpeg' },
  mpeg: { extension: 'mp3', mime: 'audio/mpeg' },
  mpga: { extension: 'mp3', mime: 'audio/mpeg' },
  ogg: { extension: 'ogg', mime: 'audio/ogg' },
  flac: { extension: 'flac', mime: 'audio/flac' },
  xflac: { extension: 'flac', mime: 'audio/flac' },
};

export interface OpenAITranscriberOptions {
  /** Whether the owner allowed the OpenAI key for audio transcription. */
  allowed: () => boolean;
  /** The OpenAI API key, read at call time; undefined when none is stored. */
  apiKey: () => string | undefined;
  /** The transcription model id chosen in Settings. */
  model: () => string;
  /** API root, without a trailing slash (https://api.openai.com/v1). */
  baseURL: string;
  /** Injected in tests; the platform fetch otherwise. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class OpenAITranscriber implements DetailedTranscriber {
  constructor(private readonly options: OpenAITranscriberOptions) {}

  async transcribe(job: TranscriptionJob): Promise<string> {
    return (await this.transcribeDetailed(job)).text;
  }

  async transcribeDetailed(job: TranscriptionJob): Promise<TranscriptionDetail> {
    const audio = Buffer.from(job.audioBase64, 'base64');
    if (audio.byteLength === 0) throw new TranscriberError('The recording was empty.');
    if (audio.byteLength > MAX_OPENAI_AUDIO_BYTES) {
      throw new TranscriberError('The recording is too large for OpenAI transcription (max 25 MB).');
    }
    const format = FORMATS[job.format.toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (format === undefined) {
      throw new TranscriberError(
        'OpenAI transcription does not accept this audio format. Switch voice processing to "On this server" in Settings → Voice.',
      );
    }
    if (!this.options.allowed()) {
      throw new TranscriberError(
        'The OpenAI provider is not allowed to transcribe audio. Allow "Audio transcription" on it in Settings → Models & Providers, or switch voice processing back to "On this server".',
      );
    }
    const key = this.options.apiKey();
    if (key === undefined || key.length === 0) {
      throw new TranscriberError(
        'OpenAI transcription needs an OpenAI API key. Add one in Settings → Models & Providers, or switch voice processing back to "On this server".',
      );
    }

    const form = new FormData();
    form.append('model', this.options.model());
    form.append('file', new Blob([audio], { type: format.mime }), `voice-note.${format.extension}`);

    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseURL}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new TranscriberError(
        error instanceof Error && error.name === 'TimeoutError'
          ? 'OpenAI transcription timed out.'
          : 'OpenAI transcription could not be reached.',
      );
    }

    if (!response.ok) throw new TranscriberError(await failureMessage(response));

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const text = (body as { text?: unknown } | undefined)?.text;
    if (typeof text !== 'string') {
      throw new TranscriberError('OpenAI transcription returned an unreadable answer.');
    }
    return { text: text.replace(/\s+/g, ' ').trim(), ...usageOf(body) };
  }
}

/**
 * OpenAI reports either the audio duration or token counts, depending on the
 * model. Only finite, non-negative numbers are passed on; anything else is
 * treated as not reported rather than guessed.
 */
function usageOf(body: unknown): Omit<TranscriptionDetail, 'text'> {
  const usage = (body as { usage?: Record<string, unknown> } | undefined)?.usage;
  if (usage === undefined || usage === null || typeof usage !== 'object') return {};
  const number = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  const audioSeconds = number(usage['seconds']);
  const tokensIn = number(usage['input_tokens']);
  const tokensOut = number(usage['output_tokens']);
  return {
    ...(audioSeconds === undefined ? {} : { audioSeconds }),
    ...(tokensIn === undefined ? {} : { tokensIn }),
    ...(tokensOut === undefined ? {} : { tokensOut }),
  };
}

/**
 * Words the owner can act on, chosen from the status and OpenAI's stable error
 * code. The provider's own message is deliberately not echoed: it can quote
 * request details, and the composer shows this text verbatim.
 */
async function failureMessage(response: Response): Promise<string> {
  let code = '';
  try {
    const body = (await response.json()) as { error?: { code?: unknown; type?: unknown } };
    const raw = body.error?.code ?? body.error?.type;
    if (typeof raw === 'string') code = raw;
  } catch {
    // No readable body: the status alone decides.
  }
  if (response.status === 401) return 'OpenAI rejected the API key. Check it in Settings → Models & Providers.';
  if (response.status === 403) return 'This OpenAI API key is not allowed to use the transcription model.';
  if (response.status === 404 || code === 'model_not_found') {
    return 'OpenAI does not know this transcription model. Check the model in Settings → Voice.';
  }
  if (response.status === 413) return 'The recording is too large for OpenAI transcription (max 25 MB).';
  if (code === 'insufficient_quota') return 'The OpenAI API account has no credit left.';
  if (response.status === 429) return 'OpenAI is rate limiting transcription. Try again in a moment.';
  if (response.status >= 500) return 'OpenAI transcription is temporarily unavailable.';
  return `OpenAI transcription failed (HTTP ${String(response.status)}).`;
}
