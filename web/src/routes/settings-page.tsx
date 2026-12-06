import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArchiveRestore,
  ChevronRight,
  Bell,
  BookOpen,
  Database,
  Download,
  Info,
  LockKeyhole,
  Mic,
  MonitorDown,
  Monitor,
  Network,
  Server as ServerIcon,
  SlidersHorizontal,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import {
  compareVersions,
  type AboutResponse,
  type ServerInfoResponse,
  type SettingsDTO,
  type StorageResponse,
} from '@pop-agent/shared';
import { t } from '../i18n';
import { SettingsDetailContext, SettingsViewContext, type SettingsDetail, type SettingsView } from './settings-breadcrumbs';
import { DevicesSection, InstallationSection } from './installation-section';
import { ProvidersSection } from './providers-section';
import { BackupSection } from './backup-section';
import { ApiError, clientEnvironment } from '../services/api';
import { authService } from '../services/auth';
import { pendingRecovery } from '../services/pending-recovery';
import { session } from '../services/session';
import { chatsService } from '../services/chats';
import { passkeyService } from '../services/passkey';
import { pushService } from '../services/push';
import { voiceService, type VoiceModelStatus } from '../services/voice';
import { providersService } from '../services/providers';
import { serverService } from '../services/server';
import { settingsService } from '../services/settings';
import { applyUpdate, checkForUpdateNow } from '../services/pwa-update';
import { UpdateDiagnostics } from '../ui/update-diagnostics';
import { useAuthStore } from '../store/auth';
import { useFontStore, type FontSizeChoice } from '../store/font';
import { PALETTES, useThemeStore, type ThemeChoice } from '../store/theme';
import { BackButton, Button, Card, CheckField, SearchField, Select, StatusNote, SwitchField, TextField, Pressable } from '../ui/controls';
import { RecoveryKeyPanel } from '../ui/recovery-key-panel';
import { LOCAL_POP_AGENT_VERSION } from '../build-info';
import { lastActiveChatPath } from '../lib/last-active-chat';
import { SettingsDocumentEditor } from '../ui/settings-document-editor';
import { SettingsSyncBoundary, useSettingsLoad } from '../ui/settings-sync';
import { RefreshButton } from './shell-header';
import { settingsResources } from '../services/settings-resources';

/** Settings is route navigation, not a row of tabs. On phones the index and
 * section are separate screens; wide screens keep the index beside the open
 * section. Forms remain full-screen and never move into a drawer or modal. */
type Section =
  | 'server'
  | 'general'
  | 'installation'
  | 'devices'
  | 'model'
  | 'audio'
  | 'auto-skills'
  | 'memory'
  | 'storage'
  | 'backup'
  | 'appearance'
  | 'notifications'
  | 'updates'
  | 'security'
  | 'about';

type SettingsEntry = {
  id: Section;
  label: string;
  summary: string;
};

type SettingsGroup = { label: string; entries: SettingsEntry[] };

const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    label: 'Agent',
    entries: [
      { id: 'model', label: 'Models & Providers', summary: 'Choose how Pop Agent answers' },
      { id: 'general', label: 'Instructions', summary: 'Response preferences for every conversation' },
      { id: 'memory', label: 'Memory', summary: 'What Pop Agent knows about you' },
      { id: 'auto-skills', label: 'Auto-Skills', summary: 'Reusable abilities learned from chats' },
      { id: 'audio', label: 'Voice', summary: 'Voice transcription and cleanup' },
    ],
  },
  {
    label: 'App',
    entries: [
      { id: 'appearance', label: 'Appearance', summary: 'Theme and text size' },
      { id: 'notifications', label: 'Notifications', summary: 'Push notification preferences' },
      { id: 'devices', label: 'Devices', summary: 'Connected computers and local access' },
      { id: 'installation', label: 'Install Pop', summary: 'Install the app or command-line client' },
    ],
  },
  {
    label: 'Data',
    entries: [
      { id: 'storage', label: 'Storage', summary: 'Space used by Pop Agent' },
      { id: 'backup', label: 'Backup & Restore', summary: 'Create, download and restore snapshots' },
    ],
  },
  {
    label: 'System',
    entries: [
      { id: 'security', label: 'Security', summary: 'Password, passkeys and sessions' },
      { id: 'server', label: 'Server', summary: 'Health, hardware and server actions' },
      { id: 'updates', label: 'Updates', summary: 'PWA, server and runtime versions' },
      { id: 'about', label: 'About', summary: 'Version, licenses and project information' },
    ],
  },
];

const SETTINGS_ENTRIES = SETTINGS_GROUPS.flatMap((group) => group.entries);

function settingsReturnTo(state: unknown): string {
  const returnTo =
    typeof state === 'object' && state !== null && 'returnTo' in state
      ? (state as { returnTo?: unknown }).returnTo
      : undefined;
  if (
    typeof returnTo === 'string' &&
    returnTo.startsWith('/') &&
    !returnTo.startsWith('/settings')
  ) {
    return returnTo;
  }
  return lastActiveChatPath() ?? '/';
}

