import { a2aMessageOrigin } from './a2a-message-origin.js';
import { messageFingerprint, type MessageDeliveryService } from '../../application/chat/message-delivery-service.js';
import type { MessageReceipt } from '../../application/ports/message-receipt-repo.js';
import type { MessageReceiptResponse } from '@pop-agent/shared';
import { validTimeZone } from '../../application/chat/channel-note.js';
import { Hono, type Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  CLIENT_HEADER,
  APPEARANCE_EVENT_VERSION,
  APPEARANCE_HEADER,
  CLIENT_PLATFORM_HEADER,
  EVENT_STREAM_VERSION,
  parseAppearance,
  EVENT_STREAM_VERSION_HEADER,
  LOCAL_CONNECTION_HEADER,
  isClientKind,
  formatSessionInfo,
  type SessionInfoDTO,
  type ChatDTO,
  type MessageDTO,
  type ModelDTO,
  type QueuedMessageDTO,
} from '@pop-agent/shared';
import type { Chat, ChatSummary, Message, MessageClient } from '../../domain/chat/chat.js';
import type { AuthService } from '../../application/auth/auth-service.js';
import type { TokenPayload } from '../../application/auth/token.js';
import {
  ChatArchiveBusyError,
  ChatLocalTargetUnavailableError,
  type ChatService,
} from '../../application/chat/chat-service.js';
import type { RunService } from '../../application/chat/run-service.js';
import type { QueuedMessageService } from '../../application/chat/queued-message-service.js';
import {
  SessionCommandArgumentError,
  SessionCommandBusyError,
  type SessionCommandService,
} from '../../application/chat/session-command-service.js';
import type { QueuedMessage } from '../../application/ports/queued-message-repo.js';
import type { LocalConnectionRegistry } from '../../application/local-access/local-connection-registry.js';
import type { ModelInfo } from '../../application/ports/agent-bridge.js';
import type { ProviderService } from '../../application/providers/provider-service.js';
import type { FilesService } from '../../application/files/files-service.js';
import { mimeOf } from '../../domain/files/mime.js';
import { badBody, readJson, schemaError } from './body.js';
import { apiError } from './errors.js';
import type { EventTickets } from './event-tickets.js';
import type { SseHub } from './sse-hub.js';
import { SsePendingBuffer } from './sse-pending-buffer.js';

/**
 * Conversations, runs and the event stream (docs/specs/Spec-Pop-General.md §13).
 *
 * Sending a message answers 202 with ids and nothing else: the reply itself
 * arrives over the stream. That split is what lets a run outlive the request
 * that started it, survive a reload, and be watched from a second device.
 */

const HEARTBEAT_MS = 25_000;
const MAX_MESSAGE_LENGTH = 32_000;

const patchSchema = z
  .object({
    title: z.string().optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    model: z.string().optional(),
    provider: z.string().optional(),
    executionMode: z.enum(['normal', 'plan']).optional(),
  })
  .strict();

const localTargetSchema = z.object({ machineId: z.string().min(1).max(256).nullable() }).strict();
const keepChatSchema = z.object({ keepChatId: z.string().min(1).max(80) }).strict();
const sessionCommandSchema = z.object({
  command: z.enum(['compact', 'session', 'info', 'name', 'export', 'fork']),
  argument: z.string().max(1000).optional(),
}).strict();

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS_TOTAL_BYTES = 100 * 1024 * 1024;
/** 25 MiB plus its base64 envelope; decoded byte checks below are authoritative. */
const MAX_ATTACHMENT_DATA_URI = 35_000_000;
const MAX_ATTACHMENTS = 8;

const confirmSchema = z.object({ runId: z.string().min(1).max(80), allow: z.boolean() }).strict();

