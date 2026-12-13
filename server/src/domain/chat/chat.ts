/**
 * The chat entities (docs/specs/Spec-Pop-General.md §6). Plain data owned by the domain: the
 * application layer works with these, and the interface layer maps them to the
 * wire DTOs, so renaming a field here never silently reshapes the API.
 */

export interface Chat {
  id: string;
  title: string;
  /** Model id chosen for this conversation; empty means "the default". */
  model: string;
  /**
   * Provider half of the model identity pair (docs/specs/Spec-Pop-General.md §15); empty means
   * "the default provider". Meaningful whenever `model` is.
   */
  provider: string;
  archived: boolean;
  /** Kept at the top of the list and exempt from bulk archiving. */
  pinned: boolean;
  /** Server-synchronized default for the next message from any device. */
  executionMode?: ExecutionMode;
  /** Path to pi's JSONL session. Empty until a real agent run happens. */
  piSessionId: string;
  /** Written by the service model with the title; Phase 4's memory reads it. */
  summary: string;
  /** False after a manual rename: the machine stops renaming this chat. */
  autoTitle: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A chat plus what the list needs to show without loading its messages. */
export interface ChatSummary extends Chat {
  preview: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

/** The tool-access policy fixed for one user turn. */
export type ExecutionMode = 'normal' | 'plan';

export type ToolStatus = 'start' | 'output' | 'done' | 'error';

/** What a tool call left behind, as rendered in a reloaded conversation. */
export interface ToolRecord {
  name: string;
  status: ToolStatus;
  detail: string;
}

/**
 * A file sent with a message (docs/specs/Spec-Pop-General.md §6, aw's shape). The data URI is the
 * payload itself -- stored with the message, rendered from there, and written
 * into the agent's workspace so its tools can open the file.
 */
export interface Attachment {
  name: string;
  type: string;
  dataUri: string;
  /**
   * A voice note's own recording. The message text is its transcript, which is
   * what the agent reads; the audio is kept only so the owner can play it back,
   * and is never archived to Files, written to the workspace or sent to a model.
   */
  voice?: boolean;
}

/** The attachments the agent and the Files archive may see: all but voice recordings. */
export function agentAttachments(attachments: readonly Attachment[]): Attachment[] {
  return attachments.filter((attachment) => attachment.voice !== true);
}

export interface ModelAttemptNotice {
  providerId: string;
  modelId: string;
  code: string;
  status?: number;
}

export type SystemNotice =
  | { kind: 'context-compacted' }
  | {
      kind: 'model-fallback';
      failed: ModelAttemptNotice;
      fallback: { providerId: string; modelId: string };
    }
  | { kind: 'run-failure'; failed: ModelAttemptNotice };

export interface Message {
  id: string;
  clientMessageId?: string;
  chatId: string;
  role: MessageRole;
  content: string;
  /** Reasoning that preceded the answer; empty for user messages. */
  thinking: string;
  tools: ToolRecord[];
  attachments: Attachment[];
  createdAt: string;
  /** Typed UI detail for system messages; their content remains readable without it. */
  notice?: SystemNotice;
  /**
   * Which client the user sent this from (docs/specs/Spec-Pop-General.md §13). Absent on every
   * assistant and system message -- those are born on the server -- and on
   * anything written before the field existed, where a value would be a guess
   * recorded as a fact.
   */
  client?: MessageClient;
}

/** How the sending device looked; its own setting, reported and never stored as a preference. */
export interface ClientAppearance {
  theme: string;
  /** What was on screen. */
  mode: 'light' | 'dark';
  /** What the owner chose; `system` resolves to `mode`. */
  choice: 'system' | 'light' | 'dark';
  /** Names the one tab that sent the message. Never shown to the model. */
  target: string;
}

/** Where a message came from. `ip` is for audit and never reaches the model. */
export interface MessageClient {
  /** Local pairing name at admission; never taken from request metadata. */
  a2aPeerName?: string;
  /** Present for clients that have an appearance to report: the web app, the installed app, Desktop. */
  appearance?: ClientAppearance;
  /** Validated IANA zone supplied by the device; not its clock. */
  timeZone?: string;
  kind: string;
  sidebarContext?: {
    browser: 'edge' | 'chrome' | 'chromium' | 'unknown';
    tabs?: { titles: string[]; activeIndex: number; omitted: number };
  };
  browserFamily?: 'edge' | 'firefox' | 'chromium' | 'safari';
  platform?: string;
  ip?: string;
}

export const DEFAULT_CHAT_TITLE = 'New chat';

const PREVIEW_LENGTH = 240;

/**
 * One line of plain words for the chat list. Messages are Markdown; shown raw,
 * the list reads as asterisks, pipes and backticks.
 */
export function chatPreview(content: string): string {
  const plain = content
    .slice(0, PREVIEW_LENGTH * 4)
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|[.,;:!?)]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();

  return plain.length > PREVIEW_LENGTH ? `${plain.slice(0, PREVIEW_LENGTH).trimEnd()}…` : plain;
}
