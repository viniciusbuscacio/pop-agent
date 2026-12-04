import { Hono } from 'hono';
import { z } from 'zod';
import type { VoiceCallDTO, VoiceCallStartResponse, VoiceCallStateResponse } from '@pop-agent/shared';
import type { Clock } from '../../application/ports/clock.js';
import type { LocalConnectionRegistry } from '../../application/local-access/local-connection-registry.js';
import type { VoiceCallInfo, VoiceCallService } from '../../application/voice/voice-call-service.js';
import { badBody, readJson, schemaError } from './body.js';
import { readClient, selectLocalConnection } from './chat-routes.js';
import { apiError } from './errors.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';

/**
 * Voice calls (docs/specs/Spec-Pop-Frontend.md, "Voice calls"). The browser
 * posts its WebRTC offer and gets the answer back; the provider key, the
 * provider's call ID and the session configuration stay on the server. Owner
 * sessions only: these routes sit outside /v1/integration, so a REST API key
 * cannot open a microphone.
 */

/** Opening a call costs money from the first second; nobody needs more than this. */
const CALL_STARTS_PER_WINDOW = 12;
const CALL_START_WINDOW_MS = 10 * 60_000;

const startSchema = z
  .object({
    chatId: z.string().regex(/^chat-[A-Za-z0-9]{11}$/),
    sdp: z.string().min(10).max(20_000).startsWith('v=0'),
    /** The call this device was on when its connection dropped. */
    resume: z.string().regex(/^call-[0-9a-f]{16}$/).optional(),
    /** How long this device holds audio before playing it. */
    playoutDelayMs: z.number().int().min(0).max(2_000).optional(),
  })
  .strict();

export interface VoiceCallRoutesDeps {
  voiceCalls: VoiceCallService;
  localConnections: LocalConnectionRegistry;
  clock: Clock;
  appearance?: { note(chatId: string, appearance: NonNullable<ReturnType<typeof readClient>>['appearance']): void };
}

export function createVoiceCallRoutes(deps: VoiceCallRoutesDeps): Hono {
  const routes = new Hono();
  const starts = new SlidingWindowRateLimiter(CALL_STARTS_PER_WINDOW, CALL_START_WINDOW_MS, deps.clock);

  routes.get('/voice/calls', (c) => {
    const call = deps.voiceCalls.current();
    return c.json({
      available: deps.voiceCalls.available(),
      call: call === undefined ? null : toCallDto(call),
    } satisfies VoiceCallStateResponse);
  });

  routes.post('/voice/calls', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = startSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    const decision = starts.check('voice-calls');
    if (!decision.allowed) {
      c.header('Retry-After', String(decision.retryAfterSeconds));
      return apiError(c, 429, 'rate_limited', 'Too many calls were started. Try again in a few minutes.');
    }

    // The computer selected on this device rides on every spoken message, the
    // same way it rides on a typed one.
    const client = readClient(c);
    deps.appearance?.note(parsed.data.chatId, client?.appearance);
    const selected = selectLocalConnection(c, deps.localConnections, client);
    const result = await deps.voiceCalls.start({
      chatId: parsed.data.chatId,
      sdp: parsed.data.sdp,
      ...(parsed.data.resume === undefined ? {} : { resume: parsed.data.resume }),
      ...(parsed.data.playoutDelayMs === undefined ? {} : { playoutDelayMs: parsed.data.playoutDelayMs }),
      origin: {
        ...(client === undefined ? {} : { client }),
        ...(selected.ok && selected.connectionId !== undefined ? { localConnectionId: selected.connectionId } : {}),
      },
    });
    if (result.ok) {
      return c.json({ call: toCallDto(result.call), sdp: result.sdp } satisfies VoiceCallStartResponse, 201);
    }
    switch (result.reason) {
      case 'chat_not_found':
        return apiError(c, 404, 'chat_not_found', 'No such chat.');
      case 'chat_archived':
        return apiError(c, 409, 'chat_archived', 'This chat is archived. Restore it to call.');
      case 'call_active':
        return apiError(c, 409, 'voice_call_active', 'A voice call is already in progress.');
      case 'call_ended':
        return apiError(c, 409, 'voice_call_ended', 'That call has ended.');
      case 'not_allowed':
        return apiError(c, 403, 'voice_calls_not_allowed', result.message);
      case 'no_key':
        return apiError(c, 409, 'voice_calls_no_key', result.message);
      default:
        return apiError(c, 502, 'operation_error', result.message);
    }
  });

  // Unmute while the call is answering: the voice goes quiet and the
  // microphone opens. Nothing is cancelled; that is the chat's Stop.
  routes.post('/voice/calls/:id/listen', (c) => {
    return c.json({ listening: deps.voiceCalls.listen(c.req.param('id')) });
  });

  routes.delete('/voice/calls/:id', async (c) => {
    return c.json({ ended: await deps.voiceCalls.hangUp(c.req.param('id')) });
  });

  return routes;
}

function toCallDto(call: VoiceCallInfo): VoiceCallDTO {
  return { id: call.id, chatId: call.chatId, startedAt: call.startedAt, endsAt: call.endsAt };
}
