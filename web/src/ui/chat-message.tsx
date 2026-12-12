import { memo, useEffect, useState, type ReactNode } from 'react';
import { Pressable } from './controls';
import type { MessageDTO, ToolCallDTO } from '@pop-agent/shared';
import { t } from '../i18n';
import { useThinkingStore } from '../store/thinking';
import { ImagePreview, PdfPreview, PdfThumbnail } from './image-preview';
import { Markdown } from './markdown';
import { LoopCard } from './loop-card';
import { VoiceNote } from './voice-note';

/**
 * One turn of the conversation. The user's words go in a bubble on the right;
 * the assistant gets the full width, because its answer is the content and a
 * bubble around a page of markdown just wastes the screen.
 */
function ChatMessageView({
  message,
  onResend,
  resending = false,
  onChangeModel,
  systemTone = 'default',
  settled = false,
  localResend = false,
}: {
  message: Pick<MessageDTO, 'role' | 'content' | 'thinking' | 'tools' | 'attachments' | 'notice' | 'a2aAuthor' | 'a2aPeerName'>;
  onResend?: () => void;
  resending?: boolean;
  onChangeModel?: () => void;
  systemTone?: 'default' | 'info';
  /** Settled history enables syntax highlighting and stops unfinished Loop spinners. */
  settled?: boolean;
  localResend?: boolean;
}) {
  const showThinking = useThinkingStore((state) => state.show);

  // A run that failed or was stopped leaves this mark in the history
  // forever (docs/specs/Spec-Pop-General.md §6): quiet, centered, unmistakably not a reply.
  if (message.role === 'system') {
    if (message.notice?.kind === 'context-compacted') {
      return <TimelineEvent content={message.content} />;
    }
    if (message.notice?.kind === 'model-fallback') {
      const { failed, fallback } = message.notice;
      return (
        <SystemNoticeCard
          testId="message-fallback"
          title={t('chat.fallback.title', { model: modelLabel(failed) })}
          detail={t('chat.fallback.detail', {
            reason: failureReason(failed.code, failed.status),
            model: modelLabel(fallback),
          })}
          {...(onChangeModel === undefined ? {} : { onChangeModel })}
        />
      );
    }
    if (message.notice?.kind === 'run-failure') {
      const { failed } = message.notice;
      return (
        <SystemNoticeCard
          danger
          testId="message-failure"
          title={t('chat.failure.title', { model: modelLabel(failed) })}
          detail={failureReason(failed.code, failed.status)}
          {...(onResend === undefined ? {} : { onResend })}
          {...(onChangeModel === undefined ? {} : { onChangeModel })}
          resending={resending}
        />
      );
    }
    if (systemTone === 'info') return <TimelineEvent content={message.content} />;
    return (
      <div
        data-testid="message-system"
        className="flex min-w-0 flex-wrap items-center justify-center gap-3 text-center text-xs text-[var(--danger)]"
      >
        <span className="[overflow-wrap:anywhere]">{message.content}</span>
        {onResend === undefined ? null : (
          <ActionButton testId="message-resend" disabled={resending} onClick={onResend}>
            <span aria-hidden="true" className={resending ? 'animate-spin' : ''}>↻</span>
            {t(resending ? 'chat.resending' : 'chat.resend')}
          </ActionButton>
        )}
      </div>
    );
  }

  if (message.role === 'user') {
    // A voice note shows its recording; the words it became sit behind the arrow.
    const voiceNote = message.attachments.find((attachment) => attachment.voice === true);
    const attachments = message.attachments.filter((attachment) => attachment !== voiceNote);
    const peerLabel = message.a2aPeerName ? `A2A peer (${message.a2aPeerName}) → Pop`
      : message.a2aAuthor === 'owner' ? 'Remote user → Pop'
      : message.a2aAuthor === 'agent' ? 'Remote agent → Pop' : 'A2A peer → Pop';
    return (
      <div className="flex min-w-0 flex-col items-end gap-2" data-testid="message-user">
        {message.a2aAuthor ? <span className="text-xs text-[var(--muted)]" title={`Origin reported by the authenticated A2A peer: ${message.a2aAuthor}`}>{peerLabel}</span> : null}
        {voiceNote !== undefined ? (
          <VoiceNote src={voiceNote.dataUri} transcript={message.content} />
        ) : message.content.length > 0 ? (
          <div className={`max-w-[85%] rounded-2xl rounded-br-sm px-4 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] ${message.a2aAuthor
            ? 'bg-[var(--notice-bg)] text-[var(--screen-fg)] ring-1 ring-inset ring-[var(--notice-border)]'
            : 'user-bubble bg-[var(--accent)] text-[var(--accent-fg)]'}`}>
            {message.content}
          </div>
        ) : null}
        {attachments.length > 0 ? <Attachments attachments={attachments} /> : null}
        {onResend ? <ActionButton offlineLocal={localResend} testId="message-resend" disabled={resending} onClick={onResend}>{t(resending ? 'chat.resending' : 'chat.resend')}</ActionButton> : null}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="message-assistant">
      {showThinking && message.thinking.length > 0 ? (
        <ThinkingCard text={message.thinking} answered={message.content.length > 0} />
      ) : null}

      {showThinking && message.tools.length > 0 ? (
        <ToolTimeline
          tools={message.tools}
          settled={settled}
          interrupted={/interrupted by a server restart/i.test(message.content)}
        />
      ) : null}

      {message.content.length > 0 ? (
        <div className="assistant-reply text-[var(--screen-fg)]">
          <Markdown text={message.content} streaming={!settled} />
        </div>
      ) : null}
    </div>
  );
}

function TimelineEvent({ content }: { content: string }) {
  return (
    <div
      data-testid="message-system"
      className="flex w-full min-w-0 items-center justify-center gap-3 text-center text-xs text-[var(--muted)]"
    >
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-[var(--border)]" />
      <span className="[overflow-wrap:anywhere]">{content}</span>
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-[var(--border)]" />
    </div>
  );
}

/** Historical rows keep their object identity while only the live answer changes. */
export const ChatMessage = memo(ChatMessageView);

function modelLabel(model: { providerId: string; modelId: string }): string {
  return model.modelId.length === 0
    ? model.providerId
    : `${model.providerId} · ${model.modelId}`;
}

function failureReason(code: string, status?: number): string {
  if (status === 401 || code === 'provider_not_configured') return t('chat.failure.auth');
  if (status === 402) return t('chat.failure.quota');
  if (status === 403) return t('chat.failure.access');
  if (status === 404) return t('chat.failure.modelUnavailable');
  if (status === 408 || code === 'attempt_timeout') return t('chat.failure.timeout');
  if (status === 429) return t('chat.failure.rateLimit');
  if (status !== undefined && status >= 500) return t('chat.failure.unavailable');
  if (code === 'network_error') return t('chat.failure.network');
  return t('chat.failure.technical', { code });
}

function SystemNoticeCard({
  testId,
  title,
  detail,
  danger = false,
  onResend,
  onChangeModel,
  resending = false,
}: {
  testId: string;
  title: string;
  detail: string;
  danger?: boolean;
  onResend?: () => void;
  onChangeModel?: () => void;
  resending?: boolean;
}) {
  return (
    <div
      data-testid={testId}
      role={danger ? 'alert' : 'status'}
      className={`min-w-0 rounded-lg border bg-[var(--panel-bg)] p-3 [overflow-wrap:anywhere] ${
        danger ? 'border-[var(--danger)]' : 'border-[var(--border)]'
      }`}
    >
      <p className="text-sm font-medium text-[var(--screen-fg)]">{title}</p>
      <p className="mt-1 text-xs text-[var(--muted)]">{detail}</p>
      {onResend === undefined && onChangeModel === undefined ? null : (
        <div className="mt-3 flex flex-wrap gap-2">
          {onResend === undefined ? null : (
            <ActionButton testId="message-resend" disabled={resending} onClick={onResend}>
              <span aria-hidden="true" className={resending ? 'animate-spin' : ''}>↻</span>
              {t(resending ? 'chat.resending' : 'chat.tryAgain')}
            </ActionButton>
          )}
          {onChangeModel === undefined ? null : (
            <ActionButton testId="message-change-model" onClick={onChangeModel}>
              {t('chat.changeModel')}
            </ActionButton>
          )}
        </div>
      )}
    </div>
  );
}

function ActionButton({
  testId,
  offlineLocal = false,
  disabled = false,
  onClick,
  children,
}: {
  testId: string;
  offlineLocal?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      type="button"
      data-testid={testId}
      data-offline-local={offlineLocal ? "true" : undefined}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--screen-fg)] hover:bg-[var(--hover-overlay)] disabled:opacity-60"
    >
      {children}
    </Pressable>
  );
}