export function SettingsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  // happy-dom's MemoryRouter does not inherit window.history; the fallback also
  // keeps old embedders that mount this route directly working.
  const requested = new URLSearchParams(location.search || window.location.search).get('section');
  const section = SETTINGS_ENTRIES.some((entry) => entry.id === requested)
    ? (requested as Section)
    : undefined;
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<SettingsDetail>();
  // A section's open sub-screen (provider editor, connect guide) is part of
  // the address, so reload and the browser's Back keep the place.
  const requestedView = new URLSearchParams(location.search || window.location.search).get('view') ?? undefined;
  const view = useMemo<SettingsView>(() => ({
    value: section === undefined ? undefined : requestedView,
    set: (next) => {
      if (section === undefined) return;
      void navigate(
        `/settings?section=${section}${next === undefined ? '' : `&view=${encodeURIComponent(next)}`}`,
        { state: location.state },
      );
    },
  }), [section, requestedView, navigate, location.state]);
  const activeEntry = SETTINGS_ENTRIES.find((entry) => entry.id === section);
  // The section pane keeps its own scroll position on wide screens; a newly
  // opened section starts at its top.
  const content = useRef<HTMLElement>(null);
  useEffect(() => {
    if (content.current !== null) content.current.scrollTop = 0;
  }, [section]);

  function openSection(next: Section): void {
    void navigate(`/settings?section=${next}`, { state: location.state });
  }

  // CSS owns the breakpoint as well as the layout. Separate controls ensure
  // the visible split view always gets desktop navigation, without asking a
  // native host's JavaScript matchMedia implementation to classify the window.
  function goBackOnPhone(): void {
    if (detail !== undefined) { detail.back(); return; }
    if (section !== undefined) void navigate('/settings', { state: location.state });
    else void navigate('/');
  }

  // An open sub-screen is one level of its own on every screen size: Back
  // closes it before it leaves Settings.
  function goBackOnDesktop(): void {
    if (detail !== undefined) { detail.back(); return; }
    void navigate(settingsReturnTo(location.state));
  }

  // Phones scroll the whole page. Wide screens keep the header in place and
  // scroll the index and the open section independently, so a long section
  // never carries the index out of view.
  // Both panes are `relative`: a visually hidden label is absolutely
  // positioned, and without a positioned scroller it is laid out against the
  // page instead, which then grows a scrollbar of its own into empty space.
  return (
    <div data-testid="settings-scroll" className="relative h-dvh max-w-full overflow-x-clip overflow-y-auto md:flex md:flex-col md:overflow-y-hidden">
      <header
        data-testid="settings-header"
        className="sticky top-0 z-10 flex shrink-0 items-center gap-3 border-b border-[var(--border)] bg-[var(--bg)] p-3"
      >
        <BackButton data-testid="settings-back-phone" aria-label={t('common.back')} onClick={goBackOnPhone} className="md:hidden" />
        <BackButton data-testid="settings-back-desktop" aria-label={t('common.back')} onClick={goBackOnDesktop} className="hidden md:grid" />
        <nav aria-label={t('settings.breadcrumbs')} className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 text-sm">
            <li>{activeEntry === undefined ? <span aria-current="page">{t('shell.settings')}</span> : (
              <Pressable className="underline-offset-2 hover:underline" onClick={() => void navigate('/settings', { state: location.state })}>{t('shell.settings')}</Pressable>
            )}</li>
            {activeEntry !== undefined ? <>
              <li aria-hidden="true"><ChevronRight size={14} /></li>
              <li>{detail === undefined ? <span aria-current="page">{activeEntry.label}</span> : (
                <Pressable className="underline-offset-2 hover:underline" onClick={detail.back}>{activeEntry.label}</Pressable>
              )}</li>
            </> : null}
            {activeEntry !== undefined && detail !== undefined ? <>
              <li aria-hidden="true"><ChevronRight size={14} /></li>
              <li className="min-w-0 break-words" aria-current="page">{detail.label}</li>
            </> : null}
          </ol>
        </nav>
        <span className="ml-auto"><RefreshButton /></span>
      </header>

      <div
        data-testid="settings-layout"
        className="mx-auto grid w-full md:min-h-0 md:w-[98%] md:flex-1 md:grid-cols-[21rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]"
      >
        <SettingsIndex
          query={query}
          onQueryChange={setQuery}
          active={section}
          onOpen={openSection}
          className={section === undefined ? 'block' : 'hidden md:block'}
        />

        <main
          data-testid="settings-content"
          ref={content}
          className={section === undefined ? 'relative hidden min-w-0 max-w-full md:block md:overflow-y-auto' : 'relative min-w-0 max-w-full p-4 md:overflow-y-auto md:p-6'}
        >
          {section === undefined ? (
            <div className="flex min-h-[60dvh] items-center justify-center p-8 text-center text-sm text-[var(--muted)]">
              {t('settings.index.empty')}
            </div>
          ) : (
            <div data-testid="settings-section-content" className="min-w-0 w-full">
              {detail === undefined ? <div className="mb-5 hidden md:block">
                <h2 className="text-xl font-semibold">{activeEntry?.label}</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">{activeEntry?.summary}</p>
              </div> : null}
              <SettingsDetailContext.Provider value={setDetail}>
                <SettingsViewContext.Provider value={view}>
                  <SettingsSyncBoundary key={section}><SettingsSection section={section} /></SettingsSyncBoundary>
                </SettingsViewContext.Provider>
              </SettingsDetailContext.Provider>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function SettingsIndex({
  query,
  onQueryChange,
  active,
  onOpen,
  className,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  active: Section | undefined;
  onOpen: (section: Section) => void;
  className: string;
}) {
  const needle = query.trim().toLowerCase();
  const groups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    entries: group.entries.filter((entry) =>
      `${entry.label} ${entry.summary} ${group.label}`.toLowerCase().includes(needle),
    ),
  })).filter((group) => group.entries.length > 0);

  return (
    <nav aria-label={t('shell.settings')} className={`${className} relative min-w-0 max-w-full border-[var(--border)] p-4 md:overflow-y-auto md:border-r md:p-5`}>
      <SearchField
        id="settings-search"
        data-testid="settings-search"
        aria-label={t('settings.index.search')}
        placeholder={t('settings.index.search')}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        className="mb-5 w-full"
      />
      <div className="flex flex-col gap-5">
        {groups.map((group) => (
          <section key={group.label}>
            <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
              {group.label}
            </h2>
            <div className="overflow-hidden rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--panel-bg)]">
              {group.entries.map((entry, index) => (
                <SettingsRow
                  key={entry.id}
                  entry={entry}
                  active={active === entry.id}
                  divided={index > 0}
                  onClick={() => onOpen(entry.id)}
                />
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--muted)]">{t('settings.index.none')}</p>
        ) : null}
      </div>
    </nav>
  );
}

function SettingsRow({ entry, active, divided, onClick }: {
  entry: SettingsEntry;
  active: boolean;
  divided: boolean;
  onClick: () => void;
}) {
  return (
    <Pressable
      type="button"
      data-testid={`settings-tab-${entry.id}`}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={`flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left ${divided ? 'border-t border-[var(--border)]' : ''} hover:bg-[var(--notice-bg)] ${active ? 'bg-[var(--panel-hover)]' : ''}`}
    >
      <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center ${active ? 'text-[var(--screen-fg)]' : 'text-[var(--key-fg-dim)]'}`}>
        <SettingsIcon section={entry.id} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-medium ${active ? 'text-[var(--screen-fg)]' : 'text-[var(--key-fg-dim)]'}`}>{entry.label}</span>
        <span className="block truncate text-xs text-[var(--muted)]">{entry.summary}</span>
      </span>
      <span aria-hidden="true" className="text-lg text-[var(--muted)]">›</span>
    </Pressable>
  );
}

const SETTINGS_ICONS: Record<Section, LucideIcon> = {
  audio: Mic,
  notifications: Bell,
  security: LockKeyhole,
  storage: Database,
  backup: ArchiveRestore,
  updates: Download,
  installation: MonitorDown,
  devices: Monitor,
  appearance: Sun,
  memory: BookOpen,
  'auto-skills': Sparkles,
  general: SlidersHorizontal,
  model: Network,
  server: ServerIcon,
  about: Info,
};

function SettingsIcon({ section }: { section: Section }) {
  const Icon = SETTINGS_ICONS[section];
  return <Icon aria-hidden="true" size={19} strokeWidth={1.8} />;
}

function SettingsSection({ section }: { section: Section }): ReactNode {
  if (section === 'server') return <ServerSection />;
  if (section === 'general') return <InstructionsSection />;
  if (section === 'devices') return <DevicesSection />;
  if (section === 'installation') return <InstallationSection />;
  if (section === 'model') return <ProvidersSection />;
  if (section === 'audio') return <AudioSection />;
  if (section === 'auto-skills') return <AutoSkillsSection />;
  if (section === 'memory') return <MemorySection />;
  if (section === 'storage') return <StorageSection />;
  if (section === 'backup') return <BackupSection />;
  if (section === 'appearance') return <AppearanceSection />;
  if (section === 'notifications') return <NotificationsSection />;
  if (section === 'updates') return <UpdatesSection />;
  if (section === 'security') return <SecuritySection />;
  return <AboutSection />;
}

function InstructionsSection() { return <SettingsDocumentEditor kind="instructions" />; }
function MemorySection() { return <SettingsDocumentEditor kind="memory" />; }

/** Passkey / Face ID setup and management (docs/specs/Spec-Pop-General.md §9). */
function PasskeyControls() {
  const [supported] = useState(() => passkeyService.supported());
  const [credentials, setCredentials] = useState<{ id: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useSettingsLoad('passkeys', () => supported ? passkeyService.list() : Promise.resolve({ credentials: [] }), (result) => {
    setCredentials(result.credentials); setError(undefined);
  });

  async function reload(): Promise<void> {
    try {
      setCredentials((await passkeyService.list()).credentials);
    } catch {
      setError(t('settings.security.passkeyLoadFailed'));
    }
  }

  async function register(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await passkeyService.register('This device');
      await reload();
    } catch {
      setError(t('settings.security.passkeyFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(credential: { id: string; label: string }): Promise<void> {
    const name = credential.label || credential.id.slice(0, 12);
    if (!window.confirm(t('settings.security.passkeyRemoveConfirm', { name }))) return;
    setBusy(true);
    setError(undefined);
    try {
      await passkeyService.remove(credential.id);
      await reload();
    } catch {
      setError(t('settings.security.passkeyRemoveFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return <p className="text-sm text-[var(--muted)]">{t('settings.security.passkeyUnsupported')}</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('settings.security.passkeys')}</h3>
      {credentials.map((credential) => (
        <div key={credential.id} className="flex items-center justify-between gap-2 text-sm">
          <span className="truncate text-[var(--muted)]">{credential.label || credential.id.slice(0, 12)}</span>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove(credential)}>
            {t('settings.security.passkeyRemove')}
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" variant="ghost" data-testid="passkey-register" disabled={busy} onClick={() => void register()}>
          {t('settings.security.passkeyAdd')}
        </Button>
      </div>
      {error !== undefined ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Where the disk went (docs/specs/Spec-Pop-General.md §14). Measurement before any quota: a limit
 * chosen without this screen is a guess, and the guess is usually wrong about
 * which line is the expensive one. Sorted heaviest first for the same reason
 * -- the answer to "what is eating my disk" should be the first row, not
 * something the reader has to find.
 */
function StorageSection() {
  const [storage, setStorage] = useState<StorageResponse | undefined>(undefined);

  useSettingsLoad('storage', () => settingsService.storage(), setStorage);

  if (storage === undefined) return <Card>{t('app.loading')}</Card>;

  const rows = [...storage.entries].sort((left, right) => right.bytes - left.bytes);
  const largest = rows[0]?.bytes ?? 0;
  const usedPercent =
    storage.disk === undefined || storage.disk.totalBytes === 0
      ? undefined
      : Math.round(((storage.disk.totalBytes - storage.disk.freeBytes) / storage.disk.totalBytes) * 100);

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <p className="text-sm text-[var(--muted)]">{t('storage.intro')}</p>
        <div className="grid grid-cols-2 gap-3 text-center">
          <Stat label={t('storage.total')} value={bytes(storage.totalBytes)} testId="storage-total" />
          <Stat
            label={t('storage.free')}
            value={storage.disk === undefined ? '—' : bytes(storage.disk.freeBytes)}
          />
        </div>
        {usedPercent === undefined ? null : (
          <p className="text-xs text-[var(--muted)]">
            {t('storage.diskUsed', { percent: usedPercent, total: bytes(storage.disk?.totalBytes ?? 0) })}
          </p>
        )}
      </Card>

      <Card className="flex flex-col gap-3">
        {rows.map((row) => (
          <div key={row.key} className="flex flex-col gap-1" data-testid={`storage-${row.key}`}>
            <div className="flex items-baseline justify-between gap-4 text-sm">
              <span className="font-medium">{t(`storage.key.${row.key}` as 'storage.key.files')}</span>
              <span className="shrink-0 text-[var(--muted)]">
                {bytes(row.bytes)}
                {/* A count beside a zero reads as a bug rather than as a
                    fact: 1 item weighing 0 B is a version row whose copy is
                    not on disk, which this screen cannot explain in four
                    words. The size is the honest part; show only that. */}
                {row.count === undefined || row.bytes === 0
                  ? ''
                  : ` · ${t('storage.items', { count: row.count })}`}
              </span>
            </div>
            {/* A bar against the biggest line, not against the disk: the point
                is which of these is the heavy one relative to the others. */}
            <span className="h-1 w-full overflow-hidden rounded-full bg-[var(--hover-overlay)]">
              <span
                className="block h-full rounded-full bg-[var(--accent)]"
                style={{ width: `${String(largest === 0 ? 0 : Math.max((row.bytes / largest) * 100, 1))}%` }}
              />
            </span>
            <span className="text-xs text-[var(--muted)]">
              {t(`storage.hint.${row.key}` as 'storage.hint.files')}
            </span>
          </div>
        ))}
      </Card>
    </div>
  );
}

/** Storage speaks the same binary units as the Server screen. */
function bytes(value: number): string {
  return formatBytes(value);
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span data-testid={testId} className="text-lg font-semibold text-[var(--screen-fg)]">
        {value}
      </span>
      <span className="text-xs text-[var(--muted)]">{label}</span>
    </div>
  );
}

function AudioSection() {
  // The whisper model is a choice of the local engine only.
  const [engine, setEngine] = useState<'local' | 'openai'>('local');
  return (
    <div className="flex flex-col gap-4">
      <VoiceEngineCard onEngine={setEngine} />
      {engine === 'local' ? <VoiceModelCard /> : null}
      <VoiceCleanupCard />
      <VoiceCallPauseCard />
    </div>
  );
}

/**
 * The optional LLM pass over a raw transcript (docs/specs/Spec-Pop-General.md §14). Off by default
 * (decision of 31/07): the raw text lands in the composer in whisper time;
 * turning this on trades ~10s+ per note for punctuation fixes.
 */
/** Background learning has one honest switch; safety is never optional. */
/** The languages the server can infer, by the name each calls itself. */
const OWNER_LANGUAGE_NAMES: Record<string, string> = { en: 'English', pt: 'Português', es: 'Español', fr: 'Français', de: 'Deutsch', it: 'Italiano' };
function ownerLanguageName(code: string): string {
  return OWNER_LANGUAGE_NAMES[code] ?? code;
}

function AutoSkillsSection() {
  const [settings, setSettings] = useState<SettingsDTO | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useSettingsLoad('settings', () => settingsService.read(), setSettings);

  if (settings === undefined) return null;
  const chosen = settings.ownerLanguage ?? '';
  // A code chosen elsewhere (the API) that this list does not name is still shown.
  const languages = chosen === '' || OWNER_LANGUAGE_NAMES[chosen] !== undefined ? Object.keys(OWNER_LANGUAGE_NAMES) : [...Object.keys(OWNER_LANGUAGE_NAMES), chosen];

  async function save(patch: Partial<SettingsDTO>): Promise<void> {
    if (settings === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setSettings(await settingsService.update(patch));
    } catch {
      setError(t(patch.ownerLanguage === undefined ? 'settings.autoSkills.saveFailed' : 'settings.ownerLanguage.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <SwitchField
          id="settings-auto-skills-enabled"
          testId="settings-auto-skills-enabled"
          label={t('settings.autoSkills.enabled')}
          hint={t('settings.autoSkills.enabledHint')}
          disabled={busy}
          checked={settings.autoSkillsEnabled}
          onChange={(autoSkillsEnabled) => void save({ autoSkillsEnabled })}
        />

        <p className="text-sm text-[var(--muted)]">{t('settings.autoSkills.protections')}</p>
        {error === undefined ? null : <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      </Card>
      <Card className="flex flex-col gap-3">
        <Select
          id="settings-owner-language"
          data-testid="settings-owner-language"
          label={t('settings.ownerLanguage.label')}
          value={chosen}
          disabled={busy}
          onChange={(event) => void save({ ownerLanguage: event.target.value })}
          className="w-full max-w-md"
          hint={t('settings.ownerLanguage.hint')}
        >
          <option value="">{t('settings.ownerLanguage.automatic', { language: ownerLanguageName(settings.detectedOwnerLanguage ?? 'en') })}</option>
          {languages.map((code) => <option key={code} value={code}>{ownerLanguageName(code)}</option>)}
        </Select>
      </Card>
    </div>
  );
}

/**
 * Where recordings become text (docs/specs/Spec-Pop-Frontend.md, "Composer,
 * pending input and voice"). The server's own whisper is the default; OpenAI
 * is an explicit, faster alternative that sends the audio off the server.
 */
function VoiceEngineCard({ onEngine }: { onEngine: (engine: 'local' | 'openai') => void }) {
  const [settings, setSettings] = useState<SettingsDTO | undefined>(undefined);
  const [keyConfigured, setKeyConfigured] = useState<boolean | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useSettingsLoad('settings', () => settingsService.read(), setSettings);
  useSettingsLoad('providers', () => providersService.list(), ({ providers }) => {
    const openai = providers.find((provider) => provider.id === 'openai');
    setKeyConfigured(openai?.configured ?? false);
    setAllowed(openai?.transcriptionAllowed ?? false);
  });

  async function choose(engine: 'local' | 'openai'): Promise<void> {
    if (settings === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setSettings(await settingsService.update({ voiceEngine: engine }));
    } catch {
      setError(t('settings.general.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  const engine = settings?.voiceEngine ?? 'local';
  useEffect(() => { onEngine(engine); }, [engine, onEngine]);
  if (settings === undefined) return null;

  return (
    <Card className="flex flex-col gap-3">
      <Select
        id="voice-engine"
        data-testid="voice-engine"
        label={t('voice.engine')}
        value={engine}
        disabled={busy}
        onChange={(event) => void choose(event.target.value === 'openai' ? 'openai' : 'local')}
        className="w-full max-w-md"
        hint={engine === 'openai'
          ? t('voice.engineOpenaiNote', { model: settings.voiceCloudModel ?? '' })
          : t('voice.engineLocalNote')}
      >
        <option value="local">{t('voice.engineLocal')}</option>
        <option value="openai" disabled={allowed === false && engine !== 'openai'}>
          {t(allowed === false && engine !== 'openai' ? 'voice.engineOpenaiUnavailable' : 'voice.engineOpenai')}
        </option>
      </Select>
      {engine === 'openai' && allowed === false ? (
        <p role="alert" data-testid="voice-engine-not-allowed" className="text-sm text-[var(--danger)]">
          {t('voice.engineNotAllowed')}
        </p>
      ) : null}
      {engine === 'openai' && keyConfigured === false ? (
        <p role="alert" data-testid="voice-engine-key-missing" className="text-sm text-[var(--danger)]">
          {t('voice.engineKeyMissing')}
        </p>
      ) : null}
      {error === undefined ? null : <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
    </Card>
  );
}

/**
 * How long a voice call waits in silence before sending what was said
 * (docs/specs/Spec-Pop-Frontend.md, "Voice calls"). It is the owner's own
 * rhythm of speech, so it is theirs to set.
 */
function VoiceCallPauseCard() {
  const [settings, setSettings] = useState<SettingsDTO | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useSettingsLoad('settings', () => settingsService.read(), setSettings);

  async function choose(seconds: number): Promise<void> {
    if (settings === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setSettings(await settingsService.update({ voiceCallPauseSeconds: seconds }));
    } catch {
      setError(t('settings.general.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (settings === undefined) return null;

  return (
    <Card className="flex flex-col gap-3">
      <Select
        id="voice-call-pause"
        data-testid="voice-call-pause"
        label={t('voice.callPause')}
        hint={t('voice.callPauseNote')}
        value={String(settings.voiceCallPauseSeconds ?? 2)}
        disabled={busy}
        onChange={(event) => void choose(Number(event.target.value))}
        className="w-full max-w-md"
      >
        {[1, 2, 3, 4].map((seconds) => (
          <option key={seconds} value={seconds}>
            {t(seconds === 1 ? 'voice.callPauseSecond' : 'voice.callPauseSeconds', { count: seconds })}
          </option>
        ))}
      </Select>
      {error === undefined ? null : <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
    </Card>
  );
}

function VoiceCleanupCard() {
  const [settings, setSettings] = useState<SettingsDTO | undefined>(undefined);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useSettingsLoad('settings', () => settingsService.read(), setSettings);
  useSettingsLoad('model-catalog', () => chatsService.models(), ({ models: available }) => setModels(available.map((model) => model.id)));

  async function save(next: Partial<SettingsDTO>): Promise<void> {
    if (settings === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setSettings(await settingsService.update(next));
    } catch {
      setError(t('settings.general.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (settings === undefined) return null;

  return (
    <Card className="flex flex-col gap-3">
      <SwitchField
        id="voice-cleanup-toggle"
        testId="voice-cleanup-toggle"
        label={t('voice.cleanup')}
        hint={t('voice.cleanupNote')}
        disabled={busy}
        checked={settings.voiceCleanup}
        onChange={(checked) => void save({ voiceCleanup: checked })}
      />
      {settings.voiceCleanup ? (
        <Select
          id="voice-cleanup-model"
          data-testid="voice-cleanup-model"
          label={t('voice.cleanupModel')}
          value={settings.voiceCleanupModel}
          disabled={busy}
          onChange={(event) => void save({ voiceCleanupModel: event.target.value })}
          className="w-full max-w-md"
        >
          <option value="">{t('voice.cleanupModelDefault')}</option>
          {models.map((model) => (
            <option key={model} value={model}>
              {model}
            </option>
          ))}
        </Select>
      ) : null}
      {error === undefined ? null : <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
    </Card>
  );
}

/** The whisper model for voice transcription (docs/specs/Spec-Pop-General.md §14). */
function VoiceModelCard() {
  const [status, setStatus] = useState<VoiceModelStatus[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  useSettingsLoad('voice-models', () => voiceService.models(), (result) => {
    setStatus(result.models); setSelected(result.selected);
  });

  async function reload(): Promise<void> {
    try {
      const result = await voiceService.models();
      setStatus(result.models);
      setSelected(result.selected);
    } catch {
      // Leave what is shown.
    }
  }

  async function choose(name: string): Promise<void> {
    setBusy(true);
    setFailed(false);
    setNote(t('voice.installing'));
    try {
      await voiceService.select(name);
      setSelected(name);
      setNote(undefined);
      await reload();
    } catch {
      setFailed(true);
      setNote(t('voice.installFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      <Select
        id="voice-model"
        data-testid="voice-model"
        label={t('voice.model')}
        value={selected}
        disabled={busy}
        onChange={(event) => void choose(event.target.value)}
        className="w-full max-w-md"
        hint={t('voice.hint')}
      >
        {status.map((model) => (
          <option key={model.name} value={model.name}>
            {model.name} · {model.approxMb} MB
            {model.installed ? '' : ` · ${t('voice.notInstalled')}`}
          </option>
        ))}
      </Select>
      {note !== undefined ? <StatusNote failed={failed}>{note}</StatusNote> : null}
    </Card>
  );
}


function AppearanceSection() {
  const choice = useThemeStore((state) => state.choice);
  const setChoice = useThemeStore((state) => state.setChoice);
  const palette = useThemeStore((state) => state.palette);
  const setPalette = useThemeStore((state) => state.setPalette);
  const mode = useThemeStore((state) => state.mode);

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 text-sm text-[var(--key-fg-dim)]">{t('settings.appearance.palette')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="settings-palettes">
            {PALETTES.map((entry) => (
              <Pressable
                key={entry.id}
                type="button"
                data-testid={`settings-palette-${entry.id}`}
                aria-pressed={entry.id === palette}
                onClick={() => setPalette(entry.id)}
                className="flex min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] p-1 text-left"
              >
                {/* The tile carries its own theme, so it shows what choosing it would look like. */}
                <span
                  aria-hidden="true"
                  data-palette={entry.id}
                  data-theme={mode}
                  className={`flex h-14 items-end gap-1.5 rounded-[var(--radius-control)] border bg-[var(--bg)] p-2 ${
                    entry.id === palette ? 'border-[var(--accent)]' : 'border-[var(--border)]'
                  }`}
                >
                  <span className="h-6 flex-1 rounded border border-[var(--border)] bg-[var(--panel-bg)]" />
                  <span className="h-2 w-6 rounded-full bg-[var(--muted)]" />
                  <span className="h-4 w-4 rounded-full bg-[var(--accent)]" />
                </span>
                <span className={`truncate px-1 text-sm ${entry.id === palette ? 'text-[var(--screen-fg)]' : 'text-[var(--muted)]'}`}>
                  {entry.name}
                </span>
              </Pressable>
            ))}
          </div>
        </fieldset>
        <Select
          id="settings-theme"
          data-testid="settings-theme"
          label={t('settings.appearance.theme')}
          value={choice}
          onChange={(event) => setChoice(event.target.value as ThemeChoice)}
        >
          <option value="system">{t('settings.appearance.system')}</option>
          <option value="light">{t('settings.appearance.light')}</option>
          <option value="dark">{t('settings.appearance.dark')}</option>
        </Select>
        <p className="text-xs text-[var(--muted)]">{t('settings.appearance.note')}</p>
      </Card>

      <FontSizeCard />
    </div>
  );
}

/** Device-scoped like the theme: the root font-size, remembered per device. */
function FontSizeCard() {
  const choice = useFontStore((state) => state.choice);
  const setChoice = useFontStore((state) => state.setChoice);

  return (
    <Card className="flex flex-col gap-4">
      <Select
        id="settings-font-size"
        data-testid="settings-font-size"
        label={t('settings.appearance.fontSize')}
        value={choice}
        onChange={(event) => setChoice(event.target.value as FontSizeChoice)}
      >
        <option value="small">{t('settings.appearance.fontSmall')}</option>
        <option value="default">{t('settings.appearance.fontDefault')}</option>
        <option value="large">{t('settings.appearance.fontLarge')}</option>
        <option value="xlarge">{t('settings.appearance.fontXlarge')}</option>
        <option value="huge">{t('settings.appearance.fontHuge')}</option>
      </Select>
      <p className="text-xs text-[var(--muted)]">{t('settings.appearance.fontNote')}</p>
    </Card>
  );
}

/**
 * How the installed PWA notices a new build (docs/specs/Spec-Pop-General.md §15).
 * Automatic checks and activation are fixed product behavior; "Check now"
 * remains available for an immediate manual check.
 */
function AppUpdatesCard() {
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<string | undefined>(undefined);
  const client = clientEnvironment();

  async function updateNow(): Promise<void> {
    setChecking(true);
    setResult(undefined);
    try {
      const outcome = await checkForUpdateNow();
      setChecking(false);

      if (outcome === 'update-found') {
        setApplying(true);
        setResult(t('settings.updates.applying'));
        await applyUpdate();
        return;
      }

      setResult(
        outcome === 'up-to-date'
          ? t('settings.updates.current')
          : t(outcome === 'error' ? 'settings.updates.checkFailed' : 'settings.updates.checkUnavailable'),
      );
    } catch {
      setResult(t('settings.updates.applyFailed'));
    } finally {
      setChecking(false);
      setApplying(false);
    }
  }

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{client.deviceLabel}</h2>
        <p className="text-xs text-[var(--muted)]">
          {client.kind === 'pwa'
            ? t('settings.updates.deviceSubtitleInstalled', { device: client.deviceLabel.toLowerCase() })
            : t('settings.updates.deviceSubtitleBrowser', { device: client.deviceLabel.toLowerCase() })}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Row label={t('settings.updates.appType')} value={client.appLabel} testId="update-local-kind" />
        <Row
          label={t('settings.updates.localVersion')}
          value={LOCAL_POP_AGENT_VERSION}
          testId="update-local-version"
        />
      </div>
      {result !== undefined ? (
        <p role="status" data-testid="update-check-result" className="text-sm text-[var(--muted)]">
          {result}
        </p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="ghost"
          data-testid="update-check-now"
          disabled={checking || applying}
          onClick={() => void updateNow()}
        >
          {applying
            ? t('settings.updates.applying')
            : checking
              ? t('settings.updates.checking')
              : t('settings.updates.checkForUpdates')}
        </Button>
      </div>
      <p data-testid="updates-automatic-status" className="text-xs text-[var(--muted)]">{t('settings.updates.automaticApplyHint')}</p>
      <UpdateDiagnostics />
    </Card>
  );
}

/** Web Push opt-in (docs/specs/Spec-Pop-General.md §14). Device-scoped, like the theme. */
function NotificationsSection() {
  const [supported] = useState(() => pushService.supported());
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void pushService.isSubscribed().then(setSubscribed);
  }, []);

  async function toggle(): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      if (subscribed) {
        await pushService.disable();
        setSubscribed(false);
      } else {
        setSubscribed(await pushService.enable());
      }
    } catch {
      // The switch stays where it truly is; say that the change did not take.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      {failed ? <StatusNote failed>{t('settings.notifications.failed')}</StatusNote> : null}
      {supported ? (
        <SwitchField
          id="notifications-toggle"
          testId="notifications-toggle"
          disabled={busy}
          checked={subscribed}
          onChange={() => void toggle()}
          label={t('settings.notifications.title')}
          hint={t('settings.notifications.note')}
        />
      ) : (
        <p className="text-sm text-[var(--muted)]">{t('settings.notifications.unsupported')}</p>
      )}
    </Card>
  );
}

function SecuritySection() {
  const navigate = useNavigate();
  const signOut = useAuthStore((state) => state.signOut);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [issuedKey, setIssuedKey] = useState<string | undefined>(() =>
    pendingRecovery.read('change-password'),
  );
  const [recoverySaved, setRecoverySaved] = useState(false);

  const canSubmit = current.length > 0 && next.length >= 10 && next === confirmation && !busy;

  async function changePassword(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;

    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      // The reply carries a token on the new epoch, so this device stays in.
      const { token, recoveryKey } = await authService.changePassword(current, next);
      session.refresh(token);
      pendingRecovery.write('change-password', recoveryKey);
      setIssuedKey(recoveryKey);
      setRecoverySaved(false);
      setCurrent('');
      setNext('');
      setConfirmation('');
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code === 'invalid_credentials'
          ? t('login.invalid')
          : t('error.generic'),
      );
    } finally {
      setBusy(false);
    }
  }

  // Reported beside the button that caused it, not in the password form.
  const [othersNote, setOthersNote] = useState<{ text: string; failed: boolean }>();
  async function signOutOthers(): Promise<void> {
    if (!window.confirm(t('settings.security.signOutOthersConfirm'))) return;
    setOthersNote(undefined);
    try {
      const { token } = await authService.signOutOthers();
      session.refresh(token);
      setOthersNote({ text: t('settings.security.signedOutOthers'), failed: false });
    } catch {
      setOthersNote({ text: t('error.generic'), failed: true });
    }
  }

  if (issuedKey !== undefined) {
    return (
      <Card className="flex flex-col gap-5">
        <div>
          <h2 className="text-base font-semibold">{t('recover.newKeyTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--key-fg-dim)]">{t('recover.newKeyBody')}</p>
        </div>
        <RecoveryKeyPanel recoveryKey={issuedKey} idPrefix="password-change" />
        <CheckField
          id="password-change-saved-key"
          testId="password-change-saved-key"
          label={t('setup.recovery.confirm')}
          checked={recoverySaved}
          onChange={setRecoverySaved}
        />
        <div>
          <Button
            type="button"
            disabled={!recoverySaved}
            onClick={() => {
              pendingRecovery.clear();
              setIssuedKey(undefined);
              setNotice(t('settings.security.passwordChanged'));
            }}
          >
            {t('common.continue')}
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <form className="flex flex-col gap-4" onSubmit={(event) => void changePassword(event)}>
          <h2 className="text-base font-semibold">{t('settings.security.changePassword')}</h2>

          <TextField
            id="settings-current-password"
            data-testid="settings-current-password"
            type="password"
            autoComplete="current-password"
            label={t('settings.security.currentPassword')}
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
          <TextField
            id="settings-new-password"
            data-testid="settings-new-password"
            type="password"
            autoComplete="new-password"
            label={t('settings.security.newPassword')}
            hint={t('setup.password.hint')}
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
          <TextField
            id="settings-confirm-password"
            data-testid="settings-confirm-password"
            type="password"
            autoComplete="new-password"
            label={t('settings.security.confirmPassword')}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />

          {error !== undefined ? (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : null}
          {notice !== undefined ? (
            <p role="status" className="text-sm text-[var(--success)]">
              {notice}
            </p>
          ) : null}

          <div className="flex gap-2">
            <Button type="submit" data-testid="settings-change-password" disabled={!canSubmit}>
              {t('common.save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setCurrent('');
                setNext('');
                setConfirmation('');
                setError(undefined);
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t('settings.security.signOutOthers')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('settings.security.signOutOthersBody')}</p>
        <div>
          <Button
            type="button"
            variant="ghost"
            data-testid="settings-sign-out-others"
            onClick={() => void signOutOthers()}
          >
            {t('settings.security.signOutOthers')}
          </Button>
        </div>
        {othersNote === undefined ? null : (
          <StatusNote failed={othersNote.failed} testId="settings-sign-out-others-result">{othersNote.text}</StatusNote>
        )}
        <PasskeyControls />
      </Card>

      <Card className="flex flex-col gap-3">
        <div>
          <Button
            type="button"
            variant="danger"
            data-testid="settings-sign-out"
            onClick={() => {
              signOut();
              void navigate('/login');
            }}
          >
            {t('settings.security.signOut')}
          </Button>
        </div>
      </Card>
    </div>
  );
}

/**
 * Settings → Updates (docs/specs/Spec-Pop-General.md §15): device and server first, with the
 * AI runtime behind an advanced disclosure. The shell still fetches/builds
 * commits; once a clean committed checkout differs
 * from the boot commit, this screen can drain work and hand activation to the
 * external restart/health/rollback supervisor.
 */
function UpdatesSection() {
  const [update, setUpdate] = useState<import('@pop-agent/shared').UpdateStatusResponse | undefined>(
    undefined,
  );
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [cancellingDeployment, setCancellingDeployment] = useState(false);
  const [preparingPi, setPreparingPi] = useState(false);
  const [activatingPi, setActivatingPi] = useState(false);
  const [refreshNote, setRefreshNoteText] = useState<string | undefined>(undefined);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const setRefreshNote = (text: string | undefined, failed = false): void => {
    setRefreshNoteText(text);
    setRefreshFailed(failed);
  };
  const [appSettings, setAppSettings] = useState<SettingsDTO | undefined>(undefined);
  const [savingSetting, setSavingSetting] = useState(false);

  async function load(refresh: boolean): Promise<void> {
    if (refresh) {
      setRefreshing(true);
      setRefreshNote(undefined);
    }
    try {
      await settingsResources.load('update-status', () => settingsService.updateStatus(refresh), refresh);
      if (refresh) {
        const stale = Boolean(settingsResources.state('update-status').error);
        setRefreshNote(t(stale ? 'settings.updates.refreshFailed' : 'settings.updates.refreshed'), stale);
      }
    } finally {
      if (refresh) setRefreshing(false);
    }
  }

  const updateResource = useSettingsLoad('update-status', () => settingsService.updateStatus(false), setUpdate);
  useSettingsLoad('settings', () => settingsService.read(), setAppSettings);

  const popAgentOutdated =
    update?.popAgent.latest !== undefined &&
    compareVersions(update.popAgent.latest, update.popAgent.current) > 0;
  const piOutdated =
    update?.pi.latest !== undefined && compareVersions(update.pi.latest, update.pi.current) > 0;
  const deployment = update?.deployment;
  const deploymentBusy =
    deployment?.phase === 'waiting-idle' ||
    deployment?.phase === 'restarting' ||
    deployment?.phase === 'rolling-back';
  const piCandidateBusy =
    update?.pi.candidate?.phase === 'installing' ||
    update?.pi.candidate?.phase === 'validating' ||
    update?.pi.candidate?.phase === 'waiting-idle' ||
    update?.pi.candidate?.phase === 'activating' ||
    update?.pi.candidate?.phase === 'rolling-back';

  useEffect(() => {
    if (!deploymentBusy && !piCandidateBusy) return;
    const timer = setInterval(() => void load(false), 2_000);
    return () => clearInterval(timer);
  }, [deploymentBusy, piCandidateBusy]);

  async function saveAutomaticUpdate(patch: Partial<SettingsDTO>): Promise<void> {
    if (appSettings === undefined || savingSetting) return;
    setSavingSetting(true);
    setRefreshNote(undefined);
    try {
      setAppSettings(await settingsService.update(patch));
    } catch {
      setRefreshNote(t('settings.updates.settingFailed'), true);
    } finally {
      setSavingSetting(false);
    }
  }

  async function preparePiCandidate(): Promise<void> {
    const generation = session.generation();
    setPreparingPi(true);
    setRefreshNote(undefined);
    try {
      const result = await settingsService.preparePiCandidate();
      if (result.ok && generation === session.generation()) {
        const current = settingsResources.state('update-status').data as typeof update;
        if (current) settingsResources.accept('update-status', { ...current, pi: { ...current.pi, candidate: result.candidate } });
      }
    } catch {
      setRefreshNote(t('settings.updates.piPrepareFailed'), true);
    } finally {
      setPreparingPi(false);
    }
  }

  async function activatePiCandidate(): Promise<void> {
    if (!window.confirm(t('settings.updates.piActivateConfirm'))) return;
    const generation = session.generation();
    setActivatingPi(true);
    setRefreshNote(undefined);
    try {
      const result = await settingsService.activatePiCandidate();
      if (result.ok && generation === session.generation()) {
        const current = settingsResources.state('update-status').data as typeof update;
        if (current) settingsResources.accept('update-status', { ...current, pi: { ...current.pi, candidate: result.candidate } });
      }
    } catch {
      setRefreshNote(t('settings.updates.piActivateFailed'), true);
    } finally {
      setActivatingPi(false);
    }
  }

  async function restartWhenIdle(): Promise<void> {
    if (!window.confirm(t('settings.updates.restartConfirm'))) return;
    const generation = session.generation();
    setDeploying(true);
    setRefreshNote(undefined);
    try {
      const result = await settingsService.restartWhenIdle();
      if (result.ok && generation === session.generation()) {
        const current = settingsResources.state('update-status').data as typeof update;
        if (current) settingsResources.accept('update-status', { ...current, deployment: result.deployment });
        setRefreshNote(t('settings.updates.restartScheduled'));
      }
    } catch {
      setRefreshNote(t('settings.updates.restartFailed'), true);
    } finally {
      setDeploying(false);
    }
  }

  async function cancelRestart(): Promise<void> {
    setCancellingDeployment(true);
    setRefreshNote(undefined);
    try {
      await settingsService.cancelRestart();
      await load(false);
      setRefreshNote(t('settings.updates.restartCancelled'));
    } catch {
      setRefreshNote(t('settings.updates.cancelFailed'), true);
    } finally {
      setCancellingDeployment(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <AppUpdatesCard />

      {refreshNote !== undefined ? (
        <StatusNote failed={refreshFailed} testId="update-refresh-result">{refreshNote}</StatusNote>
      ) : null}

      <Card className="flex flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold">{t('settings.updates.yourServer')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('settings.updates.serverSubtitle')}</p>
        </div>

        <div className="flex flex-col gap-2">
          <Row
            label={t('settings.updates.serverVersion')}
            value={update?.popAgent.current ?? '…'}
            testId="update-pop-agent-version"
          />
          <Row
            label={t('settings.updates.serverStatus')}
            value={deployment === undefined ? t('settings.updates.unknown')
              : deployment.phase === 'pending' && !deployment.prepared ? t('settings.updates.validationRequired')
              : t(`settings.updates.status.${deployment.phase}`)}
            testId="update-deployment-phase"
          />
          <Row
            label={t('settings.updates.availableUpdate')}
            value={updateResource.error ? t('settings.updates.checkFailed')
              : update === undefined ? t('settings.updates.notChecked')
              : update.popAgent.latest === undefined ? t('settings.updates.checkUnavailableRelease')
              : popAgentOutdated ? update.popAgent.latest : t('settings.updates.noNewerRelease')}
            testId="update-server-available"
          />
        </div>

        {deployment?.clean === false ? (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {t('settings.updates.dirtyTree')}
          </p>
        ) : null}
        {deployment?.pending && deployment.clean && !deployment.prepared ? (
          <p role="status" className="text-sm text-[var(--muted)]">{t('settings.updates.validationHint')}</p>
        ) : null}
        {deployment?.error !== undefined ? (
          <p role="alert" className="text-sm text-[var(--danger)]">{deployment.error}</p>
        ) : null}
        {deployment?.failedRef !== undefined ? (
          <p className="text-xs text-[var(--muted)]">
            {t('settings.updates.failedRef', { ref: deployment.failedRef })}
          </p>
        ) : null}
        {deployment?.pending ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              data-testid="update-restart-when-idle"
              disabled={!deployment.clean || !deployment.prepared || deploymentBusy || deploying}
              onClick={() => void restartWhenIdle()}
            >
              {deploymentBusy || deploying
                ? t('settings.updates.waitingForIdle')
                : t('settings.updates.restartWhenIdle')}
            </Button>
            {deployment.phase === 'waiting-idle' ? (
              <Button
                type="button"
                variant="ghost"
                data-testid="update-cancel-restart"
                disabled={cancellingDeployment}
                onClick={() => void cancelRestart()}
              >
                {t('settings.updates.cancelRestart')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div>
          <Button
            type="button"
            variant="ghost"
            data-testid="update-refresh-server"
            disabled={refreshing}
            onClick={() => void load(true)}
          >
            {refreshing ? t('settings.updates.refreshingServer') : t('settings.updates.checkServerUpdates')}
          </Button>
        </div>

        <details className="border-t border-[var(--border)] pt-4">
          <summary className="cursor-pointer text-sm font-medium">{t('settings.updates.technicalDetails')}</summary>
          <div className="mt-3 flex flex-col gap-3">
            <Row label={t('settings.updates.runningCommit')} value={deployment?.runningCommit ?? '…'} testId="update-pop-agent-current" />
            {deployment?.pending ? <Row label={t('settings.updates.checkoutCommit')} value={deployment.headCommit} testId="update-head-commit" /> : null}
            <h3 className="text-sm font-medium">{t('settings.updates.manualUpdate')}</h3>
            <p className="text-xs text-[var(--muted)]">{t('settings.updates.how')}</p>
            <pre className="overflow-x-auto rounded bg-[var(--input-bg)] p-2 font-mono text-xs">
              {update?.updateCommand ?? '…'}
            </pre>
            <div>
              <Button
                type="button"
                variant="ghost"
                data-testid="update-copy-command"
                disabled={!update?.updateCommand}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(update?.updateCommand ?? '')
                    .then(() => setCopied(true));
                }}
              >
                {copied ? t('settings.updates.copied') : t('settings.updates.copy')}
              </Button>
            </div>
          </div>
        </details>
      </Card>

      <details className="rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--panel-bg)] p-6">
        <summary data-testid="update-ai-runtime" className="cursor-pointer text-base font-semibold">
          {t('settings.updates.aiRuntime')} · <span className="text-[var(--muted)]">{t('settings.updates.advanced')}</span>
        </summary>
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-xs text-[var(--muted)]">{t('settings.updates.piDescription')}</p>
          <div className="flex flex-col gap-2">
            <Row
              label={t('settings.updates.piActive')}
              value={update?.pi.current ?? '…'}
              testId="update-pi-current"
            />
            <Row
              label={t('settings.updates.piRecommended')}
              value={update?.pi.recommended ?? '…'}
              testId="update-pi-recommended"
            />
            <Row
              label={t('settings.updates.piLatest')}
              value={update?.pi.latest ?? t('settings.updates.unknown')}
              testId="update-pi-latest"
            />
          </div>
          {piOutdated ? (
            <p data-testid="update-pi-available" className="text-sm text-[var(--accent)]">
              {t('settings.updates.piAvailable', { version: update?.pi.latest ?? '' })}
            </p>
          ) : null}
          {appSettings === undefined ? null : (
            <Select
              id="updates-pi-policy"
              data-testid="updates-pi-policy"
              label={t('settings.updates.updatePolicy')}
              hint={t(`settings.updates.piPolicyHint.${appSettings.piUpdatePolicy}`)}
              disabled={savingSetting}
              value={appSettings.piUpdatePolicy}
              onChange={(event) =>
                void saveAutomaticUpdate({
                  piUpdatePolicy: event.target.value as SettingsDTO['piUpdatePolicy'],
                })
              }
            >
              <option value="keep-current">{t('settings.updates.piPolicy.keepCurrent')}</option>
              <option value="recommended">{t('settings.updates.piPolicy.recommended')}</option>
              <option value="latest">{t('settings.updates.piPolicy.latest')}</option>
            </Select>
          )}
          <p className="text-xs text-[var(--muted)]">{t('settings.updates.piPolicyPhaseTwo')}</p>
          {update?.pi.candidate === undefined || update.pi.candidate.phase === 'idle' ? null : (
            <p
              data-testid="update-pi-candidate-status"
              className={update.pi.candidate.phase === 'failed' ? 'text-xs text-[var(--danger)]' : 'text-xs text-[var(--muted)]'}
            >
              {t(`settings.updates.piCandidate.${update.pi.candidate.phase}`, {
                version: update.pi.candidate.version ?? '',
              })}
              {update.pi.candidate.error === undefined ? '' : ` ${update.pi.candidate.error}`}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              data-testid="update-pi-prepare"
              disabled={
                preparingPi ||
                activatingPi ||
                piCandidateBusy ||
                appSettings?.piUpdatePolicy === 'keep-current'
              }
              onClick={() => void preparePiCandidate()}
            >
              {preparingPi || update?.pi.candidate?.phase === 'installing' || update?.pi.candidate?.phase === 'validating'
                ? t('settings.updates.piPreparing')
                : t('settings.updates.piPrepare')}
            </Button>
            {update?.pi.candidate?.phase === 'ready' ? (
              <Button
                type="button"
                data-testid="update-pi-activate"
                disabled={activatingPi}
                onClick={() => void activatePiCandidate()}
              >
                {activatingPi
                  ? t('settings.updates.piActivating')
                  : t('settings.updates.piActivate')}
              </Button>
            ) : null}
          </div>
        </div>
      </details>
    </div>
  );
}

function ServerSection() {
  const [info, setInfo] = useState<ServerInfoResponse | undefined>(undefined);

  useSettingsLoad('server-info', () => serverService.info(), setInfo);

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <Row label={t('settings.server.cpu')} value={info ? `${info.cpu.model} (${info.cpu.cores})` : '…'} testId="server-cpu" />
        <Row
          label={t('settings.server.load')}
          value={info ? info.cpu.load.map((n) => n.toFixed(2)).join(' / ') : '…'}
          testId="server-load"
        />
        <Row label={t('settings.server.memory')} value={info ? `${formatBytes(info.memory.used)} / ${formatBytes(info.memory.total)}` : '…'} testId="server-memory" />
        <Row
          label={t('settings.server.disk')}
          value={info && info.disk.free !== null && info.disk.total !== null ? `${formatBytes(info.disk.free)} ${t('settings.server.freeOf')} ${formatBytes(info.disk.total)}` : '…'}
          testId="server-disk"
        />
        <Row label={t('settings.server.uptime')} value={info ? formatDuration(info.uptimeSeconds) : '…'} testId="server-uptime" />
        <Row label={t('settings.server.processUptime')} value={info ? formatDuration(info.processUptimeSeconds) : '…'} testId="server-process-uptime" />
      </Card>

      <Card className="flex flex-col gap-3">
        <Row label={t('settings.server.time')} value={info ? serverClock(info.serverTime, info.timezone) : '…'} testId="server-time" />
        <Row label={t('settings.server.timezone')} value={info?.timezone ?? '…'} testId="server-timezone" />
        <Row label={t('settings.server.popAgent')} value={info ? `${info.popAgentVersion} (${info.commit})` : '…'} testId="server-pop-agent" />
      </Card>

      <Card className="flex flex-col gap-3">
        <Row label={t('settings.server.db')} value={info && info.dbBytes !== null ? formatBytes(info.dbBytes) : '…'} testId="server-db" />
        <Row label={t('settings.server.workspaceSize')} value={info && info.workspaceBytes !== null ? formatBytes(info.workspaceBytes) : '…'} testId="server-workspace" />
        <Row label={t('settings.server.dataDir')} value={info?.dataDir ?? '…'} testId="server-datadir" />
        <Row label={t('settings.server.workspace')} value={info?.workspace ?? '…'} testId="server-workspace-path" />
      </Card>

      <ServerSoftwareCard />
      <ServerControls llmStopped={info?.llmStopped} />
    </div>
  );
}

function ServerSoftwareCard() {
  const [software, setSoftware] = useState<import('@pop-agent/shared').UpdateStatusResponse | undefined>(undefined);

  useSettingsLoad('update-status', () => settingsService.updateStatus(false), setSoftware);

  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="text-base font-semibold">{t('settings.server.software')}</h2>
        <p className="text-xs text-[var(--muted)]">{t('settings.server.softwareHint')}</p>
      </div>
      <Row label="Node" value={software?.node ?? '…'} testId="server-node" />
      {(software?.environment ?? []).map((tool) => (
        <Row key={tool.name} label={tool.name} value={tool.version} testId={`server-software-${tool.name}`} />
      ))}
    </Card>
  );
}

export function ServerControls({ llmStopped: reported }: { llmStopped: boolean | undefined }) {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState(false);
  const [actionDone, setActionDone] = useState(false);
  // The reported state arrives with the info fetch; a click updates it
  // locally so the label follows the action without another round trip.
  const [llmStopped, setLlmStopped] = useState(reported);
  useEffect(() => setLlmStopped(reported), [reported]);

  async function act(action: string, fn: () => Promise<unknown>): Promise<void> {
    setBusy(action);
    setActionError(false);
    setActionDone(false);
    try {
      await fn();
      setActionDone(true);
    } catch {
      setActionError(true);
    } finally {
      setBusy(undefined);
    }
  }

  const hint = (text: string) => <p className="text-xs text-[var(--muted)]">{text}</p>;

  return (
    <div className="flex flex-col gap-4">
      {actionError ? <p role="alert" className="text-sm text-[var(--danger)]">{t('settings.server.actionFailed')}</p> : null}
      {actionDone ? <p role="status" className="text-sm text-[var(--muted)]">{t('settings.server.actionDone')}</p> : null}
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">
            {t('settings.server.dangerLlm')}
          </h2>
          <p className="text-sm text-[var(--muted)]" role="status">{llmStopped === undefined ? t('settings.server.unknown') : llmStopped ? t('settings.server.paused') : t('settings.server.running')}</p>
          <div className="flex flex-col items-start gap-2 py-2">
            <Button
              variant="ghost"
              disabled={busy !== undefined || llmStopped !== false}
              data-testid="server-llm-stop"
              onClick={() => {
                if (!window.confirm(t('settings.server.llmStopConfirm'))) return;
                void act('llm-stop', async () => {
                  await serverService.llmStop();
                  setLlmStopped(true);
                });
              }}
            >
              {t('settings.server.llmStop')}
            </Button>
            {hint(t('settings.server.llmStopHint'))}
          </div>
          <div className="flex flex-col items-start gap-2 py-2">
            <Button
              variant="ghost"
              disabled={busy !== undefined || llmStopped === undefined}
              data-testid="server-llm-start"
              onClick={() => {
                if (!llmStopped && !window.confirm(t('settings.server.llmRestartConfirm'))) return;
                void act('llm-start', async () => {
                  await serverService.llmStart();
                  setLlmStopped(false);
                });
              }}
            >
              {llmStopped ? t('settings.server.llmStart') : t('settings.server.llmRestart')}
            </Button>
            {hint(
              llmStopped ? t('settings.server.llmStartHint') : t('settings.server.llmRestartHint'),
            )}
          </div>
        </div>
      </Card>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">
            {t('settings.server.dangerService')}
          </h2>
          <div className="flex flex-col items-start gap-2 py-2">
            <Button
              variant="ghost"
              disabled={busy !== undefined}
              data-testid="server-restart"
              onClick={() => {
                if (!window.confirm(t('settings.server.restartConfirm'))) return;
                void act('restart', () => serverService.restart());
              }}
            >
              {t('settings.server.restart')}
            </Button>
            {hint(t('settings.server.restartHint'))}
          </div>
          <details className="border-t border-[var(--border)] pt-4">
            <summary className="cursor-pointer text-sm font-medium text-[var(--danger)]">{t('settings.server.shutdown')}</summary>
          <div className="flex flex-col items-start gap-2 py-2">
            <Button
              variant="danger"
              disabled={busy !== undefined}
              data-testid="server-stop"
              onClick={() => {
                if (!window.confirm(t('settings.server.stopConfirm1'))) return;
                if (!window.confirm(t('settings.server.stopConfirm2'))) return;
                void act('stop', () => serverService.stop());
              }}
            >
              {t('settings.server.stop')}
            </Button>
            {hint(t('settings.server.stopHint'))}
          </div>
          </details>
        </div>
      </Card>
    </div>
  );
}

/**
 * The server's clock in the server's own time zone, since the row beneath it
 * names that zone. An unknown zone name falls back to this device's.
 */
function serverClock(iso: string, timeZone: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { timeZone });
  } catch {
    return new Date(iso).toLocaleString();
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(1)} ${units[unit]}`;
}

function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function AboutSection() {
  const [about, setAbout] = useState<AboutResponse | undefined>(undefined);

  useSettingsLoad('about', () => settingsService.about(), setAbout);

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <Row label={t('settings.about.popAgent')} value={about?.popAgentVersion ?? '…'} testId="about-pop-agent" />
        <Row label={t('settings.about.node')} value={about?.nodeVersion ?? '…'} testId="about-node" />
        <Row label={t('settings.about.pi')} value={about?.piVersion ?? '…'} testId="about-pi" />
        <a
          href="https://github.com/viniciusbuscacio/pop-agent"
          target="_blank"
          rel="noreferrer noopener"
          className="text-sm text-[var(--accent)] underline underline-offset-2"
        >
          {t('settings.about.repo')}
        </a>
        <p className="text-xs text-[var(--muted)]">{t('settings.about.iconCredit')}</p>
      </Card>

    </div>
  );
}

function Row({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-4 text-sm">
      <span className="min-w-0 text-[var(--key-fg-dim)]">{label}</span>
      <span data-testid={testId} className="min-w-0 break-words text-right text-[var(--screen-fg)]">
        {value}
      </span>
    </div>
  );
}
