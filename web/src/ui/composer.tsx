import { healthMonitor } from '../services/health';
import { OutboxUnavailable } from '../services/outbox';
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { AttachmentDTO, ExecutionMode, MessageDelivery, QueuedMessageDTO, SessionCommandName } from '@pop-agent/shared';
import { t } from '../i18n';
import { ApiError } from '../services/api';
import { appendComposerHistory, readComposerHistory } from '../services/composer-history';
import { shouldAttachPastedText, pastedTextAttachment } from '../services/pasted-text';
import { providersService } from '../services/providers';
import { flattenFiles, useFilesStore } from '../store/files';
import { useThinkingStore } from '../store/thinking';
import { useNotificationsStore } from '../store/notifications';
import { useVoiceCallStore } from '../store/voice-call';
import {
  ModelMenu,
  SlashMenu,
  parseComposerDelivery,
  slashCommands,
  type ModelChoice,
  type SlashCommand,
} from './slash-menu';
import { ComposerActions } from './composer-actions';
import { FileInput, ModelPicker, TextArea, Pressable } from './controls';

/**
 * The composer keeps send/stop and an action menu in its bottom row. Enter sends,
 * Shift+Enter breaks a line, Escape stops a run. Files arrive through the
 * picker, paste, or by dropping them anywhere on the composer; images show a
 * thumbnail chip, everything else a file chip. The per-file cap applies here
 * before a byte leaves the phone.
 *
 * The draft is kept per chat in localStorage: half-written messages survive a
 * reload, a tab switch, and the phone deciding to reclaim the page.
 */