/**
 * What was sent along with the words (aw's split): images render as
 * thumbnails, everything else as a named chip. Tapping an image opens it in a
 * full-screen preview without duplicating the attachment in persistent state.
 */
function Attachments({ attachments }: { attachments: MessageDTO['attachments'] }) {
  const [preview, setPreview] = useState<{ kind: 'image' | 'pdf'; attachment: MessageDTO['attachments'][number] }>();
  const images = attachments.filter((entry) => entry.type.startsWith('image/') && entry.dataUri !== '');
  const pdfs = attachments.filter((entry) => entry.type === 'application/pdf' && entry.dataUri !== '');
  const files = attachments.filter((entry) =>
    (!entry.type.startsWith('image/') && entry.type !== 'application/pdf') || entry.dataUri === '');

  return (
    <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-2" data-testid="message-attachments">
      {images.map((image, index) => (
        <Pressable key={`${image.name}-${String(index)}`} type="button" aria-label={`${t('files.preview')}: ${image.name}`} onClick={() => setPreview({ kind: 'image', attachment: image })} className="max-w-full rounded-xl">
          <img src={image.dataUri} alt={image.name} className="max-h-72 max-w-full rounded-xl object-contain" />
        </Pressable>
      ))}
      {preview?.kind === 'image' ? <ImagePreview src={preview.attachment.dataUri} name={preview.attachment.name} onClose={() => setPreview(undefined)} /> : null}
      {preview?.kind === 'pdf' ? <PdfPreview src={preview.attachment.dataUri} name={preview.attachment.name} onClose={() => setPreview(undefined)} /> : null}
      {pdfs.map((pdf, index) => (
        <PdfThumbnail
          key={`${pdf.name}-${String(index)}`}
          src={pdf.dataUri}
          name={pdf.name}
          onOpen={() => setPreview({ kind: 'pdf', attachment: pdf })}
        />
      ))}
      {files.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          {files.map((file, index) => (
            <span
              key={`${file.name}-${String(index)}`}
              className="inline-flex max-w-64 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--panel-bg)] px-2 py-1 text-xs text-[var(--muted)]"
            >
              <span className="truncate">{file.name}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Reasoning, shown but out of the way: it opens while it is the only thing
 * happening and folds itself once the answer starts, which is the moment it
 * stops being what the reader wants.
 */
function ThinkingCard({ text, answered }: { text: string; answered: boolean }) {
  const [open, setOpen] = useState(!answered);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    if (answered && !pinned) setOpen(false);
  }, [answered, pinned]);

  return (
    <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--panel-bg)]" data-testid="thinking-card">
      <Pressable
        type="button"
        data-testid="thinking-toggle"
        aria-expanded={open}
        onClick={() => {
          setPinned(true);
          setOpen((value) => !value);
        }}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[var(--muted)] hover:bg-[var(--hover-overlay)]"
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        {t('chat.thinking')}
      </Pressable>
      {open ? (
        <p
          data-testid="thinking-text"
          className="px-3 pb-3 text-sm whitespace-pre-wrap text-[var(--muted)] italic [overflow-wrap:anywhere]"
        >
          {text}
        </p>
      ) : null}
    </div>
  );
}

function ToolTimeline({ tools, interrupted, settled }: { tools: ToolCallDTO[]; interrupted: boolean; settled: boolean }) {
  const timeline: ReactNode[] = [];
  let start = 0;
  tools.forEach((tool, index) => {
    if (tool.name !== 'run_loop') return;
    if (index > start) timeline.push(<ToolGroups key={`tools-${String(start)}`} tools={tools.slice(start, index)} interrupted={interrupted} />);
    timeline.push(<LoopCard key={`loop-${String(index)}`} tool={tool} interrupted={interrupted || settled} />);
    start = index + 1;
  });
  if (start < tools.length) timeline.push(<ToolGroups key={`tools-${String(start)}`} tools={tools.slice(start)} interrupted={interrupted} />);
  return timeline;
}

/** Preserve existing grouping, but never move a tool across a Loop call. */
function ToolGroups({ tools, interrupted }: { tools: ToolCallDTO[]; interrupted: boolean }) {
  const delegated = tools.filter((tool) => tool.name === 'delegate_worker');
  const ordinary = tools.filter((tool) => tool.name !== 'delegate_worker');
  const groups = [
    ...(ordinary.length > 0
      ? [{ kind: 'ordinary' as const, tools: ordinary, firstIndex: tools.findIndex((tool) => tool.name !== 'delegate_worker') }]
      : []),
    ...(delegated.length > 0
      ? [{ kind: 'delegated' as const, tools: delegated, firstIndex: tools.findIndex((tool) => tool.name === 'delegate_worker') }]
      : []),
  ].sort((left, right) => left.firstIndex - right.firstIndex);

  return groups.map((group) =>
    group.kind === 'delegated' ? (
      <SubagentsCard key={group.kind} tools={group.tools} interrupted={interrupted} />
    ) : (
      <ToolCards key={group.kind} tools={group.tools} interrupted={interrupted} />
    ),
  );
}

/** Worker delegation stays visible without mixing its progress into ordinary tools. */
function SubagentsCard({ tools, interrupted }: { tools: ToolCallDTO[]; interrupted: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--panel-bg)]"
      data-testid="subagents-card"
    >
      <Pressable
        type="button"
        data-testid="subagents-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[var(--muted)] hover:bg-[var(--hover-overlay)]"
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="min-w-0 flex-1 truncate">{t('chat.subagents')}</span>
        <ToolStatusMark tools={tools} interrupted={interrupted} />
      </Pressable>

      {open ? (
        <div className="flex min-w-0 flex-col gap-2 px-3 pb-3">
          {tools.map((tool, index) => (
            <pre
              key={`${tool.name}-${String(index)}`}
              data-testid="subagent-output"
              className="max-w-full overflow-x-auto rounded bg-[var(--input-bg)] p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {tool.detail}
            </pre>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Consecutive calls collapse into one card, so six greps read as "Ran 6 tools". */
function ToolCards({ tools, interrupted }: { tools: ToolCallDTO[]; interrupted: boolean }) {
  const [open, setOpen] = useState(false);
  const grouped = tools.length > 1;

  return (
    <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--panel-bg)]" data-testid="tool-card">
      <Pressable
        type="button"
        data-testid="tool-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[var(--muted)] hover:bg-[var(--hover-overlay)]"
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span
          data-testid="tool-name"
          className="min-w-0 flex-1 truncate font-mono text-[var(--muted)]"
        >
          {grouped ? t('chat.ranTools', { count: tools.length }) : (tools[0]?.name ?? '')}
        </span>
        <ToolStatusMark tools={tools} interrupted={interrupted} />
      </Pressable>

      {open ? (
        <div className="flex min-w-0 flex-col gap-2 px-3 pb-3">
          {tools.map((tool, index) => (
            <div key={`${tool.name}-${String(index)}`} className="flex min-w-0 flex-col gap-1">
              <span className="font-mono text-xs text-[var(--muted)] [overflow-wrap:anywhere]">{tool.name}</span>
              <pre
                data-testid="tool-output"
                className="max-w-full overflow-x-auto rounded bg-[var(--input-bg)] p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
              >
                {tool.detail}
              </pre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ToolStatusMark({ tools, interrupted }: { tools: ToolCallDTO[]; interrupted: boolean }) {
  const last = tools[tools.length - 1];
  if (last === undefined) return null;

  if (last.status === 'error') {
    return <span className="text-xs text-[var(--danger)]">{t('chat.toolFailed')}</span>;
  }
  if (last.status === 'done') {
    return <span className="text-xs text-[var(--success)]">✓</span>;
  }
  if (interrupted) {
    return (
      <span data-testid="tool-interrupted" className="text-xs text-[var(--muted)]">
        {t('chat.toolInterrupted')}
      </span>
    );
  }
  return <Spinner />;
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-3 w-3 animate-spin rounded-full border border-[var(--muted)] border-t-transparent"
    />
  );
}