const createChatSchema = z.object({ id: z.string().regex(/^chat-[A-Za-z0-9]{11}$/).optional() }).strict();
const sendSchema = z
  .object({
    text: z.string().max(MAX_MESSAGE_LENGTH),
    clientMessageId: z.string().uuid().optional(),
    expectedChat: z.object({ provider: z.string().max(200), model: z.string().max(200) }).strict().optional(),
    deliveryDeadline: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    /** Default joins the live loop; follow_up is the explicit /queue command. */
    delivery: z.enum(['steer', 'follow_up']).optional(),
    executionMode: z.enum(['normal', 'plan']).optional(),
    attachments: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            type: z.string().max(100),
            dataUri: z.string().startsWith('data:').max(MAX_ATTACHMENT_DATA_URI),
            /** A voice note's recording: kept for playback, never given to the agent. */
            voice: z.boolean().optional(),
          })
          .strict(),
      )
      .max(MAX_ATTACHMENTS)
      .optional(),
    /** Files already in Files, referenced by @ in the composer -- no re-upload. */
    filePaths: z.array(z.string().min(1).max(1024)).max(MAX_ATTACHMENTS).optional(),
  })
  .strict()
  .superRefine((message, context) => {
    if (message.deliveryDeadline !== undefined && message.clientMessageId === undefined) {
      context.addIssue({ code: 'custom', path: ['deliveryDeadline'], message: 'A delivery deadline requires a client message ID.' });
    }
    if (
      message.text.trim().length === 0 &&
      (message.attachments?.length ?? 0) === 0 &&
      (message.filePaths?.length ?? 0) === 0
    ) {
      context.addIssue({
        code: 'custom',
        path: ['text'],
        message: 'A message needs text or at least one attachment.',
      });
    }
    if (
      (message.attachments?.length ?? 0) + (message.filePaths?.length ?? 0) > MAX_ATTACHMENTS
    ) {
      context.addIssue({
        code: 'custom',
        path: ['attachments'],
        message: 'A message can include at most 8 attachments in total.',
      });
    }
    const attachmentSizes: number[] = [];
    for (const [index, attachment] of (message.attachments ?? []).entries()) {
      const bytes = dataUriByteLength(attachment.dataUri);
      if (bytes === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['attachments', index, 'dataUri'],
          message: 'Attachments must use a valid base64 data URI.',
        });
        continue;
      }
      attachmentSizes.push(bytes);
    }
    const sizeViolation = attachmentSizeViolation(attachmentSizes);
    if (sizeViolation !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['attachments'],
        message: sizeViolation === 'per-file'
          ? 'Each attachment must be 25 MB or less.'
          : 'Attachments must be 100 MB or less in total.',
      });
    }
  });

/**
 * The request's attachments as domain values. Only an audio payload may be a
 * voice recording, so the flag cannot be used to hide another kind of file
 * from the agent or from the Files archive.
 */
function sentAttachments(
  attachments: readonly { name: string; type: string; dataUri: string; voice?: boolean | undefined }[] | undefined,
): { name: string; type: string; dataUri: string; voice?: boolean }[] {
  return (attachments ?? []).map(({ name, type, dataUri, voice }) => ({
    name,
    type,
    dataUri,
    ...(voice === true && type.startsWith('audio/') && dataUri.startsWith('data:audio/') ? { voice: true } : {}),
  }));
}

function dataUriByteLength(dataUri: string): number | undefined {
  const comma = dataUri.indexOf(',');
  if (comma < 0 || !dataUri.slice(0, comma).endsWith(';base64')) return undefined;
  const payload = dataUri.slice(comma + 1);
  if (payload.length === 0 || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
    return undefined;
  }
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return base64DecodedByteLength(payload.length, padding);
}

export function base64DecodedByteLength(encodedLength: number, padding: number): number {
  return Math.floor((encodedLength * 3) / 4) - padding;
}

export function attachmentSizeViolation(sizes: readonly number[]): 'per-file' | 'aggregate' | undefined {
  if (sizes.some((size) => size > MAX_ATTACHMENT_BYTES)) return 'per-file';
  if (sizes.reduce((total, size) => total + size, 0) > MAX_ATTACHMENTS_TOTAL_BYTES) return 'aggregate';
  return undefined;
}

export interface RejectedLocalSelectionDiagnostic {
  selector: string;
  reason: 'unknown' | 'offline';
  clientKind?: MessageClient['kind'];
  clientPlatform?: string;
}

export interface ChatRoutesDeps {
  /** Present when the agent can read and change the sending device's theme. */
  appearance?: { note(chatId: string, appearance: MessageClient['appearance']): void };
  /** Present when voice calls are wired; Stop then silences the call as well. */
  voiceCalls?: { silence(chatId: string): boolean };
  auth: AuthService;
  chats: ChatService;
  files: FilesService;
  runs: RunService;
  messageDelivery: MessageDeliveryService;
  queuedMessages: QueuedMessageService;
  sessionCommands: SessionCommandService;
  providers: ProviderService;
  hub: SseHub;
  tickets: EventTickets;
  localConnections: LocalConnectionRegistry;
  onRejectedLocalSelection: (diagnostic: RejectedLocalSelectionDiagnostic) => void;
}

/**
 * Who sent this, off the headers (docs/specs/Spec-Pop-General.md §13).
 *
 * Validated against the known list rather than stored as given: an unknown
 * value would end up in the model's context and in the history as if it meant
 * something. A client that says nothing is recorded as nothing -- which is
 * the truth, and better than guessing "web".
 *
 * Forgeable by anyone holding the token, which on a single-user install means
 * the owner. It is context, never a security decision.
 */
function eventStreamVersion(c: Context): number {
  const parsed = Number.parseInt(c.req.header(EVENT_STREAM_VERSION_HEADER) ?? '1', 10);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, Math.max(EVENT_STREAM_VERSION, APPEARANCE_EVENT_VERSION)) : 1;
}

