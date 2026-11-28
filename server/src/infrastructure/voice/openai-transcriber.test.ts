import { describe, expect, it } from 'vitest';
import { TranscriberError } from '../../application/ports/transcriber.js';
import { OpenAITranscriber } from './openai-transcriber.js';

/** No network: the transport is scripted, and what was sent is inspected. */

const JOB = { audioBase64: Buffer.from('fake audio').toString('base64'), format: 'webm' };
const KEY = 'sk-test-secret-key';

interface Sent {
  url: string;
  authorization: string | null;
  form: FormData;
}

function setup(
  respond: () => Response | Promise<Response> = () => Response.json({ text: ' what was  said ' }),
  overrides: Partial<ConstructorParameters<typeof OpenAITranscriber>[0]> = {},
) {
  const sent: Sent[] = [];
  const transcriber = new OpenAITranscriber({
    allowed: () => true,
    apiKey: () => KEY,
    model: () => 'gpt-transcribe',
    baseURL: 'https://api.openai.test/v1',
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
        form: init?.body as FormData,
      });
      return respond();
    }) as typeof fetch,
    ...overrides,
  });
  return { transcriber, sent };
}

describe('openai transcriber', () => {
  it('uploads the recording as it was recorded and returns the words', async () => {
    const { transcriber, sent } = setup();

    await expect(transcriber.transcribe(JOB)).resolves.toBe('what was said');

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.openai.test/v1/audio/transcriptions');
    expect(sent[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.form.get('model')).toBe('gpt-transcribe');
    const file = sent[0]?.form.get('file') as File;
    expect(file.name).toBe('voice-note.webm');
    expect(file.type).toBe('audio/webm');
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('fake audio');
  });

  it('passes on the duration or the token counts OpenAI measured, and nothing it did not', async () => {
    const byDuration = setup(() => Response.json({ text: 'hi', usage: { type: 'duration', seconds: 4.2 } }));
    await expect(byDuration.transcriber.transcribeDetailed(JOB)).resolves.toEqual({ text: 'hi', audioSeconds: 4.2 });

    const byTokens = setup(() => Response.json({ text: 'hi', usage: { type: 'tokens', input_tokens: 40, output_tokens: 9, total_tokens: 49 } }));
    await expect(byTokens.transcriber.transcribeDetailed(JOB)).resolves.toEqual({ text: 'hi', tokensIn: 40, tokensOut: 9 });

    const odd = setup(() => Response.json({ text: 'hi', usage: { seconds: 'soon', input_tokens: -1 } }));
    await expect(odd.transcriber.transcribeDetailed(JOB)).resolves.toEqual({ text: 'hi' });

    const none = setup();
    await expect(none.transcriber.transcribeDetailed(JOB)).resolves.toEqual({ text: 'what was said' });
  });

  it('names an iPhone recording so OpenAI recognises the container', async () => {
    const { transcriber, sent } = setup();
    await transcriber.transcribe({ ...JOB, format: 'mp4' });
    await transcriber.transcribe({ ...JOB, format: 'x-m4a' });
    await transcriber.transcribe({ ...JOB, format: 'mpeg' });
    expect(sent.map((entry) => (entry.form.get('file') as File).name)).toEqual([
      'voice-note.mp4',
      'voice-note.m4a',
      'voice-note.mp3',
    ]);
  });

  it('refuses without calling out when there is nothing to send or nothing to send it with', async () => {
    const missingKey = setup(undefined, { apiKey: () => undefined });
    await expect(missingKey.transcriber.transcribe(JOB)).rejects.toThrow(/needs an OpenAI API key/);
    expect(missingKey.sent).toHaveLength(0);

    const forbidden = setup(undefined, { allowed: () => false });
    await expect(forbidden.transcriber.transcribe(JOB)).rejects.toThrow(/not allowed to transcribe/);
    expect(forbidden.sent).toHaveLength(0);

    const { transcriber, sent } = setup();
    await expect(transcriber.transcribe({ ...JOB, audioBase64: '' })).rejects.toThrow(/empty/);
    await expect(transcriber.transcribe({ ...JOB, format: 'aac' })).rejects.toThrow(/does not accept/);
    const huge = Buffer.alloc(25_000_001).toString('base64');
    await expect(transcriber.transcribe({ ...JOB, audioBase64: huge })).rejects.toThrow(/too large/);
    expect(sent).toHaveLength(0);
  });

  it.each([
    [401, { error: { code: 'invalid_api_key' } }, /rejected the API key/],
    [404, { error: { code: 'model_not_found' } }, /does not know this transcription model/],
    [429, { error: { code: 'insufficient_quota' } }, /no credit left/],
    [429, { error: { code: 'rate_limit_exceeded' } }, /rate limiting/],
    [503, {}, /temporarily unavailable/],
    [400, { error: { code: 'something_else' } }, /HTTP 400/],
  ])('turns HTTP %i into words the owner can act on', async (status, body, words) => {
    const { transcriber } = setup(() => Response.json(body, { status }));
    await expect(transcriber.transcribe(JOB)).rejects.toThrow(words);
  });

  it('never repeats the key or the provider message in a failure', async () => {
    const { transcriber } = setup(() =>
      Response.json({ error: { message: `Incorrect API key provided: ${KEY}`, code: 'invalid_api_key' } }, { status: 401 }),
    );
    const failure = await transcriber.transcribe(JOB).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TranscriberError);
    expect((failure as Error).message).not.toContain(KEY);
    expect((failure as Error).message).not.toContain('Incorrect');
  });

  it('reports a timeout, an unreachable host and an unreadable answer as failures', async () => {
    const slow = setup(
      () => new Promise<Response>(() => undefined),
      {
        timeoutMs: 10,
        fetch: ((_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
          })) as typeof fetch,
      },
    );
    await expect(slow.transcriber.transcribe(JOB)).rejects.toThrow(/timed out/);

    const down = setup(() => Promise.reject(new TypeError('fetch failed')));
    await expect(down.transcriber.transcribe(JOB)).rejects.toThrow(/could not be reached/);

    const odd = setup(() => new Response('<html>', { status: 200 }));
    await expect(odd.transcriber.transcribe(JOB)).rejects.toThrow(/unreadable/);
  });
});