const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
const MAX_ATTACH_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_ATTACHMENTS = 8;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export function Composer({
  chatId,
  busy,
  locked = false,
  editRequest,
  onSend,
  onUpdateQueued,
  onEditingDone,
  onStop,
  onNewChat,
  models,
  activeProvider,
  activeModel,
  currentProvider,
  currentProviderLabel,
  currentModel,
  onShowSystemMessage,
  onCommand,
  executionMode,
  onSetExecutionMode,
  onSetModel,
  modelPickerRequest = 0,
  quoteRequest,
  onVoiceDraft,
  onSendVoice,
}: {
  chatId: string;
  busy: boolean;
  locked?: boolean;
  editRequest?: QueuedMessageDTO;
  onSend: (
    text: string,
    attachments: AttachmentDTO[],
    filePaths?: string[],
    delivery?: MessageDelivery,
    executionMode?: ExecutionMode,
  ) => Promise<void>;
  /** Saves the raw recording durably; transcription belongs to the outbox. */
  onSendVoice?: (text: string, attachments: AttachmentDTO[], filePaths: string[], recording: AttachmentDTO, executionMode: ExecutionMode) => Promise<void>;
  onUpdateQueued: (messageId: string, text: string, attachments: AttachmentDTO[], filePaths?: string[]) => Promise<void>;
  onEditingDone: () => void;
  onStop: () => void;
  onNewChat: () => void;
  models: ModelChoice[];
  activeProvider: string;
  activeModel: string;
  /** The effective pair after resolving the chat override or global default. */
  currentProvider: string;
  currentProviderLabel: string;
  currentModel: string;
  onShowSystemMessage: (message: string) => void;
  onCommand?: (command: SessionCommandName, argument: string) => Promise<void>;
  executionMode: ExecutionMode;
  onSetExecutionMode: (executionMode: ExecutionMode) => Promise<void>;
  onSetModel: (model: string, provider: string) => Promise<void>;
  modelPickerRequest?: number;
  quoteRequest?: {chatId:string; text:string; id:string};
  /**
   * A recording that is being transcribed, for the chat to show at once as a
   * voice note; undefined when it was sent or failed.
   */
  onVoiceDraft?: (recording: AttachmentDTO | undefined) => void;
}) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<AttachmentDTO[]>([]);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [voice, setVoice] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [sending, setSending] = useState(false);
  const [planPending, setPlanPending] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState<string | undefined>(undefined);
  const showThinking = useThinkingStore((state) => state.show);
  const toggleThinking = useThinkingStore((state) => state.toggle);
  const notify = useNotificationsStore((state) => state.notify);
  const callAvailable = useVoiceCallStore((state) => state.available);
  const callStatus = useVoiceCallStore((state) => state.status);
  const refreshCall = useVoiceCallStore((state) => state.refresh);
  const startCall = useVoiceCallStore((state) => state.start);
  const endCall = useVoiceCallStore((state) => state.hangUp);
  const silenceCall = useVoiceCallStore((state) => state.silence);
  // On a call, Stop is also how the owner interrupts the voice: the
  // microphone is closed while it speaks, so talking over it does nothing.
  const callSpeaking = useVoiceCallStore((state) => state.status === 'active' && state.chatId === chatId && state.speaking);
  // The chat's own Stop cancels the run and, on the server, silences the
  // call. With no run left there is only the voice to silence.
  const stopAll = (): void => {
    if (busy) onStop();
    else void silenceCall();
  };
  // Whether calls are allowed can change in Settings between two visits.
  useEffect(() => { void refreshCall(); }, [chatId, refreshCall]);
  // @-mentions: files already in Files, attached by reference (no re-upload).
  // The path is the identifier the server gets; the name is what the menu and
  // the chip show.
  const [mentions, setMentions] = useState<{ path: string; name: string }[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | undefined>(undefined);
  // Slash commands: a "/" as the very first character opens the command menu.
  const [slashQuery, setSlashQuery] = useState<string | undefined>(undefined);
  // Picking /model swaps the command menu for the model list, same spot.
  const [slashMode, setSlashMode] = useState<'commands' | 'models'>('commands');
  const [slashActive, setSlashActive] = useState(0);
  // The mention pool is the Files tree the whole app shares, flattened to its
  // files; the store fetches it once and keeps every pane in step.
  const filesTree = useFilesStore((state) => state.tree);
  const reloadFiles = useFilesStore((state) => state.reload);
  const mentionCaret = useRef(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    // A focused field alone also matches a hardware keyboard. Ignore pinch zoom
    // and small viewport changes (browser chrome) when detecting a soft keyboard.
    const update = () => setKeyboardOpen(viewport.scale === 1 && window.innerHeight - viewport.height > 120);
    update();
    viewport.addEventListener('resize', update);
    return () => viewport.removeEventListener('resize', update);
  }, []);
  const picker = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const voiceJob = useRef(false);
  const discardRef = useRef(false);
  // Live mirrors, because MediaRecorder.onstop closes over stale state (aw's
  // fix): what was typed or attached DURING the recording must survive it.
  const textRef = useRef('');
  const attachmentsRef = useRef<AttachmentDTO[]>([]);
  const mentionsRef = useRef<{ path: string; name: string }[]>([]);
  const autoSendRef = useRef(false);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef<number | undefined>(undefined);
  const historyDraftRef = useRef('');
  const storageKey = `pop-agent.draft.${chatId}`;

  textRef.current = text;
  attachmentsRef.current = attachments;
  mentionsRef.current = mentions;

  useEffect(() => {
    try {
      const saved=localStorage.getItem(storageKey) ?? '';
      setText(saved);textRef.current=saved;
    } catch {
      setText('');textRef.current='';
    }
    historyRef.current = readComposerHistory(chatId);
    historyIndexRef.current = undefined;
    historyDraftRef.current = '';
    setAttachments([]);
    setMentions([]);
    setMentionQuery(undefined);
    setSlashQuery(undefined);
    setSlashMode('commands');
    setNotice(undefined);
    setEditingQueuedId(undefined);
  }, [chatId, storageKey]);

  useEffect(() => {
    if (editRequest === undefined) {
      setEditingQueuedId(undefined);
      return;
    }
    persist(editRequest.text);
    setAttachments(editRequest.attachments);
    setMentions(
      editRequest.filePaths.map((path) => ({ path, name: path.split('/').at(-1) ?? path })),
    );
    setEditingQueuedId(editRequest.id);
    queueMicrotask(() => area.current?.focus());
  }, [editRequest]);

  const quotedRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!quoteRequest || quoteRequest.chatId !== chatId || quotedRequest.current === quoteRequest.id) return;
    quotedRequest.current = quoteRequest.id;
    const quote = quoteRequest.text.split('\n').map(line=>`> ${line}`).join('\n');
    const next = `${textRef.current}${textRef.current ? '\n\n' : ''}${quote}\n\n`;
    persist(next);textRef.current=next;
    setMentionQuery(undefined);setSlashQuery(undefined);setSlashMode('commands');
    queueMicrotask(()=>{const field=area.current;if(field){field.focus();field.setSelectionRange(next.length,next.length);}});
  }, [chatId, quoteRequest]);

  useEffect(() => {
    const element = area.current;
    if (element === null) return;
    // Grow with the content, but never past a third of the screen. scrollHeight
    // excludes the border, which height (border-box) includes — without adding
    // it back the box sits 2px short and a scrollbar shows on a single line.
    element.style.height = 'auto';
    const border = element.offsetHeight - element.clientHeight;
    const wanted = element.scrollHeight + border;
    const max = window.innerHeight / 3;
    element.style.height = `${String(Math.min(wanted, max))}px`;
    // The scrollbar belongs only to the capped state, like aw's composer.
    element.style.overflowY = wanted > max ? 'auto' : 'hidden';
  }, [text]);

  function persist(value: string): void {
    setText(value);textRef.current=value;
    try {
      if (value.length > 0) localStorage.setItem(storageKey, value);
      else localStorage.removeItem(storageKey);
    } catch {
      // storage denied; the draft simply will not survive a reload
    }
  }

  function remember(value: string): void {
    historyRef.current = appendComposerHistory(chatId, value);
    historyIndexRef.current = undefined;
    historyDraftRef.current = '';
  }

  function recallHistory(direction: 'older' | 'newer'): void {
    const history = historyRef.current;
    if (history.length === 0) return;

    const current = historyIndexRef.current;
    if (direction === 'older') {
      if (current === undefined) {
        historyDraftRef.current = text;
        historyIndexRef.current = history.length - 1;
      } else {
        historyIndexRef.current = Math.max(0, current - 1);
      }
      persist(history[historyIndexRef.current] ?? text);
    } else {
      if (current === undefined) return;
      if (current < history.length - 1) {
        historyIndexRef.current = current + 1;
        persist(history[historyIndexRef.current] ?? text);
      } else {
        historyIndexRef.current = undefined;
        persist(historyDraftRef.current);
      }
    }
    queueMicrotask(() => {
      const element = area.current;
      if (element !== null) element.setSelectionRange(element.value.length, element.value.length);
    });
  }

  function updateMention(value: string, caret: number): void {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (match?.[1] === undefined) {
      setMentionQuery(undefined);
      return;
    }
    mentionCaret.current = caret;
    setMentionQuery(match[1]);
    if (filesTree === undefined) void reloadFiles();
  }

  function updateSlash(value: string, caret: number): void {
    // Slash commands live at position zero only -- a "/" mid-sentence is prose.
    const before = value.slice(0, caret);
    const match = /^\/([a-z]*)$/.exec(before);
    setSlashMode('commands');
    setSlashQuery(match?.[1]);
  }

  function pickSlash(command: SlashCommand): void {
    if (command.name === 'help') {
      // The menu with every description IS the help: reopen it unfiltered.
      persist('/');
      setSlashQuery('');
      setSlashActive(0);
      area.current?.focus();
      return;
    }
    if (command.name === 'queue' || command.name === 'loop') {
      persist(`/${command.name} `);
      setSlashQuery(undefined);
      area.current?.focus();
      return;
    }
    if (['compact', 'session', 'info', 'name', 'export', 'fork'].includes(command.name)) {
      persist(`/${command.name} `);
      setSlashQuery(undefined);
      area.current?.focus();
      return;
    }
    persist('');
    setSlashQuery(undefined);
    area.current?.focus();
    if (command.name === 'new') onNewChat();
    if (command.name === 'model') {
      setSlashMode('models');
      setSlashActive(0);
    }
  }

  async function selectModel(choice: ModelChoice): Promise<void> {
    await onSetModel(choice.model, choice.provider);
    const provider =
      choice.provider.length > 0
        ? choice.providerLabel ?? choice.provider
        : currentProviderLabel || currentProvider;
    const model = choice.model.length > 0 ? choice.model : currentModel;
    onShowSystemMessage(
      provider.length === 0 || model.length === 0
        ? t('chat.currentModelUnavailable')
        : t('chat.currentModel', { provider, model }),
    );
  }

  function pickModel(choice: ModelChoice): void {
    setSlashMode('commands');
    setSlashQuery(undefined);
    void selectModel(choice);
    area.current?.focus();
  }

  const slashMatches =
    slashQuery === undefined
      ? []
      : slashCommands().filter((command) => command.name.startsWith(slashQuery.toLowerCase()));

  function pickMention(file: { path: string; name: string }): void {
    const caret = mentionCaret.current;
    const query = mentionQuery ?? '';
    const next = `${text.slice(0, caret - query.length)}${file.name} ${text.slice(caret)}`;
    persist(next);
    setMentions((current) =>
      current.some((entry) => entry.path === file.path) ? current : [...current, file],
    );
    setMentionQuery(undefined);
    area.current?.focus();
  }

  const mentionMatches =
    mentionQuery === undefined
      ? []
      : flattenFiles(filesTree ?? [])
          .map((node) => ({ path: node.path, name: node.name }))
          .filter((file) => file.name.toLowerCase().includes(mentionQuery.toLowerCase()))
          .slice(0, 6);

  function addFiles(files: FileList | readonly File[] | null): void {
    if (files === null) return;
    setNotice(undefined);
    let plannedCount = attachments.length;
    let plannedBytes = attachments.reduce(
      (total, attachment) => total + dataUriPayloadBytes(attachment.dataUri),
      0,
    );
    for (const file of Array.from(files)) {
      // An audio file is a voice note that arrived as a file (aw's routing):
      // it goes to transcription, not to the attachment tray.
      if (file.type.startsWith('audio/')) {
        if (file.size > MAX_AUDIO_BYTES) {
          setNotice(t('chat.audioTooLarge', { name: file.name }));
          continue;
        }
        if (voice !== 'idle' || voiceJob.current) {
          setNotice(t('chat.audioOneAtATime'));
          continue;
        }
        voiceJob.current = true;
        setVoice('transcribing');
        readAsDataUri(
          file,
          (dataUri) => void transcribe(dataUri, file.name),
          () => {
            voiceJob.current = false;
            setVoice('idle');
            setNotice(t('chat.transcribeFailed', { message: '' }));
          },
        );
        continue;
      }
      if (plannedCount >= MAX_ATTACHMENTS) {
        setNotice(t('chat.attachCount'));
        continue;
      }
      if (file.size > MAX_ATTACH_BYTES) {
        setNotice(t('chat.attachTooLarge', { name: file.name }));
        continue;
      }
      if (plannedBytes + file.size > MAX_ATTACH_TOTAL_BYTES) {
        setNotice(t('chat.attachTotalTooLarge'));
        continue;
      }
      plannedCount += 1;
      plannedBytes += file.size;
      readAsDataUri(file, (dataUri) => {
        const attachment: AttachmentDTO = {
          name: file.name,
          type: file.type.length > 0 ? file.type : 'application/octet-stream',
          dataUri,
        };
        setAttachments((current) =>
          current.length >= MAX_ATTACHMENTS ? current : [...current, attachment],
        );
      });
    }
  }

  async function transcribe(dataUri: string, name: string): Promise<void> {
    voiceJob.current = true;
    setVoice('transcribing');
    // The note has left the composer: whatever was typed or attached goes with
    // it, the composer is free again, and the chat shows the recording while
    // its words are being worked out.
    const typed = textRef.current.trim();
    const sentAttachments = attachmentsRef.current;
    const sentMentions = mentionsRef.current;
    const recording: AttachmentDTO = { name, type: /^data:([^;,]+)/.exec(dataUri)?.[1] ?? 'audio/webm', dataUri, voice: true };
    if (onSendVoice) {
      let stored = true;
      try {
        if (sentAttachments.length + sentMentions.length >= MAX_ATTACHMENTS ||
          sentAttachments.reduce((bytes, item) => bytes + dataUriPayloadBytes(item.dataUri), 0) + dataUriPayloadBytes(dataUri) > MAX_ATTACH_TOTAL_BYTES) {
          throw new Error(t('chat.delivery.tooManyForRecording'));
        }
        await onSendVoice(typed, sentAttachments, sentMentions.map(item => item.path), recording, executionMode);
        if (textRef.current.trim() === typed) persist('');
        setAttachments(current => current.filter(item => !sentAttachments.includes(item)));
        setMentions(current => current.filter(item => !sentMentions.includes(item)));
      } catch (error) {
        if (error instanceof OutboxUnavailable) stored = false;
        else {
          // Keep the newly recorded audio too, not just the previous draft.
          setAttachments(current => [...current, recording]);
          setNotice(error instanceof Error ? error.message : t('chat.delivery.storageUnavailable'));
        }
      }
      // A device that cannot store the recording transcribes and sends it the
      // direct way below, exactly as before the outbox.
      if (stored) { voiceJob.current = false; setVoice('idle'); return; }
    }
    persist('');
    setAttachments([]);
    setMentions([]);
    onVoiceDraft?.(recording);
    // On failure nothing is lost: the words come back in front of anything
    // typed meanwhile, and the tray is refilled unless it was reused.
    const restore = (words: string): void => {
      persist([words, textRef.current.trim()].filter((part) => part.length > 0).join('\n'));
      setAttachments((current) => (current.length === 0 ? sentAttachments : current));
      setMentions((current) => (current.length === 0 ? sentMentions : current));
    };
    autoSendRef.current = false;
    try {
      const result = await providersService.transcribe(dataUri);
      if (!result.ok || result.text === undefined) {
        restore(typed);
        setNotice(t('chat.transcribeFailed', { message: result.message ?? '' }));
        return;
      }
      const merged = typed.length > 0 ? `${typed}\n${result.text}` : result.text;
      // A voice note is meant to be sent: the transcript (with any typed draft
      // in front of it) goes to the chat automatically (docs/specs/Spec-Pop-General.md §14).
      try {
        await onSend(
          merged,
          withVoiceNote(sentAttachments, sentMentions.length, dataUri, name),
          sentMentions.map((m) => m.path),
          'steer',
          executionMode,
        );
      } catch (error) {
        // The transcription succeeded; it is the send/queue that failed. Put
        // the merged words into the durable draft instead of misreporting a
        // transcription failure or dropping the voice note.
        restore(merged);
        setNotice(sendFailureNotice(error));
        return;
      }
      remember(merged);
    } catch {
      restore(typed);
      setNotice(t('chat.transcribeFailed', { message: '' }));
    } finally {
      voiceJob.current = false;
      setVoice('idle');
      onVoiceDraft?.(undefined);
    }
  }

  /** Throws the recording in flight away: nothing is transcribed or sent. */
  function discardRecording(): void {
    discardRef.current = true;
    recorder.current?.stop();
  }

  async function toggleRecording(): Promise<void> {
    if (voice === 'recording') {
      recorder.current?.stop();
      return;
    }
    if (typeof MediaRecorder === 'undefined' || navigator.mediaDevices === undefined) {
      setNotice(t('chat.micUnavailable'));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((candidate) =>
        MediaRecorder.isTypeSupported(candidate),
      );
      const recording = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recording.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recording.onerror = () => {
        setNotice(t('chat.micFailed'));
        setVoice('idle');
      };
      recording.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        recorder.current = null;
        if (discardRef.current) {
          discardRef.current = false;
          setVoice('idle');
          return;
        }
        const blob = new Blob(chunks, { type: recording.mimeType || 'audio/webm' });
        if (blob.size > MAX_AUDIO_BYTES) {
          setNotice(t('chat.audioTooLarge', { name: 'Voice note' }));
          setVoice('idle');
          return;
        }
        voiceJob.current = true;
        setVoice('transcribing');
        readAsDataUri(
          blob,
          (dataUri) => void transcribe(dataUri, voiceNoteName(blob.type)),
          () => {
            voiceJob.current = false;
            setVoice('idle');
            setNotice(t('chat.micFailed'));
          },
        );
      };

      recorder.current = recording;
      discardRef.current = false;
      setNotice(undefined);
      setVoice('recording');
      recording.start();
    } catch {
      setNotice(t('chat.micUnavailable'));
    }
  }

  // A recording left running when the chat changes must not keep the mic hot.
  useEffect(() => {
    return () => {
      recorder.current?.stop();
    };
  }, [chatId]);

  const canSend =
    text.trim().length > 0 || attachments.length > 0 || mentions.length > 0 || voice === 'recording';

  async function submit(): Promise<void> {
    if (locked) return;
    if (isDisconnected() && (editingQueuedId !== undefined || /^\/(compact|session|info|name|export|fork|model)(?:\s|$)/i.test(text.trim()))) {
      setNotice(t('chat.delivery.needsServer')); return;
    }
    // Send while talking means "stop, transcribe and send" (aw's errand).
    if (voice === 'recording') {
      autoSendRef.current = true;
      recorder.current?.stop();
      return;
    }
    if (!canSend || sending) return;
    const sessionCommand = /^\/(compact|session|info|name|export|fork)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (sessionCommand?.[1] !== undefined) {
      if (sessionCommand[1].toLowerCase() === 'info' && (sessionCommand[2] ?? '').trim() !== '') {
        onShowSystemMessage('Usage: /info');
        return;
      }
      setSending(true);
      setNotice(undefined);
      try {
        if (onCommand === undefined) throw new Error('Session commands are unavailable.');
        await onCommand(sessionCommand[1].toLowerCase() as SessionCommandName, sessionCommand[2] ?? '');
        persist('');
      } catch (error) {
        setNotice(sessionCommand[1].toLowerCase() === 'info' && error instanceof ApiError
          ? error.message : t('chat.sendFailed'));
      } finally {
        setSending(false);
      }
      area.current?.focus();
      return;
    }
    if (/^\/model\s+list$/i.test(text.trim())) {
      persist('');
      setSlashMode('commands');
      setSlashQuery(undefined);
      onShowSystemMessage(
        currentProvider.length === 0 || currentModel.length === 0
          ? t('chat.currentModelUnavailable')
          : t('chat.currentModel', { provider: currentProvider, model: currentModel }),
      );
      area.current?.focus();
      return;
    }
    setSending(true);
    setNotice(undefined);
    try {
      const filePaths = mentions.map((mention) => mention.path);
      const outgoing = parseComposerDelivery(text);
      if (outgoing.text.length === 0 && attachments.length === 0 && filePaths.length === 0) return;
      if (editingQueuedId !== undefined) {
        await onUpdateQueued(editingQueuedId, outgoing.text, attachments, filePaths);
      } else {
        const savedVoice = attachments.find(item => item.voice && item.type.startsWith('audio/'));
        if (savedVoice && onSendVoice) {
          await onSendVoice(outgoing.text, attachments.filter(item => item !== savedVoice), filePaths, savedVoice, executionMode);
        } else await onSend(outgoing.text, attachments, filePaths, outgoing.delivery, executionMode);
      }
      remember(text);
      if (textRef.current === text) persist('');
      setAttachments(current => current.filter(item => !attachments.includes(item)));
      setMentions(current => current.filter(item => !mentions.includes(item)));
      setEditingQueuedId(undefined);
      onEditingDone();
    } catch (error) {
      // Most importantly, do not clear anything: the exact draft and its files
      // remain available for another tap.
      setNotice(sendFailureNotice(error));
    } finally {
      setSending(false);
    }
  }

  function onPaste(event: ReactClipboardEvent<HTMLTextAreaElement>): void {
    if (locked) return;
    const files = collectPastedFiles(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
      return;
    }
    const pasted = event.clipboardData.getData('text/plain');
    const target = event.currentTarget;
    const remainingLength = text.length - (target.selectionEnd - target.selectionStart);
    if (!shouldAttachPastedText(pasted, remainingLength)) return;

    // Encode synchronously: Enter immediately after paste must not race a
    // FileReader and submit an incomplete message. Reuse the normal attachment
    // DTO/tray/send/archive flow after clipboard intake.
    const bytes = new TextEncoder().encode(pasted);
    let index = 1;
    while (attachments.some(item => item.name === `pasted-text-${String(index)}.txt`)) index += 1;
    const name = `pasted-text-${String(index)}.txt`;
    const totalBytes = attachments.reduce((total, item) => total + dataUriPayloadBytes(item.dataUri), 0);
    // On refusal leave native paste intact, so the clipboard content is not lost.
    if (attachments.length + mentions.length >= MAX_ATTACHMENTS) {
      setNotice(t('chat.attachCount'));
      return;
    }
    if (bytes.length > MAX_ATTACH_BYTES) {
      setNotice(t('chat.attachTooLarge', { name }));
      return;
    }
    if (totalBytes + bytes.length > MAX_ATTACH_TOTAL_BYTES) {
      setNotice(t('chat.attachTotalTooLarge'));
      return;
    }
    const attachment = pastedTextAttachment(bytes, name);
    event.preventDefault();
    setNotice(undefined);
    setAttachments(current => [...current, attachment]);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (isDisconnected() && (event.key === 'Enter' || event.key === 'Tab') && (slashMode === 'models' || slashQuery !== undefined)) {
      event.preventDefault(); setNotice(t('chat.delivery.needsServer')); return;
    }
    if (slashMode === 'models') {
      const count = models.length + 1;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashActive((current) =>
          (current + (event.key === 'ArrowDown' ? 1 : -1) + count) % count,
        );
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickModel(
          slashActive === 0
            ? { provider: '', model: '', label: '' }
            : (models[slashActive - 1] ?? { provider: '', model: '', label: '' }),
        );
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashMode('commands');
        setSlashQuery(undefined);
        return;
      }
    } else if (slashQuery !== undefined && slashMatches.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashActive((current) =>
          (current + (event.key === 'ArrowDown' ? 1 : -1) + slashMatches.length) %
          slashMatches.length,
        );
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const picked = slashMatches[Math.min(slashActive, slashMatches.length - 1)];
        if (picked !== undefined) pickSlash(picked);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashQuery(undefined);
        return;
      }
    }
    if (mentionQuery !== undefined && mentionMatches.length > 0) {
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const first = mentionMatches[0];
        if (first !== undefined) pickMention(first);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionQuery(undefined);
        return;
      }
    }
    if (
      event.key === 'ArrowUp' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.currentTarget.selectionStart === event.currentTarget.selectionEnd &&
      (historyIndexRef.current !== undefined || event.currentTarget.selectionStart === 0)
    ) {
      if (historyRef.current.length > 0) {
        event.preventDefault();
        recallHistory('older');
      }
      return;
    }
    if (
      event.key === 'ArrowDown' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      historyIndexRef.current !== undefined &&
      event.currentTarget.selectionStart === event.currentTarget.selectionEnd &&
      event.currentTarget.selectionEnd === text.length
    ) {
      event.preventDefault();
      recallHistory('newer');
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
      return;
    }
    if (event.key === 'Escape' && busy && !isDisconnected()) {
      event.preventDefault();
      onStop();
    }
  }

  return (
    <div
      data-testid="composer"
      aria-busy={locked}
      inert={locked}
      className={`min-w-0 overflow-x-clip border-t border-transparent bg-[var(--bg)] pl-[env(safe-area-inset-left)] pr-[max(0.75rem,env(safe-area-inset-right))] pt-2 ${keyboardOpen ? 'pb-1' : 'pb-[max(0.5rem,env(safe-area-inset-bottom))]'} ${locked ? 'pointer-events-none opacity-60' : ''}`}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        if (!locked) addFiles(event.dataTransfer.files);
      }}
    >
      {notice !== undefined ? (
        <p role="alert" className="mb-2 text-xs text-[var(--danger)]">
          {notice}
        </p>
      ) : null}

      {attachments.length > 0 || mentions.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2" data-testid="attachment-tray">
          {mentions.map((mention) => (
            <span
              key={mention.path}
              data-testid="mention-chip"
              className="inline-flex max-w-60 items-center gap-1.5 rounded-lg border border-[var(--accent)] bg-[var(--panel-bg)] px-2 py-1 text-xs text-[var(--key-fg-dim)]"
            >
              <span className="truncate">@{mention.name}</span>
              <Pressable
                type="button"
                data-offline-local="true"
                aria-label={t('chat.attachRemove', { name: mention.name })}
                onClick={() =>
                  setMentions((current) => current.filter((entry) => entry.path !== mention.path))
                }
                className="text-[var(--muted)] hover:text-[var(--screen-fg)]"
              >
                ✕
              </Pressable>
            </span>
          ))}
          {attachments.map((attachment, index) => (
            <span
              key={`${attachment.name}-${String(index)}`}
              className="inline-flex max-w-60 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--panel-bg)] px-2 py-1 text-xs text-[var(--key-fg-dim)]"
            >
              {attachment.type.startsWith('image/') ? (
                <img
                  src={attachment.dataUri}
                  alt=""
                  className="h-6 w-6 rounded object-cover"
                />
              ) : (
                <FileIcon />
              )}
              <span className="truncate">{attachment.name}</span>
              <Pressable
                type="button"
                data-offline-local="true"
                aria-label={t('chat.attachRemove', { name: attachment.name })}
                onClick={() =>
                  setAttachments((current) => current.filter((_, at) => at !== index))
                }
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--hover-overlay)] hover:text-[var(--screen-fg)]"
              >
                <CloseIcon />
              </Pressable>
            </span>
          ))}
        </div>
      ) : null}

      <div data-testid="composer-row" className="flex min-w-0 items-end gap-0">
        <div className="shrink-0 pb-1.5">
          <ComposerActions chatId={chatId} modelRequest={modelPickerRequest} locked={locked}
            onOpen={() => { setSlashMode('commands'); setSlashQuery(undefined); setMentionQuery(undefined); }}
            modelLabel={currentProviderLabel && currentModel ? `${currentProviderLabel} / ${currentModel}` : t('chat.defaultModel')}
            thinking={showThinking}
            onThinking={() => {
              toggleThinking();
              notify(showThinking ? t('chat.thinkingHidden') : t('chat.thinkingShown'));
            }}
            plan={executionMode === 'plan'} planPending={planPending}
            onPlan={() => {
              if (planPending) return;
              setPlanPending(true);
              const next = executionMode === 'plan' ? 'normal' : 'plan';
              void onSetExecutionMode(next)
                .then(() => notify(next === 'plan' ? t('chat.planShown') : t('chat.planHidden')))
                .catch(() => notify(t('chat.planChangeFailed')))
                .finally(() => setPlanPending(false));
            }}
            onAttach={() => picker.current?.click()} voice={voice} onVoice={() => void toggleRecording()}
            busy={busy || callSpeaking} onStop={stopAll}
            {...(callAvailable || callStatus !== 'idle'
              ? { call: callStatus, onCall: () => void (callStatus === 'idle' ? startCall(chatId) : endCall()) }
              : {})}
            modelPicker={close => (
              <ModelPicker
                id="composer-model"
                label={t('chat.model')}
                placeholder={t('chat.searchModels')}
                noResults={t('chat.noModelsFound')}
                groupsLabel={t('chat.providers')}
                backToGroupsLabel={t('chat.backToProviders')}
                layout="embedded"
                value={activeModel === '' ? '' : `${activeProvider}||${activeModel}`}
                options={[
                  {
                    value: '',
                    label:
                      currentProviderLabel.length > 0 && currentModel.length > 0
                        ? `${currentProviderLabel} / ${currentModel}`
                        : t('chat.defaultModel'),
                  },
                  ...models.map((choice) => ({
                    value: `${choice.provider}||${choice.model}`,
                    label: choice.model,
                    group: choice.provider,
                    groupLabel: choice.providerLabel ?? choice.provider,
                    ...(choice.providerOrder === undefined ? {} : { groupOrder: choice.providerOrder }),
                  })),
                ]}
                onChange={(value) => {
                  const [provider = '', model = ''] = value.split('||');
                  const choice = models.find(
                    (candidate) => candidate.provider === provider && candidate.model === model,
                  ) ?? {
                    provider,
                    model,
                    label: model,
                  };
                  void selectModel(choice);
                  close();
                }}
              />
            )}
          />
        </div>
      <div data-testid="composer-box" className="flex min-w-0 flex-1 items-end rounded-[var(--radius-composer)] border border-[var(--border)] bg-[var(--input-bg)]">
        <FileInput
          inputRef={picker}
          multiple
          className="hidden"
          data-testid="composer-file-input"
          data-offline-local="true"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
        />
        {voice !== 'recording' ? (
          <div className="relative min-w-0 flex-1">
          {slashMode === 'models' ? (
            <ModelMenu
              models={models}
              active={slashActive}
              activeProvider={activeProvider}
              activeModel={activeModel}
              onPick={pickModel}
            />
          ) : slashQuery !== undefined && slashMatches.length > 0 ? (
            <SlashMenu options={slashMatches} active={slashActive} onPick={pickSlash} />
          ) : null}
          {mentionQuery !== undefined && mentionMatches.length > 0 ? (
            <div
              data-testid="mention-menu"
              className="absolute bottom-full left-0 z-20 mb-1 flex max-h-56 w-72 flex-col overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--panel-bg)] py-1 text-sm shadow-lg"
            >
              {mentionMatches.map((file) => (
                <Pressable
                  key={file.path}
                  type="button"
                  data-testid="mention-option"
                  onClick={() => pickMention(file)}
                  className="truncate px-3 py-1.5 text-left hover:bg-[var(--hover-overlay)]"
                >
                  @{file.name}
                </Pressable>
              ))}
            </div>
          ) : null}
          <TextArea
            id="composer-input"
            inputRef={area}
            data-testid="composer-input"
            data-offline-local="true"
            rows={1}
            value={text}
            disabled={locked}
            onChange={(event) => {
              persist(event.target.value);
              updateMention(event.target.value, event.target.selectionStart ?? event.target.value.length);
              updateSlash(event.target.value, event.target.selectionStart ?? event.target.value.length);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={executionMode === 'plan' ? t('chat.planPlaceholder') : t('chat.placeholder')}
            aria-label={executionMode === 'plan' ? t('chat.planPlaceholder') : t('chat.placeholder')}
            // block (not inline-block): an inline textarea leaves baseline
            // descender space in the wrapper, and with the row's items-end the
            // buttons aligned to that phantom bottom, sitting ~7px too low.
            size="composer"
            shape="composer-inline"
            className="block max-h-[33dvh] w-full resize-none overflow-x-hidden"
          />
          </div>
        ) : (
          <div
            data-testid="voice-recording"
            className="flex w-full items-center gap-2 rounded-2xl border border-[var(--accent)] bg-[var(--input-bg)] px-4 py-2.5 text-sm text-[var(--muted)] sm:flex-1"
          >
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--danger)]" aria-hidden="true" />
            <RecordingTimer />
          </div>
        )}

        <div data-testid="composer-toolbar" className="flex shrink-0 items-center justify-end gap-1 pr-1 pb-1.5">
          {voice === 'recording' ? (
            // Like any messenger: throw the recording away, or send it.
            <>
              <IconButton local testId="composer-recording-discard" label={t('chat.micDiscard')} onClick={discardRecording}>
                <CloseIcon />
              </IconButton>
              <IconButton local testId="composer-recording-send" label={t('chat.micSend')} primary onClick={() => void toggleRecording()}>
                <SendIcon />
              </IconButton>
            </>
          ) : (busy || callSpeaking) && !canSend ? (
            <IconButton testId="composer-stop" label={t('chat.stop')} stop onClick={stopAll}>
              <StopIcon />
            </IconButton>
          ) : (
            <IconButton
              local={editingQueuedId === undefined}
              testId="composer-send"
              label={editingQueuedId !== undefined ? t('chat.queueSave') : busy ? t('chat.queue') : t('chat.send')}
              primary
              disabled={!canSend || sending}
              onClick={() => void submit()}
            >
              <SendIcon />
            </IconButton>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

function sendFailureNotice(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'server_unreachable') return t('chat.serverReconnecting');
    if (error.code === 'local_connection_unavailable') return t('chat.localMachineOffline');
    if (error.code === 'local_connection_unknown') return t('chat.localMachineReset');
  }
  return error instanceof Error ? error.message : t('chat.sendFailed');
}

