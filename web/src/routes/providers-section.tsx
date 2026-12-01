import { SettingsSubscreenHeader, useSettingsDetail, useSettingsView } from './settings-breadcrumbs';
import { useSettingsLoad } from '../ui/settings-sync';
import { healthMonitor } from '../services/health';
import { useEffect, useRef, useState } from 'react';
import type {
  ModelCatalogSource,
  ModelDTO,
  ProviderStatusDTO,
  ProviderSubscriptionUsageResponse,
  ProviderUsageWindowDTO,
  ProvidersResponse,
} from '@pop-agent/shared';
import { t } from '../i18n';
import { formatDollars } from '../lib/money';
import { loadProviderCredits } from '../lib/provider-credits-cache';
import { normalizeBaseUrl, providersService } from '../services/providers';
import { chatsService } from '../services/chats';
import { cachedSubscriptionUsage, cacheSubscriptionUsage } from '../services/subscription-usage-cache';
import { settingsResources } from '../services/settings-resources';
import {
  Button,
  Card,
  StatusNote,
  SwitchField,
  FieldLabel,
  ModelPicker,
  Select,
  TextField,
  type ModelPickerOption,
} from '../ui/controls';
import { OAuthSection } from './oauth-section';

/**
 * Providers, rebuilt around adding one at a time (Vinicius, 03/08).
 *
 * The screen used to show every provider Pop Agent knows about, configured or not,
 * each an open form: six cards to read before finding the one you had set up.
 * Now it shows what you actually have. One button adds another, a wizard walks
 * the one path that provider needs, and each configured provider is a card
 * with Edit and Delete.
 *
 * **Priority is the whole ordering story.** It is a plain 1..N dropdown over
 * the providers you have configured, because that is the question a person
 * asks -- "who answers first" -- and a drag-to-reorder list answers it only
 * after you learn the gesture. The number feeds the fallback chain that
 * already existed (§15 fase 2): #1 answers, and a refusal walks down the list.
 *
 * Full-screen steps, never a drawer or a modal (permanent house veto): the
 * wizard replaces the list while it runs, and every step has a way back.
 */

/** What the picker offers. A builtin appears once; custom, as often as you like. */
interface Catalogue {
  /** A builtin provider id, or 'custom' for a new OpenAI-compatible instance. */
  id: string;
  labelKey: Parameters<typeof t>[0];
  kind: 'api-key' | 'oauth' | 'custom';
}

const CATALOGUE: Catalogue[] = [
  { id: 'openrouter', labelKey: 'provider.add.openrouter', kind: 'api-key' },
  { id: 'openai', labelKey: 'provider.add.openai', kind: 'api-key' },
  { id: 'openai-codex', labelKey: 'provider.add.openaiSubscription', kind: 'oauth' },
  { id: 'anthropic', labelKey: 'provider.add.anthropic', kind: 'api-key' },
  { id: 'github-copilot', labelKey: 'provider.add.copilot', kind: 'oauth' },
  { id: 'custom', labelKey: 'provider.add.custom', kind: 'custom' },
];

type View =
  | { kind: 'list' }
  | { kind: 'pick' }
  | { kind: 'sign-in'; providerId: string }
  | { kind: 'configure'; providerId: string; adding: true }
  | { kind: 'configure'; providerId: string; adding: false };

const CUSTOM_DRAFT_ID = 'custom-draft';

function customDraft(order: number): ProviderStatusDTO {
  return {
    id: CUSTOM_DRAFT_ID,
    name: 'Custom provider',
    authType: 'api-key',
    configured: false,
    source: null,
    defaultModel: '',
    serviceModel: '',
    allowCustomModel: true,
    baseURL: '',
    custom: true,
    order,
    enabled: true,
  };
}

/** `add`, `add:<id>`, `edit:<id>` and `signin:<id>`; anything else is the list. */
function parseView(raw: string | undefined, setup: boolean): View {
  if (raw === undefined) return { kind: setup ? 'pick' : 'list' };
  if (raw === 'add') return { kind: 'pick' };
  const cut = raw.indexOf(':');
  const kind = cut < 0 ? raw : raw.slice(0, cut);
  const providerId = cut < 0 ? '' : raw.slice(cut + 1);
  if (providerId.length === 0) return { kind: 'list' };
  if (kind === 'add') return { kind: 'configure', providerId, adding: true };
  if (kind === 'edit') return { kind: 'configure', providerId, adding: false };
  if (kind === 'signin') return { kind: 'sign-in', providerId };
  return { kind: 'list' };
}