function authenticatedSession(c: Context, auth: AuthService): TokenPayload | undefined {
  const header = c.req.header('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (token.length === 0) return undefined;
  const verified = auth.verifySession(token);
  return verified.ok ? verified.payload : undefined;
}

export function readClient(c: Context): MessageClient | undefined {
  const kind = c.req.header(CLIENT_HEADER);
  if (kind === undefined || !isClientKind(kind)) return undefined;

  const platform = c.req.header(CLIENT_PLATFORM_HEADER);
  const timeZone = validTimeZone(c.req.header('x-pop-time-zone'));
  // Two sources, in that order. Behind a reverse proxy the socket is the
  // proxy and only the forwarded header knows the caller; connecting straight
  // to the port there IS no header, and reading only that recorded nothing at
  // all for every direct connection -- which is most of them.
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const socket = connInfo(c);
  const ip = forwarded !== undefined && forwarded.length > 0 ? forwarded : socket;
  // Validated against the known themes and modes, like the kind above.
  const appearance = parseAppearance(c.req.header(APPEARANCE_HEADER));

  return {
    kind,
    ...(timeZone === undefined ? {} : { timeZone }),
    ...(platform === undefined || platform.length === 0 ? {} : { platform: platform.slice(0, 40) }),
    ...(ip === undefined ? {} : { ip }),
    ...(appearance === undefined ? {} : { appearance }),
  };
}

export function selectLocalConnection(
  c: Context,
  registry: LocalConnectionRegistry,
  client: MessageClient | undefined,
):
  | { ok: true; connectionId?: string }
  | { ok: false; selector: string; reason: 'unknown' | 'offline' } {
  const explicit = c.req.header(LOCAL_CONNECTION_HEADER);
  if (explicit !== undefined && explicit.length > 0) {
    const connection = client?.kind === 'pwa'
      ? registry.pwaConnection(explicit)
      : registry.connection(explicit);
    if (connection !== undefined) {
      // Keep the PWA's stable machine selector so queued work survives a tray
      // reconnect. Execution resolves it through pwaConnection again, which
      // can select only a background transport on macOS and Windows. CLI
      // requests keep their exact interactive transport selector.
      return { ok: true, connectionId: explicit };
    }
    // A synchronized Off switch means "continue with server tools", not
    // "reject the user's message". An enabled stable machine that is merely
    // between transports is distinct from a selector the server has never
    // known, so the PWA can retry only the transient case.
    if (registry.knownAndDisabled(explicit)) return { ok: true };
    // Preserve the machine binding while offline; only local tools are unavailable.
    if (registry.knownAndEnabled(explicit)) return { ok: true, connectionId: explicit };
    return {
      ok: false,
      selector: explicit,
      reason: registry.knownAndEnabled(explicit) ? 'offline' : 'unknown',
    };
  }
  // A browser/PWA must select a machine explicitly. Holding a web session alone
  // never grants whichever computer happens to be connected in the background.
  return { ok: true };
}

function rejectLocalSelection(
  c: Context,
  selected: { selector: string; reason: 'unknown' | 'offline' },
  client: MessageClient | undefined,
  onDiagnostic: ChatRoutesDeps['onRejectedLocalSelection'],
) {
  onDiagnostic({
    selector: selected.selector.slice(0, 256),
    reason: selected.reason,
    ...(client === undefined ? {} : { clientKind: client.kind }),
    ...(client?.platform === undefined ? {} : { clientPlatform: client.platform }),
  });
  return selected.reason === 'offline'
    ? apiError(
        c,
        409,
        'local_connection_unavailable',
        'The selected local machine is temporarily offline.',
      )
    : apiError(
        c,
        409,
        'local_connection_unknown',
        'The selected local machine is no longer known.',
      );
}

/** The socket's own address, when the adapter can say. */
function connInfo(c: Context): string | undefined {
  try {
    const address = getConnInfo(c).remote.address;
    // ::ffff:127.0.0.1 is IPv4 wearing an IPv6 hat; store the address itself.
    return address === undefined ? undefined : address.replace(/^::ffff:/, '');
  } catch {
    // A runtime without connection info is not a reason to refuse a message.
    return undefined;
  }
}

export function createChatRoutes(deps: ChatRoutesDeps): Hono {
  const routes = new Hono();

  routes.get('/chats', (c) => {
    const archived = c.req.query('archived') === 'true';
    return c.json({ chats: deps.chats.list({ archived }).map(toChatDto) });
  });

  // A client that started a conversation offline names it; repeating the
  // request returns that conversation instead of making another.
  routes.post('/chats', async (c) => {
    // Older clients send no body at all; only a present one has to be JSON.
    const raw = await c.req.text();
    let body: unknown = {};
    if (raw.trim().length > 0) {
      try { body = JSON.parse(raw) as unknown; } catch { return badBody(c); }
    }
    const parsed = createChatSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);
    if (parsed.data.id === undefined) return c.json(toChatDto(deps.chats.create()), 201);
    const existing = deps.chats.get(parsed.data.id);
    return existing === undefined
      ? c.json(toChatDto(deps.chats.create(parsed.data.id)), 201)
      : c.json(toChatDto(existing), 200);
  });

  routes.post('/chats/archive-others', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = keepChatSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    try {
      const archived = deps.chats.archiveOthers(parsed.data.keepChatId);
      if (archived === undefined) return chatNotFound(c);
      return c.json({ archived });
    } catch (error) {
      if (error instanceof ChatArchiveBusyError) return chatBusy(c);
      throw error;
    }
  });

  routes.post('/chats/delete-others', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = keepChatSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    const deleted = deps.chats.deleteOthers(parsed.data.keepChatId);
    if (deleted === undefined) return chatNotFound(c);
    return c.json({ deleted });
  });

  routes.get('/chats/:id/local-target', (c) => {
    const machineId = deps.chats.getLocalTarget(c.req.param('id'));
    return machineId === undefined ? chatNotFound(c) : c.json({ machineId });
  });

  routes.put('/chats/:id/local-target', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = localTargetSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);
    try {
      const machineId = deps.chats.setLocalTarget(c.req.param('id'), parsed.data.machineId);
      return machineId === undefined ? chatNotFound(c) : c.json({ machineId });
    } catch (error) {
      if (error instanceof ChatLocalTargetUnavailableError) {
        return apiError(c, 409, 'local_target_unavailable', error.message);
      }
      throw error;
    }
  });

  routes.patch('/chats/:id', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    const id = c.req.param('id');
    let chat = deps.chats.get(id);
    if (chat === undefined) return chatNotFound(c);

    // Archive first so a busy refusal cannot leave another field from the same
    // PATCH partially applied. Restore follows the same path and is always allowed.
    if (parsed.data.archived !== undefined) {
      try {
        chat = deps.chats.setArchived(id, parsed.data.archived) ?? chat;
      } catch (error) {
        if (error instanceof ChatArchiveBusyError) return chatBusy(c);
        throw error;
      }
    }
    if (parsed.data.title !== undefined) chat = deps.chats.rename(id, parsed.data.title) ?? chat;
    if (parsed.data.pinned !== undefined) {
      chat = deps.chats.setPinned(id, parsed.data.pinned) ?? chat;
    }
    if (parsed.data.executionMode !== undefined) {
      chat = deps.chats.setExecutionMode(id, parsed.data.executionMode) ?? chat;
    }
    if (parsed.data.model !== undefined) {
      // The pair is the identity: a model without a provider keeps the chat's
      // current provider; both empty means "back to the global default".
      const provider = parsed.data.provider ?? chat.provider;
      chat = deps.chats.setModel(id, parsed.data.model, provider) ?? chat;
    }

    return c.json(toChatDto(chat));
  });

  // Registered before '/chats/:id', which would otherwise read "archived"
  // as a chat id and answer 404.
  routes.delete('/chats/archived', (c) => {
    return c.json({ deleted: deps.chats.deleteArchived() });
  });

  routes.delete('/chats/:id', (c) => {
    if (!deps.chats.delete(c.req.param('id'))) return chatNotFound(c);
    return c.body(null, 204);
  });

  routes.get('/chats/:id/fork-points', async (c) => {
    const points = await deps.sessionCommands.forkPoints(c.req.param('id'));
    if (points === undefined) return chatNotFound(c);
    return c.json({ points: points.map((point, index) => ({ number: index + 1, text: point.text })) });
  });

  routes.post('/chats/:id/commands', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = sessionCommandSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);
    try {
      const result = await deps.sessionCommands.execute(
        c.req.param('id'), parsed.data.command, parsed.data.argument ?? '',
      );
      if (result === undefined) return chatNotFound(c);
      if (result.kind === 'info') {
        const { stats, chat } = result;
        const usageStatus = stats.usageStatus ?? (stats.assistantMessages === 0 ? 'reported' : 'unavailable');
        const costStatus = stats.costStatus ?? (stats.assistantMessages === 0 ? 'estimated' : 'unavailable');
        const info: SessionInfoDTO = {
          chatId: chat.id, sessionId: stats.sessionId, mode: chat.executionMode ?? 'normal',
          selectedModel: chat.provider && chat.model ? { providerId: chat.provider, modelId: chat.model } : null,
          currentModel: stats.currentModel === undefined ? null : { ...stats.currentModel },
          lastUsedModel: stats.lastUsedModel === undefined ? null : { ...stats.lastUsedModel },
          scope: 'pi-session',
          context: stats.infoContext === undefined
            ? { tokens: null, contextWindow: null, percent: null } : { ...stats.infoContext },
          messages: { total: stats.totalMessages, user: stats.userMessages, assistant: stats.assistantMessages },
          tools: { calls: stats.toolCalls, results: stats.toolResults },
          tokens: usageStatus === 'unavailable' ? null : { ...stats.tokens },
          usageStatus,
          cost: costStatus === 'unavailable' ? null : stats.cost,
          costStatus,
        };
        return c.json({ kind: 'info', info, message: formatSessionInfo(info) });
      }
      if (result.kind === 'session') {
        const stats = result.stats;
        const context = stats.context === undefined
          ? 'Context: unavailable'
          : `Context: ${String(stats.context.tokens)} / ${String(stats.context.contextWindow)} tokens (${stats.context.percent.toFixed(1)}%)`;
        return c.json({ kind: result.kind, message: `${context}\nMessages: ${String(stats.totalMessages)}\nTokens: ${String(stats.tokens.total)}\nCost: $${stats.cost.toFixed(4)}` });
      }
      if (result.kind === 'export') return c.json({ kind: result.kind, path: result.path });
      if (result.kind === 'fork') return c.json({ kind: result.kind, chat: toChatDto(result.chat), draft: result.draft });
      if (result.kind === 'name') return c.json({ kind: result.kind, chat: toChatDto(result.chat) });
      return c.json({ kind: result.kind, message: 'Context compacted.' });
    } catch (error) {
      if (error instanceof SessionCommandBusyError) {
        return apiError(c, 409, 'run_in_progress', 'Wait for the current run to finish.');
      }
      if (error instanceof SessionCommandArgumentError) {
        return apiError(c, 400, 'invalid_field', error.message);
      }
      return apiError(c, 500, 'session_command_failed', parsed.data.command === 'info'
        ? 'Session information is unavailable.' : error instanceof Error ? error.message : 'Command failed.');
    }
  });

  routes.get('/chats/:id/messages', (c) => {
    const before = c.req.query('before');
    const limitParam = c.req.query('limit');
    const limit = limitParam === undefined ? undefined : Number(limitParam);
    if (limit !== undefined && !Number.isFinite(limit)) {
      return apiError(c, 400, 'invalid_field', 'limit must be a number.');
    }

    const chatId = c.req.param('id');
    const messages = deps.chats.getMessages(chatId, {
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    });
    if (messages === undefined) return chatNotFound(c);

    // A client mounting mid-run gets what already streamed, not a blank
    // bubble; only the first page carries it -- history pages have no "now".
    const live = before === undefined ? deps.runs.liveRun(chatId) : undefined;
    const pending = before === undefined ? deps.queuedMessages.list(chatId) : [];
    const queued = pending[0];
    const metadataOnly = c.req.query('attachments') === 'metadata';
    const projectAttachments = <T extends { attachments: { name: string; type: string; dataUri: string }[] }>(value: T): T => metadataOnly
      ? { ...value, attachments: value.attachments.map(attachment => ({ ...attachment, dataUri: '' })) }
      : value;
    return c.json({
      messages: messages.map(message => projectAttachments(toMessageDto(message))),
      ...(live === undefined ? {} : { live }),
      ...(pending.length === 0 ? {} : { pending: pending.map(message => projectAttachments(toQueuedMessageDto(message))) }),
      ...(queued === undefined ? {} : { queued: projectAttachments(toQueuedMessageDto(queued)) }),
    });
  });

  routes.post('/chats/:id/messages', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = sendSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    const chatId = c.req.param('id');
    const client = readClient(c);
    // The device this conversation is now being written from, for set_appearance.
    deps.appearance?.note(chatId, client?.appearance);
    const key = parsed.data.clientMessageId === undefined ? undefined : {
      clientMessageId: parsed.data.clientMessageId,
      fingerprint: messageFingerprint({
        text: parsed.data.text,
        expectedChat: parsed.data.expectedChat,
        attachments: parsed.data.attachments ?? [],
        filePaths: parsed.data.filePaths ?? [],
        delivery: parsed.data.delivery ?? 'steer',
        executionMode: parsed.data.executionMode ?? 'normal',
        localConnectionId: c.req.header(LOCAL_CONNECTION_HEADER) ?? '',
        client: client === undefined ? null : {
          kind: client.kind, platform: client.platform, timeZone: client.timeZone,
        },
      }),
    };
    // Reconcile before mutable chat/file/device checks. An accepted request stays
    // accepted after archive, file removal, queue editing or machine disconnect.
    if (key !== undefined) {
      const inspected = deps.messageDelivery.inspect(chatId, key, parsed.data.deliveryDeadline);
      if (inspected.kind === 'accepted') return c.json(toReceiptDto(inspected.receipt), 202);
      if (inspected.kind === 'mismatch') return apiError(c, 409, 'message_id_conflict', 'This message ID was already accepted with different input.');
      if (inspected.kind === 'expired') return apiError(c, 409, 'delivery_expired', 'The delivery window expired without accepting this message.');
    }
    const acceptedResponse = () => {
      if (key === undefined) throw new Error('Missing message delivery key');
      const inspected = deps.messageDelivery.inspect(chatId, key);
      if (inspected.kind !== 'accepted') throw new Error('Missing committed message receipt');
      return c.json(toReceiptDto(inspected.receipt), 202);
    };
    const requestedChat = deps.chats.get(chatId);
    if (requestedChat === undefined) return chatNotFound(c);
    if (requestedChat.archived) return chatArchived(c);
    if (parsed.data.expectedChat && (requestedChat.provider !== parsed.data.expectedChat.provider || requestedChat.model !== parsed.data.expectedChat.model)) {
      return apiError(c, 409, 'delivery_context_changed', 'The conversation model changed while this message was waiting. Its content remains saved on this device.');
    }

    // An @-mentioned file joins the run as a normal attachment, resolved
    // server-side so the bytes never round-trip through the client. The path
    // is the identifier now; the jail refuses the pathological ones.
    const referenced: { name: string; type: string; dataUri: string }[] = [];
    let attachmentBytes = (parsed.data.attachments ?? []).reduce(
      (total, attachment) => total + (dataUriByteLength(attachment.dataUri) ?? 0),
      0,
    );
    for (const filePath of parsed.data.filePaths ?? []) {
      let bytes;
      try {
        bytes = deps.files.read(filePath);
      } catch {
        bytes = undefined;
      }
      if (bytes === undefined) {
        return apiError(c, 404, 'not_found', `No such file: ${filePath}`);
      }
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        return apiError(c, 413, 'too_large', `Each attachment must be 25 MB or less: ${filePath}`);
      }
      attachmentBytes += bytes.length;
      if (attachmentBytes > MAX_ATTACHMENTS_TOTAL_BYTES) {
        return apiError(c, 413, 'too_large', 'Attachments must be 100 MB or less in total.');
      }
      const mime = mimeOf(filePath);
      referenced.push({
        name: filePath.split('/').at(-1) ?? filePath,
        type: mime,
        dataUri: `data:${mime};base64,${bytes.toString('base64')}`,
      });
    }

    // A stale tab or offline draft must not be silently redirected to another machine.
    if (c.req.header('x-pop-agent-chat-target') === 'expected') {
      const expected = c.req.header(LOCAL_CONNECTION_HEADER) ?? null;
      if (expected !== deps.chats.getLocalTarget(chatId)) {
        return apiError(c, 409, 'delivery_context_changed', 'The computer selected for this chat changed. Review the target before sending again.');
      }
      if (expected !== null && !deps.localConnections.knownAndEnabled(expected)) {
        return apiError(c, 409, 'local_connection_unknown', 'Access to the selected computer was revoked. Choose another target.');
      }
    }
    const selected = selectLocalConnection(c, deps.localConnections, client);
    if (!selected.ok) {
      return rejectLocalSelection(c, selected, client, deps.onRejectedLocalSelection);
    }
    // Large file resolution may cross the deadline. Recheck immediately before admission.
    if (key !== undefined && deps.messageDelivery.inspect(chatId, key, parsed.data.deliveryDeadline).kind === 'expired') {
      return apiError(c, 409, 'delivery_expired', 'The delivery window expired without accepting this message.');
    }
    const origin = {
      ...(client === undefined ? {} : { client }),
      ...(selected.connectionId === undefined ? {} : { localConnectionId: selected.connectionId }),
    };
    const result = deps.runs.startRun(
      chatId,
      parsed.data.text,
      [...sentAttachments(parsed.data.attachments), ...referenced],
      { ...origin, executionMode: parsed.data.executionMode ?? 'normal', ...(key === undefined ? {} : { deliveryKey: key }) },
    );
    if (!result.ok) {
      if (result.reason === 'chat_not_found') return chatNotFound(c);
      if (result.reason === 'chat_archived') return chatArchived(c);
      if (result.reason === 'llm_stopped') {
        if (key !== undefined) return acceptedResponse();
        return apiError(c, 503, 'llm_stopped', 'The LLM is stopped by the operator (Settings → Server).');
      }
      const queued = deps.queuedMessages.enqueue(chatId, {
        text: parsed.data.text,
        deliveryMode: parsed.data.delivery ?? 'steer',
        executionMode: parsed.data.executionMode ?? 'normal',
        attachments: sentAttachments(parsed.data.attachments),
        filePaths: parsed.data.filePaths ?? [],
        ...origin,
      }, key);
      if (!queued.ok) {
        if (queued.reason === 'chat_not_found') return chatNotFound(c);
        if (queued.reason === 'chat_archived') return chatArchived(c);
        return apiError(
          c,
          409,
          'queue_full',
          'This chat already has 1,024 pending messages.',
        );
      }
      if (key !== undefined) return acceptedResponse();
      return c.json(
        {
          queued: true as const,
          message: toQueuedMessageDto(queued.message),
          head: toQueuedMessageDto(queued.head),
        },
        202,
      );
    }

    // 202: accepted and started. The answer arrives on the stream.
    if (key !== undefined) return acceptedResponse();
    return c.json({ runId: result.runId, userMessageId: result.userMessageId }, 202);
  });

  const updateQueued = async (c: Context) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = sendSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);
    if (parsed.data.clientMessageId !== undefined || parsed.data.deliveryDeadline !== undefined || parsed.data.expectedChat !== undefined) {
      return apiError(c, 400, 'invalid_field', 'Delivery identity is only supported for message admission.');
    }
    let attachmentBytes = (parsed.data.attachments ?? []).reduce(
      (total, attachment) => total + (dataUriByteLength(attachment.dataUri) ?? 0),
      0,
    );
    for (const filePath of parsed.data.filePaths ?? []) {
      try {
        const bytes = deps.files.read(filePath);
        if (bytes === undefined) {
          return apiError(c, 404, 'not_found', `No such file: ${filePath}`);
        }
        if (bytes.length > MAX_ATTACHMENT_BYTES) {
          return apiError(c, 413, 'too_large', `Each attachment must be 25 MB or less: ${filePath}`);
        }
        attachmentBytes += bytes.length;
        if (attachmentBytes > MAX_ATTACHMENTS_TOTAL_BYTES) {
          return apiError(c, 413, 'too_large', 'Attachments must be 100 MB or less in total.');
        }
      } catch {
        return apiError(c, 404, 'not_found', `No such file: ${filePath}`);
      }
    }
    const chatId = c.req.param('id');
    if (chatId === undefined) return chatNotFound(c);
    const requestedId = c.req.param('messageId');
    const messageId = requestedId === undefined || requestedId.length === 0
      ? deps.queuedMessages.get(chatId)?.id
      : requestedId;
    if (messageId === undefined) {
      return apiError(c, 404, 'queue_not_found', 'This chat has no queued message.');
    }
    const updated = deps.queuedMessages.update(chatId, messageId, {
      text: parsed.data.text,
      attachments: sentAttachments(parsed.data.attachments),
      filePaths: parsed.data.filePaths ?? [],
      // Payload edits retain the original message origin and routing.
    });
    if (!updated.ok) {
      return updated.reason === 'chat_not_found'
        ? chatNotFound(c)
        : apiError(c, 404, 'queue_not_found', 'This chat has no queued message.');
    }
    return c.json({ message: toQueuedMessageDto(updated.message) });
  };
  routes.put('/chats/:id/queue', updateQueued);
  routes.put('/chats/:id/queue/:messageId', updateQueued);

  const cancelQueued = (c: Context) => {
    const chatId = c.req.param('id');
    if (chatId === undefined) return chatNotFound(c);
    const requestedId = c.req.param('messageId');
    const messageId = requestedId === undefined || requestedId.length === 0
      ? deps.queuedMessages.get(chatId)?.id
      : requestedId;
    if (messageId === undefined) {
      return apiError(c, 404, 'queue_not_found', 'This chat has no queued message.');
    }
    const removed = deps.queuedMessages.cancel(chatId, messageId);
    if (!removed.ok) {
      return removed.reason === 'chat_not_found'
        ? chatNotFound(c)
        : apiError(c, 404, 'queue_not_found', 'This chat has no queued message.');
    }
    return c.body(null, 204);
  };
  routes.delete('/chats/:id/queue', cancelQueued);
  routes.delete('/chats/:id/queue/:messageId', cancelQueued);

  routes.post('/chats/:id/stop', (c) => {
    const id = c.req.param('id');
    if (deps.chats.get(id) === undefined) return chatNotFound(c);
    const stopped = deps.runs.stopRun(id);
    deps.queuedMessages.drain(id);
    // On a voice call, Stop also means "stop talking": the answer being
    // spoken is dropped even when its run already finished.
    deps.voiceCalls?.silence(id);
    return c.json({ stopped });
  });

  routes.post('/chats/:id/confirm', async (c) => {
    const body = await readJson(c);
    if (body === undefined) return badBody(c);
    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) return schemaError(c, parsed.error);

    const id = c.req.param('id');
    if (deps.chats.get(id) === undefined) return chatNotFound(c);
    return c.json({ answered: deps.runs.resolveConfirm(id, parsed.data.runId, parsed.data.allow) });
  });

  routes.get('/recent-models', (c) => {
    return c.json({
      models: deps.chats.recentModels().map((entry) => ({
        provider: entry.provider,
        model: entry.model,
        usedAt: entry.usedAt,
      })),
    });
  });

  routes.get('/models', async (c) => {
    // The catalog is per provider (docs/specs/Spec-Pop-General.md §15); absent param means the
    // provider the next run would actually use.
    const provider = c.req.query('provider') ?? deps.providers.resolve().providerId;
    const catalog = await deps.providers.models(provider);
    return c.json({ models: catalog.models.map(toModelDto), source: catalog.source });
  });

  /** Trades the current session for a short-lived ticket EventSource can carry. */
  routes.post('/events/ticket', (c) => {
    const session = authenticatedSession(c, deps.auth);
    if (session === undefined) return apiError(c, 401, 'invalid_session', 'This request needs a valid session token.');
    return c.json({ ticket: deps.tickets.issue(session, eventStreamVersion(c)) });
  });

  routes.get('/events', (c) => {
    const grant = deps.tickets.consume(c.req.query('ticket'));
    if (grant === undefined || !deps.auth.isSessionCurrent(grant.session)) {
      return apiError(c, 401, 'invalid_session', 'This stream needs a fresh ticket.');
    }
    const { session, eventVersion } = grant;

    return streamSSE(c, async (stream) => {
      const pending = new SsePendingBuffer();
      let notify: (() => void) | undefined;
      let open = true;
      let unsubscribe = (): void => undefined;

      const close = (): void => {
        if (!open) return;
        open = false;
        unsubscribe();
        notify?.();
      };

      unsubscribe = deps.hub.subscribe((payload) => {
        if (!deps.auth.isSessionCurrent(session)) {
          close();
          return;
        }
        if (!pending.push(payload)) {
          // A slow connection cannot own unbounded server memory. SSE has no
          // replay, so close it; the client obtains a new ticket and snapshots.
          close();
          return;
        }
        notify?.();
      }, eventVersion);

      stream.onAbort(close);

      try {
        while (open) {
          while (pending.length > 0) {
            const payload = pending.shift();
            if (payload !== undefined) await stream.writeSSE({ data: payload });
          }
          if (!open) break;

          // Wake on the next event, or on the heartbeat. The heartbeat both
          // keeps proxies alive and bounds how long a revoked session remains.
          const woken = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              notify = undefined;
              resolve(false);
            }, HEARTBEAT_MS);
            notify = () => {
              clearTimeout(timer);
              notify = undefined;
              resolve(true);
            };
          });
          if (!woken && open) {
            if (!deps.auth.isSessionCurrent(session)) close();
            else await stream.write(':ka\n\n');
          }
        }
      } finally {
        close();
        unsubscribe();
      }
    });
  });

  return routes;
}