/** aw's 34px icon button, in Pop Agent's rounder skin. */
function IconButton({
  testId,
  local = false,
  label,
  onClick,
  disabled = false,
  primary = false,
  stop = false,
  children,
}: {
  testId: string;
  local?: boolean;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  stop?: boolean;
  children: ReactNode;
}) {
  const skin = primary
    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent disabled:opacity-40'
    : stop
      ? 'border-[var(--border)] text-[var(--danger)] hover:bg-[var(--hover-overlay)]'
      : 'border-[var(--border)] text-[var(--key-fg-dim)] opacity-70 hover:bg-[var(--hover-overlay)] hover:opacity-100';

  return (
    <Pressable
      type="button"
      data-testid={testId}
      data-offline-local={local ? "true" : undefined}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={`grid h-8 w-8 flex-none place-items-center rounded-full border ${skin}`}
    >
      {children}
    </Pressable>
  );
}

function SendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="2" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}

/** Elapsed time of the recording in flight, aw's m:ss. */
function RecordingTimer() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <span className="tabular-nums">
      {`${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`}
    </span>
  );
}

function collectPastedFiles(data: DataTransfer): File[] {
  const candidates: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file !== null) candidates.push(file);
  }
  candidates.push(...Array.from(data.files ?? []));

  // One paste exposes the same file through `items` and `files`, and some
  // clipboards list one image more than once. Keep a single copy of each.
  const files: File[] = [];
  for (const candidate of candidates) {
    if (!files.some((file) => sameClipboardFile(file, candidate))) files.push(candidate);
  }
  return files;
}