function encodeView(view: View): string | undefined {
  if (view.kind === 'list') return undefined;
  if (view.kind === 'pick') return 'add';
  if (view.kind === 'sign-in') return `signin:${view.providerId}`;
  return `${view.adding ? 'add' : 'edit'}:${view.providerId}`;
}

/** Set when a run failed with an auth-class error; cleared on new evidence. */
function providerAuthErrorAt(provider: ProviderStatusDTO): string | undefined {
  return provider.authErrorAt;
}

export function ProvidersSection({ onSetupDone }: { onSetupDone?: () => void } = {}) {
  const [providers, setProviders] = useState<ProviderStatusDTO[]>([]);
  // Inside Settings the open sub-screen lives in the URL, so reload and the
  // browser's Back keep the place; during first-run setup it is local.
  const [rawView, setRawView] = useSettingsView();
  const view = parseView(rawView, onSetupDone !== undefined);
  const setView = (next: View): void => setRawView(encodeView(next));
  const [loaded, setLoaded] = useState(false);
  const [listVersion, setListVersion] = useState(0);
  const [error, setError] = useState<string | undefined>(undefined);
  useSettingsDetail(
    onSetupDone !== undefined || view.kind === 'list' ? undefined
      : view.kind === 'pick' ? t('provider.add')
      : providers.find((provider) => provider.id === view.providerId)?.name
        ?? (view.providerId === CUSTOM_DRAFT_ID ? customDraft(0).name : undefined),
    () => setView({ kind: 'list' }),
  );

  const resource = useSettingsLoad('providers', () => providersService.list(), (response) => {
    setProviders(response.providers); setLoaded(true); setError(undefined);
  });
  useEffect(() => {
    if (resource.error) { setError(t('provider.loadFailed')); setLoaded(true); }
  }, [resource.error]);

  // A link to a provider that no longer exists falls back to the list.
  const orphaned = loaded
    && (view.kind === 'configure' || view.kind === 'sign-in')
    && view.providerId !== CUSTOM_DRAFT_ID
    && !providers.some((provider) => provider.id === view.providerId);
  useEffect(() => {
    if (orphaned) setRawView(undefined);
  }, [orphaned, setRawView]);

  /** Configured is the only thing this screen counts: it is what you have. */
  const configured = providers
    .filter((provider) => provider.configured)
    .sort((left, right) => left.order - right.order);

  function absorb(response: ProvidersResponse): void {
    setProviders(response.providers);
    setListVersion((version) => version + 1);
  }

  if (!loaded) return <Card>{t('app.loading')}</Card>;

  if (error !== undefined && onSetupDone !== undefined) {
    return <Card>
      <p role="alert">{error}</p>
      <Button type="button" variant="ghost" data-testid="setup-skip-provider" onClick={onSetupDone}>
        {t('setup.provider.skip')}
      </Button>
    </Card>;
  }

  if (view.kind === 'pick') {
    return (
      <PickProvider
        configured={configured}
        setup={onSetupDone !== undefined}
        onCancel={() => onSetupDone === undefined ? setView({ kind: 'list' }) : onSetupDone()}
        onPicked={(providerId) => {
          setView({ kind: 'configure', providerId: providerId === 'custom' ? CUSTOM_DRAFT_ID : providerId, adding: true });
        }}
      />
    );
  }

  if (view.kind === 'sign-in') {
    const provider = providers.find(entry => entry.id === view.providerId);
    if (!provider) return null;
    return <Card className="flex flex-col gap-5">
      <StepHeader title={t('provider.signInAgain')} onBack={() => setView({ kind: 'list' })} />
      <OAuthSection provider={provider} onChanged={absorb} showIntro={false} reauthenticate />
    </Card>;
  }

  if (view.kind === 'configure') {
    // A custom provider being added exists only on this screen until saved.
    const provider = providers.find((entry) => entry.id === view.providerId)
      ?? (view.providerId === CUSTOM_DRAFT_ID ? customDraft(providers.length + 1) : undefined);
    if (provider === undefined) return null;
    return (
      <ConfigureProvider
        provider={provider}
        configured={configured}
        adding={view.adding}
        onChanged={absorb}
        {...(onSetupDone === undefined ? {} : { onSaved: onSetupDone })}
        onDone={() => {
          setView({ kind: onSetupDone === undefined ? 'list' : 'pick' });
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button type="button" data-testid="provider-add" onClick={() => setView({ kind: 'pick' })}>
          {t('provider.add')}
        </Button>
      </div>

      {error === undefined ? null : <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}

      {configured.length === 0 ? (
        <Card>
          <p className="text-sm text-[var(--muted)]">{t('provider.none')}</p>
        </Card>
      ) : (
        configured.map((provider, index) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            index={index}
            listVersion={listVersion}
            onChanged={absorb}
            onEdit={() => setView({ kind: 'configure', providerId: provider.id, adding: false })}
            onSignIn={() => setView(provider.authType === 'oauth' ? { kind: 'sign-in', providerId: provider.id } : { kind: 'configure', providerId: provider.id, adding: false })}
            onDelete={() => {
              setError(undefined);
              void remove(provider, absorb).catch(() => setError(t('provider.deleteFailed')));
            }}
          />
        ))
      )}
      <CatalogSourceCard />
    </div>
  );
}

function ProviderCard({
  provider,
  index,
  listVersion,
  onChanged,
  onEdit,
  onSignIn,
  onDelete,
}: {
  provider: ProviderStatusDTO;
  index: number;
  listVersion: number;
  onChanged: (response: ProvidersResponse) => void;
  onEdit: () => void;
  onSignIn: () => void;
  onDelete: () => void;
}) {
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | undefined>(undefined);
  const authErrorAt = providerAuthErrorAt(provider);
  const [modelName, setModelName] = useState<string>();
  useEffect(() => {
    let active = true;
    setModelName(undefined);
    if (provider.defaultModel) {
      void chatsService.models(provider.id).then(({ models }) => {
        if (active) setModelName(models.find((model) => model.id === provider.defaultModel)?.name);
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [provider.id, provider.defaultModel, listVersion]);

  async function toggleEnabled(): Promise<void> {
    setToggling(true);
    setToggleError(undefined);
    try {
      onChanged(await providersService.setEnabled(provider.id, !provider.enabled));
    } catch {
      setToggleError(t('provider.enableFailed'));
    } finally {
      setToggling(false);
    }
  }

  return (
    <Card
      padding="compact"
      className={`flex flex-col gap-3 ${provider.enabled ? '' : 'opacity-70'}`}
      data-testid={`provider-card-${provider.id}`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <SwitchField
          id={`provider-toggle-${provider.id}`}
          testId="provider-toggle"
          hideLabel
          label={provider.enabled ? t('provider.disable') : t('provider.enable')}
          checked={provider.enabled}
          disabled={toggling}
          onChange={() => void toggleEnabled()}
        />
        <p className="min-w-0 break-words text-base font-semibold" data-testid="provider-card-name">
          {provider.name}
        </p>
      </div>

      <div className="min-w-0">
        <Balance providerId={provider.id} listVersion={listVersion} />
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm text-[var(--screen-fg)]" data-testid="provider-card-details">
          <dt className="text-[var(--muted)]">{t('provider.model')}:</dt>
          <dd className="min-w-0 break-words">{modelName ?? (provider.defaultModel || t('provider.card.defaultModel'))}</dd>
          <dt className="text-[var(--muted)]">{t('provider.priority')}:</dt>
          <dd>{index + 1} · {t(!provider.enabled ? 'provider.priority.off' : index === 0 ? 'provider.card.firstChoice' : 'provider.card.fallback')}</dd>
          <dt className="text-[var(--muted)]">{t('provider.card.access')}:</dt>
          <dd>{t(provider.authType === 'oauth' ? 'provider.card.subscription' : 'provider.card.apiKey')}</dd>
          {provider.transcriptionAllowed === undefined ? null : (
            <>
              <dt className="text-[var(--muted)]">{t('provider.uses.summary')}:</dt>
              <dd data-testid="provider-card-uses">
                {[
                  ...(provider.enabled ? [t('provider.uses.llmShort')] : []),
                  ...(provider.transcriptionAllowed ? [t('provider.uses.transcription')] : []),
                  ...(provider.voiceCallsAllowed ? [t('provider.uses.calls')] : []),
                ].join(', ') || t('provider.uses.none')}
              </dd>
            </>
          )}
        </dl>
      </div>

      {provider.id === 'openai-codex' ? (
        <SubscriptionUsage providerId={provider.id} listVersion={listVersion} />
      ) : null}

      <div className={`grid gap-2 sm:flex sm:justify-end ${authErrorAt === undefined ? 'grid-cols-2' : 'grid-cols-[1fr_1fr_auto]'}`}>
        <Button
          type="button"
          variant="ghost"
          size="md"
          className="w-full sm:w-28"
          data-testid="provider-edit"
          onClick={onEdit}
        >
          {t('common.edit')}
        </Button>
        <Button
          type="button"
          variant="danger"
          size="md"
          className="w-full sm:w-28"
          data-testid="provider-delete"
          onClick={onDelete}
        >
          {t('shell.delete')}
        </Button>
        {authErrorAt === undefined ? null : (
          <Button
            type="button"
            variant="danger"
            size="md"
            data-testid="provider-sign-in-again"
            onClick={onSignIn}
            className="w-full whitespace-nowrap sm:w-auto sm:min-w-28"
          >
            {t('provider.signInAgain')}
          </Button>
        )}
      </div>
      {toggleError === undefined ? null : (
        <StatusNote failed testId="provider-toggle-error">{toggleError}</StatusNote>
      )}
    </Card>
  );
}

/**
 * The provider's own balance, for the ones that publish one (OpenRouter does).
 * Silent when it does not, or when the call fails: a row that cannot be
 * fetched is not news, and guessing at a number here would be worse than
 * saying nothing.
 */
function Balance({
  providerId,
  listVersion,
}: {
  providerId: string;
  listVersion: number;
}) {
  const [credits, setCredits] = useState<{ remaining: number; used: number } | null | undefined>(
    undefined,
  );

  useEffect(() => {
    let live = true;
    void loadProviderCredits(providerId, listVersion, providersService.credits).then((value) => {
      if (live) setCredits(value);
    });
    return () => {
      live = false;
    };
  }, [providerId, listVersion]);

  if (credits === undefined || credits === null) return null;
  return (
    <p className="break-words text-sm text-[var(--screen-fg)]" data-testid="provider-credits">
      {t('provider.credits', {
        remaining: formatDollars(credits.remaining),
        used: formatDollars(credits.used),
      })}
    </p>
  );
}

/** OpenAI's rolling allowance, kept inside its provider card (not Usage). */
function SubscriptionUsage({
  providerId,
  listVersion,
}: {
  providerId: string;
  listVersion: number;
}) {
  const [usage, setUsage] = useState<ProviderSubscriptionUsageResponse | null>(() => cachedSubscriptionUsage(providerId));

  const usageState = useSettingsLoad(`subscription:${providerId}`, () => providersService.subscriptionUsage(providerId), (value) => {
    cacheSubscriptionUsage(providerId, value);
    setUsage(value);
  }, false, false);
  useEffect(() => {
    void settingsResources.load(`subscription:${providerId}`, () => providersService.subscriptionUsage(providerId));
  }, [providerId, listVersion]);

  const unavailable = usageState.error ? <div className="mt-2 text-sm text-[var(--muted)]" role="status">
    <p>{t('provider.subscriptionUsage.unavailable')}</p>
    <Button type="button" variant="ghost" disabled={usageState.loading} onClick={() => {
      void settingsResources.load(`subscription:${providerId}`, () => providersService.subscriptionUsage(providerId));
    }}>{t('settings.sync.retry')}</Button>
  </div> : null;
  if (usage === null) return unavailable;
  const windows = [usage.primary, usage.secondary].filter(
    (window): window is ProviderUsageWindowDTO => window !== undefined,
  );
  return (
    <div className="mt-2 flex w-72 max-w-full flex-col gap-2" data-testid="provider-subscription-usage">
      {unavailable}
      {windows.map((window) => (
        <UsageWindow key={`${String(window.windowSeconds)}-${String(window.resetAt)}`} window={window} />
      ))}
      <p className="text-xs text-[var(--muted)]">
        {t('provider.subscriptionUsage.plan', {
          plan: usage.plan.charAt(0).toUpperCase() + usage.plan.slice(1),
        })}
      </p>
    </div>
  );
}

function UsageWindow({ window }: { window: ProviderUsageWindowDTO }) {
  const percent = Math.max(0, Math.min(100, window.usedPercent));
  const label =
    window.windowSeconds >= 6 * 24 * 60 * 60
      ? t('provider.subscriptionUsage.weekly')
      : t('provider.subscriptionUsage.hours', {
          hours: Math.max(1, Math.round(window.windowSeconds / 3600)),
        });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-sm">
        <span className="text-[var(--muted)]">{label}</span>
        <span className="font-medium">{Math.round(percent * 10) / 10}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 overflow-hidden rounded-full bg-[var(--border)]"
      >
        <span
          aria-hidden="true"
          className="block h-full rounded-full bg-[var(--accent)]"
          style={{ width: `${String(percent)}%` }}
        />
      </div>
      <p className="text-xs text-[var(--muted)]">
        {t('provider.subscriptionUsage.resets', {
          date: new Date(window.resetAt * 1000).toLocaleString([], {
            dateStyle: 'short',
            timeStyle: 'short',
          }),
        })}
      </p>
    </div>
  );
}

/**
 * Removing a provider means different things to different kinds, and all three
 * are irreversible enough to ask first: a key has to be pasted again, and a
 * subscription has to be signed into again from another device.
 */
async function remove(
  provider: ProviderStatusDTO,
  absorb: (response: ProvidersResponse) => void,
): Promise<void> {
  if (!window.confirm(t('provider.deleteConfirm', { name: provider.name }))) return;
  if (provider.custom === true) return absorb(await providersService.deleteCustom(provider.id));
  if (provider.authType === 'oauth') {
    await providersService.oauthLogout(provider.id);
    return absorb(await providersService.list());
  }
  absorb(await providersService.clearKey(provider.id));
}

/**
 * The way out of a step, inside the card it belongs to (Vinicius, 04/08).
 *
 * The wizard replaces the list rather than floating over it, so without this
 * the only way back was Cancel at the very bottom -- past every field, and
 * reading as "discard" rather than "up one level". The arrow is the app's own
 * (the Settings header and the skills editor use the same one), not a new
 * glyph to learn. Cancel stays: every Save has one (permanent house veto).
 */
function StepHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return <SettingsSubscreenHeader title={title} onBack={onBack} testId="provider-back" />;
}

/** Step one: which provider. A builtin already set up is not offered twice. */
function PickProvider({
  configured,
  setup = false,
  onCancel,
  onPicked,
}: {
  configured: ProviderStatusDTO[];
  setup?: boolean;
  onCancel: () => void;
  onPicked: (providerId: string) => void;
}) {
  const taken = new Set(configured.map((provider) => provider.id));

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <StepHeader title={t('provider.add')} onBack={onCancel} />
          <p className="text-sm text-[var(--muted)]">{t('provider.add.intro')}</p>
        </div>
        <div className="flex flex-col gap-2">
          {CATALOGUE.map((entry) => (
            <Button
              key={entry.id}
              type="button"
              variant="ghost"
              data-testid="provider-choice"
              disabled={entry.kind !== 'custom' && taken.has(entry.id)}
              onClick={() => onPicked(entry.id)}
              className="justify-between"
            >
              <span>{t(entry.labelKey)}</span>
              {entry.kind !== 'custom' && taken.has(entry.id) ? (
                <span className="text-xs text-[var(--muted)]">{t('provider.alreadyAdded')}</span>
              ) : null}
            </Button>
          ))}
        </div>
        <div>
          <Button type="button" variant="ghost" data-testid={setup ? 'setup-skip-provider' : undefined} onClick={onCancel}>
            {t(setup ? 'setup.provider.skip' : 'common.cancel')}
          </Button>
        </div>
      </Card>
    </div>
  );
}

/**
 * Step two and three in one screen: what this provider needs, then where it
 * sits in the order. The same screen is the Edit view -- there is nothing an
 * edit can change that adding did not ask, so a second layout would only be
 * two places to keep in step.
 */
function ConfigureProvider({
  provider,
  configured,
  adding,
  onChanged,
  onDone,
  onSaved,
}: {
  provider: ProviderStatusDTO;
  configured: ProviderStatusDTO[];
  adding: boolean;
  onChanged: (response: ProvidersResponse) => void;
  onDone: () => void;
  onSaved?: () => void;
}) {
  const [apiKey, setApiKey] = useState('');
  const [name, setName] = useState(provider.name);
  const [baseURL, setBaseURL] = useState(provider.baseURL ?? '');
  const [model, setModel] = useState(provider.defaultModel);
  // Empty means "follow the chat model" (docs/specs/Spec-Pop-General.md §15). The card shows the
  // resolved value, so a provider that never chose one still reads sensibly;
  // choosing the chat model again is what clears it.
  const [serviceModel, setServiceModel] = useState(provider.serviceModel);
  const [catalogue, setCatalogue] = useState<ModelPickerOption[]>([]);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [catalogNote, setCatalogNote] = useState<string>();
  const catalogRevision = useRef(0);
  const catalogRefreshPending = useRef(false);
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [noteFailed, setNoteFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // What this key may be used for (only the OpenAI API key has the choice).
  // A key being added is not offered to chat by default when another provider
  // already answers, so a key meant for audio never becomes a paid fallback
  // unnoticed; the owner switches it on here, in plain sight.
  const hasUses = provider.transcriptionAllowed !== undefined;
  const [useChat, setUseChat] = useState(provider.configured ? provider.enabled : configured.length === 0);
  const [useTranscription, setUseTranscription] = useState(provider.transcriptionAllowed === true);
  const [useCalls, setUseCalls] = useState(provider.voiceCallsAllowed === true);

  // Adding puts the new one last unless asked otherwise; editing starts where
  // it already is. Positions are counted over configured providers only --
  // "priority 3" has to mean the third thing that answers, not the third row
  // of a list that includes six providers you never set up.
  const positions = configured.length + (adding && !provider.configured ? 1 : 0);
  const current = configured.findIndex((entry) => entry.id === provider.id);
  const [priority, setPriority] = useState(current === -1 ? positions : current + 1);

  const isCustom = provider.custom === true;
  const isOAuth = provider.authType === 'oauth';

  // The provider's own catalogue: OpenRouter answers with hundreds, a
  // subscription with the handful its plan includes, a custom endpoint often
  // with nothing at all. Reloaded when the key changes, because for most
  // providers there is no catalogue to fetch until one is stored.
  useEffect(() => {
    let live = true;
    const revision = ++catalogRevision.current;
    void chatsService
      .models(provider.id)
      .then((response) => {
        if (!live || revision !== catalogRevision.current) return;
        setCatalogue(
          response.models.map((entry) => ({ value: entry.id, label: entry.name ?? entry.id })),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
      catalogRevision.current += 1;
    };
  }, [provider.id, provider.configured]);

  async function refreshModels(): Promise<void> {
    if (catalogRefreshPending.current || !provider.configured) return;
    catalogRefreshPending.current = true;
    setRefreshingModels(true);
    setCatalogNote(undefined);
    const revision = ++catalogRevision.current;
    try {
      const response = await providersService.refreshModels(provider.id);
      if (revision !== catalogRevision.current) return;
      setCatalogue(response.models.map((entry) => ({ value: entry.id, label: entry.name ?? entry.id })));
      setCatalogNote(t('provider.models.refreshed'));
    } catch {
      if (revision === catalogRevision.current) setCatalogNote(t('provider.models.failed'));
    } finally {
      catalogRefreshPending.current = false;
      setRefreshingModels(false);
    }
  }

  async function test(): Promise<void> {
    setTesting(true);
    setNoteFailed(false);
    setNote(undefined);
    try {
      const result = await providersService.test(
        provider.id,
        apiKey.trim().length > 0 ? apiKey.trim() : undefined,
      );
      // The round trip is the useful half of the answer: "it works" and "it
      // works, in four seconds" are different findings, and the second one is
      // what tells you a provider is alive but not worth being first.
      if (!result.ok) {
        setNoteFailed(true);
        setNote(result.message ?? t('provider.test.failed'));
      } else if (result.latencyMs === undefined) {
        setNote(t('provider.test.ok'));
      } else {
        setNote(t('provider.test.okLatency', { ms: Math.round(result.latencyMs) }));
      }
    } catch {
      setNoteFailed(true);
      setNote(t('provider.test.failed'));
    } finally {
      setTesting(false);
    }
  }

  /**
   * One Save is one server request for the configuration. The allowed uses of
   * an OpenAI key follow as their own requests, only when they changed.
   */
  async function save(): Promise<void> {
    if (saving || missingRequiredConfiguration) return;
    setSaving(true);
    setNoteFailed(false);
    setNote(undefined);
    try {
      const normalizedServiceModel = serviceModel.trim() === model.trim() ? '' : serviceModel.trim();
      if (provider.id === CUSTOM_DRAFT_ID) {
        const created = await providersService.createConfiguredCustom({
          name: name.trim(),
          baseURL: normalizeBaseUrl(baseURL),
          defaultModel: model.trim(),
          serviceModel: normalizedServiceModel,
          priority,
          apiKey: apiKey.trim(),
        });
        onChanged({ providers: created.providers });
      } else {
        const latest = await providersService.saveConfiguration(provider.id, {
          defaultModel: model.trim(),
          serviceModel: normalizedServiceModel,
          priority,
          ...(apiKey.trim().length === 0 ? {} : { apiKey: apiKey.trim() }),
          ...(isCustom ? { name: name.trim(), baseURL: normalizeBaseUrl(baseURL) } : {}),
        });
        onChanged(latest);
        if (hasUses) {
          let now = latest.providers.find((entry) => entry.id === provider.id);
          const uses = {
            ...(now !== undefined && now.transcriptionAllowed !== useTranscription ? { transcription: useTranscription } : {}),
            ...(now !== undefined && (now.voiceCallsAllowed ?? false) !== useCalls ? { voiceCalls: useCalls } : {}),
          };
          if (Object.keys(uses).length > 0) {
            const next = await providersService.setUses(provider.id, uses);
            onChanged(next);
            now = next.providers.find((entry) => entry.id === provider.id);
          }
          if (now !== undefined && now.enabled !== useChat) {
            onChanged(await providersService.setEnabled(provider.id, useChat));
          }
        }
      }
      healthMonitor.refreshAfterProviderChange();
      (onSaved ?? onDone)();
    } catch {
      setNoteFailed(true);
      setNote(t('provider.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const missingRequiredConfiguration =
    isOAuth ? !provider.configured : adding &&
    (apiKey.trim().length === 0 ||
      (isCustom && (name.trim().length === 0 || normalizeBaseUrl(baseURL).length === 0)));

  const testAction = <Button
    type="button" variant="ghost" size="md" data-testid="provider-test"
    disabled={testing || (!provider.configured && apiKey.trim().length === 0)}
    onClick={() => void test()}
  >{testing ? t('provider.test.running') : t('provider.test.run')}</Button>;

  const connectionSection = (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t('provider.connection')}>

        {isCustom ? (
          <>
            <TextField
              id="provider-name"
              data-testid="provider-name"
              label={t('provider.custom.name')}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <TextField
              id="provider-base-url"
              data-testid="provider-base-url"
              label={t('provider.customBaseURL')}
              hint={t('provider.customBaseURLHint')}
              value={baseURL}
              placeholder="https://…/v1"
              onChange={(event) => setBaseURL(event.target.value)}
            />
          </>
        ) : null}

        {isOAuth ? (
          // The subscription sign-in runs on the server and is its own little
          // machine; the wizard hosts it rather than reimplementing it.
          <OAuthSection provider={provider} onChanged={onChanged} actions={testAction} showIntro={!provider.configured} />
        ) : (
          <>
            <TextField
              id="provider-key"
              data-testid="provider-key"
              type="password"
              autoComplete="off"
              label={provider.configured ? t('provider.key.replace') : t('provider.key')}
              hint={provider.configured ? t('provider.key.storedHint') : undefined}
              value={apiKey}
              placeholder={provider.configured ? '••••••••' : ''}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </>
        )}

        {/* Every provider can be tested, subscriptions included: the server
            checks those with pi's own auth check rather than a paid probe, so
            there is no reason to hide the one button that answers "is this
            actually going to work?" (Vinicius, 03/08). */}
        {!isOAuth ? <div className="flex flex-wrap items-center gap-3">{testAction}</div> : null}
          {note === undefined ? null : (
            <StatusNote failed={noteFailed} testId="provider-note">{note}</StatusNote>
          )}
        </section>
  );

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-5">
        <StepHeader title={provider.id === 'github-copilot' ? 'GitHub Copilot' : provider.id === 'openai-codex' ? 'OpenAI — ChatGPT' : provider.name} onBack={onDone} />
        {isOAuth && provider.configured ? <p className="text-sm text-[var(--muted)]">{t('provider.oauth.connected')}</p> : null}

        <Select
          id="provider-priority"
          data-testid="provider-priority"
          label={t('provider.priority')}
          className="w-full sm:max-w-xs"
          value={String(priority)}
          disabled={positions <= 1}
          onChange={(event) => setPriority(Number(event.target.value))}
        >
          {Array.from({ length: Math.max(positions, 1) }, (_, index) => (
            <option key={index + 1} value={index + 1}>
              {index + 1} — {t(index === 0 ? 'provider.card.firstChoice' : 'provider.card.fallback')}
            </option>
          ))}
        </Select>

        {!isOAuth ? connectionSection : null}

        <section className="flex min-w-0 flex-col gap-3" aria-label={t('provider.modelsHeading')}>


        {/* A dropdown of what this provider actually offers, which is the
            only way to choose among OpenRouter's hundreds. A custom endpoint
            usually publishes no catalogue at all, so there it stays a field
            you type into -- an empty picker would be a dead end. */}
        {catalogue.length > 0 ? (
          // Form labels appear once above their picker. The relative wrapper
          // anchors the popup to the control rather than the hint below it.
          <div className="flex min-w-0 flex-col gap-1.5">
            <FieldLabel htmlFor="provider-model">
              {t('provider.chatModel')}
            </FieldLabel>
            {/* `relative` wraps the control ALONE: with the hint inside it,
                the list opened a line below the field and read as detached. */}
            <div className="relative">
            <ModelPicker
              id="provider-model"
              label={t('provider.chatModel')}
              value={model}
              options={catalogue}
              placeholder={t('chat.searchModels')}
              noResults={t('chat.noModelsFound')}
              onChange={setModel}
              layout="field"
            />
            </div>
          </div>
        ) : (
          <TextField
            id="provider-model"
            data-testid="provider-model"
            label={t('provider.chatModel')}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        )}

        {/* The Service Model, beside the credential (docs/specs/Spec-Pop-General.md §15, corrected
            07/08). It used to be one global setting, which could not be right:
            a model id only means something inside one provider's catalogue, so
            a single stored id was wrong for every provider but one. Shown
            resolved -- equal to the chat model until the user picks something
            else -- and picking the chat model again is what clears it. */}
        {catalogue.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1.5">
            <FieldLabel htmlFor="provider-service-model">
              {t('provider.serviceModel')}
            </FieldLabel>
            <div className="relative">
              <ModelPicker
                id="provider-service-model"
                label={t('provider.serviceModel')}
                value={serviceModel}
                options={catalogue}
                placeholder={t('chat.searchModels')}
                noResults={t('chat.noModelsFound')}
                onChange={setServiceModel}
                layout="field"
              />
            </div>
            <span className="text-xs text-[var(--muted)]">
              {serviceModel.trim() === model.trim()
                ? t('provider.serviceModelSame')
                : t('provider.serviceModelHint')}
            </span>
          </div>
        ) : (
          <TextField
            id="provider-service-model"
            data-testid="provider-service-model"
            label={t('provider.serviceModel')}
            hint={t('provider.serviceModelHint')}
            value={serviceModel}
            onChange={(event) => setServiceModel(event.target.value)}
          />
        )}

        {isOAuth ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="provider-refresh-models"
              disabled={!provider.configured || refreshingModels}
              onClick={() => void refreshModels()}
            >
              {refreshingModels ? t('provider.models.refreshing') : t('provider.models.refresh')}
            </Button>
            {catalogNote ? <span role="status" className="text-sm text-[var(--muted)]">{catalogNote}</span> : null}
          </div>
        ) : null}
        </section>

        {hasUses ? (
          <fieldset className="flex min-w-0 flex-col gap-3" data-testid="provider-uses">
            <legend className="mb-2 text-sm font-medium">{t('provider.uses')}</legend>
            <SwitchField
              id="provider-use-llm"
              testId="provider-use-llm"
              label={t('provider.uses.llm')}
              hint={t('provider.uses.llmHint')}
              checked={useChat}
              onChange={setUseChat}
            />
            <SwitchField
              id="provider-use-transcription"
              testId="provider-use-transcription"
              label={t('provider.uses.transcription')}
              hint={t('provider.uses.transcriptionHint')}
              checked={useTranscription}
              onChange={setUseTranscription}
            />
            <SwitchField
              id="provider-use-calls"
              testId="provider-use-calls"
              label={t('provider.uses.calls')}
              hint={t('provider.uses.callsHint')}
              checked={useCalls}
              onChange={setUseCalls}
            />
          </fieldset>
        ) : null}

        <div className="flex gap-2">
          <Button type="button" data-testid="provider-save" disabled={saving || missingRequiredConfiguration} onClick={() => void save()}>
            {t('common.save')}
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            {t('common.cancel')}
          </Button>
        </div>
        {isOAuth ? <details open={!provider.configured} className="border-t border-[var(--border)] pt-4">
          <summary className="cursor-pointer text-sm font-medium">{t('provider.connectionOptions')}</summary>
          <div className="mt-3">{connectionSection}</div>
        </details> : null}
      </Card>
    </div>
  );
}

/** How fresh the catalog is, said plainly (aw's source label). */
const CATALOG_SOURCE_KEYS: Record<ModelCatalogSource, Parameters<typeof t>[0]> = {
  live: 'provider.source.live',
  cache: 'provider.source.cache',
  engine: 'provider.source.engine',
  static: 'provider.source.static',
};

/** Catalog provenance belongs with the model provider list. */
function CatalogSourceCard() {
  const [models, setModels] = useState<ModelDTO[]>([]);
  const [source, setSource] = useState<ModelCatalogSource | undefined>(undefined);

  useEffect(() => {
    void chatsService
      .models()
      .then((catalog) => {
        setModels(catalog.models);
        setSource(catalog.source);
      })
      .catch(() => setModels([]));
  }, []);

  if (source === undefined) return null;

  return (
    <Card className="flex flex-col gap-4">
      <p data-testid="catalog-source" className="text-xs text-[var(--muted)]">
        {t('provider.modelsInfo', {
          count: models.length,
          source: t(CATALOG_SOURCE_KEYS[source]),
        })}
      </p>
    </Card>
  );
}