function chatNotFound(c: Context): Response {
  return apiError(c, 404, 'chat_not_found', 'That conversation does not exist.');
}

function chatArchived(c: Context): Response {
  return apiError(
    c,
    409,
    'chat_archived',
    'Restore this conversation before sending another message.',
  );
}

function chatBusy(c: Context): Response {
  return apiError(
    c,
    409,
    'chat_busy',
    'Wait for the current answer to finish and clear queued messages before archiving.',
  );
}

function toChatDto(chat: Chat | ChatSummary): ChatDTO {
  return {
    id: chat.id,
    title: chat.title,
    model: chat.model,
    provider: chat.provider,
    archived: chat.archived,
    pinned: chat.pinned,
    executionMode: chat.executionMode ?? 'normal',
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    preview: 'preview' in chat ? chat.preview : '',
  };
}

function toModelDto(model: ModelInfo): ModelDTO {
  return {
    id: model.id,
    ...(model.name === undefined ? {} : { name: model.name }),
    ...(model.context === undefined ? {} : { context: model.context }),
    ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
  };
}

function toReceiptDto(receipt: MessageReceipt): MessageReceiptResponse {
  const acceptance = receipt.acceptance;
  return {
    accepted: true,
    clientMessageId: receipt.clientMessageId,
    receipt: acceptance.kind === 'run'
      ? { kind: 'run', runId: acceptance.runId, userMessageId: acceptance.userMessageId }
      : acceptance.kind === 'queued'
        ? { kind: 'queued', queuedMessageId: acceptance.queuedMessageId }
        : { kind: 'llm_stopped', userMessageId: acceptance.userMessageId },
  };
}

function toQueuedMessageDto(message: QueuedMessage): QueuedMessageDTO {
  return {
    ...(message.clientMessageId === undefined ? {} : { clientMessageId: message.clientMessageId }),
    id: message.id,
    chatId: message.chatId,
    text: message.text,
    deliveryMode: message.deliveryMode,
    executionMode: message.executionMode,
    attachments: message.attachments,
    filePaths: message.filePaths,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };
}

function toMessageDto(message: Message): MessageDTO {
  return {
    ...(message.clientMessageId === undefined ? {} : { clientMessageId: message.clientMessageId }),
    id: message.id,
    chatId: message.chatId,
    role: message.role,
    ...a2aMessageOrigin(message.client),
    content: message.content,
    thinking: message.thinking,
    tools: message.tools.map((tool) => ({
      name: tool.name,
      status: tool.status,
      detail: tool.detail,
    })),
    attachments: message.attachments.map((attachment) => ({
      name: attachment.name,
      type: attachment.type,
      dataUri: attachment.dataUri,
      ...(attachment.voice === true ? { voice: true } : {}),
    })),
    createdAt: message.createdAt,
    ...(message.notice === undefined ? {} : { notice: message.notice }),
  };
}