/**
 * Whether two files of one paste are the same clipboard entry.
 *
 * `lastModified` is deliberately not compared: a pasted image has no file
 * date, so the browser stamps each `File` with the moment it was created, and
 * two views of one image can differ by a millisecond. Comparing it attached
 * the same screenshot twice.
 */
function sameClipboardFile(left: File, right: File): boolean {
  return left === right || (
    left.name === right.name
    && left.type === right.type
    && left.size === right.size
  );
}

function readAsDataUri(
  file: Blob,
  onReady: (dataUri: string) => void,
  onError: () => void = () => undefined,
): void {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === 'string') onReady(reader.result);
    else onError();
  };
  reader.onerror = onError;
  reader.readAsDataURL(file);
}

function dataUriPayloadBytes(dataUri: string): number {
  const payload = dataUri.slice(dataUri.indexOf(',') + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}



/** File name of a microphone recording, from the container the browser chose. */
function voiceNoteName(mime: string): string {
  const subtype = /^audio\/([a-z0-9]+)/i.exec(mime)?.[1]?.toLowerCase() ?? 'webm';
  return `Voice note.${subtype === 'mpeg' ? 'mp3' : subtype}`;
}

/**
 * The outgoing attachments with the recording itself added, so the bubble can
 * play it back. It is left out -- the transcript still goes -- when it would
 * push the message past the attachment limits.
 */
function withVoiceNote(
  attachments: readonly AttachmentDTO[],
  mentionCount: number,
  dataUri: string,
  name: string,
): AttachmentDTO[] {
  const bytes = attachments.reduce((total, item) => total + dataUriPayloadBytes(item.dataUri), 0);
  if (
    attachments.length + mentionCount >= MAX_ATTACHMENTS ||
    bytes + dataUriPayloadBytes(dataUri) > MAX_ATTACH_TOTAL_BYTES
  ) {
    return [...attachments];
  }
  const type = /^data:([^;,]+)/.exec(dataUri)?.[1] ?? 'audio/webm';
  return [...attachments, { name, type, dataUri, voice: true }];
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function isDisconnected(): boolean {
  const state = healthMonitor.getState();
  return navigator.onLine === false || state.kind === 'offline' || state.kind === 'device-offline';
}
