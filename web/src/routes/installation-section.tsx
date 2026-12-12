import { AppWindow, Globe, Laptop, Monitor, Plus, Smartphone } from 'lucide-react';
import { useSettingsLoad } from '../ui/settings-sync';
import { settingsResources } from '../services/settings-resources';
import { SettingsSubscreenHeader, useSettingsDetail, useSettingsView } from './settings-breadcrumbs';
import { useState, useSyncExternalStore } from 'react';
import type { LocalMachineAccessDTO, LocalMachinesResponse } from '@pop-agent/shared';
import { clientEnvironment } from '../services/api';
import { t } from '../i18n';
import {
  installPwa,
  pwaInstallStatus,
  subscribePwaInstall,
} from '../services/pwa-install';
import { localAccessService } from '../services/local-access';
import { clearLocalConnection, selectedLocalConnection, selectLocalConnection, subscribeLocalSelection } from '../services/local-connection-selection';
import { Button, Card, LinkButton, Select, StatusNote, SwitchField } from '../ui/controls';

const MAC_SETUP_COMMAND = [
  "pop_setup_dir=\"$(mktemp -d \"${TMPDIR:-/tmp}/pop-agent-setup.XXXXXX\")\" &&",
  "ditto \"/Volumes/Pop Agent Setup/Pop Agent Setup.app\" \"$pop_setup_dir/Pop Agent Setup.app\" &&",
  "codesign --verify --deep --strict \"$pop_setup_dir/Pop Agent Setup.app\" &&",
  "xattr -dr com.apple.quarantine \"$pop_setup_dir/Pop Agent Setup.app\" &&",
  "open \"$pop_setup_dir/Pop Agent Setup.app\"",
].join('\n');

/**
 * Device setup instructions are generated from the origin that served this page.
 * This matters for personal installs: copying a product-wide example would point
 * the next device at somebody else's server instead of this one.
 */
export function InstallationSection() {
  const origin = window.location.origin.replace(/\/$/, '');
  const windowsCommand = `powershell -c "irm ${origin}/install.ps1 | iex"`;
  const unixCommands = `curl -fsSL ${origin}/install.sh | sh\n$HOME/.local/bin/pop login ${origin}`;
  const [platform, setPlatform] = useState(currentPlatform);
  const pwaStatus = useSyncExternalStore(subscribePwaInstall, pwaInstallStatus, pwaInstallStatus);
  const [pwaDismissed, setPwaDismissed] = useState(false);
  async function requestPwaInstall(): Promise<void> {
    setPwaDismissed(false);
    const result = await installPwa();
    if (result === 'dismissed') setPwaDismissed(true);
  }


  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold">{t('settings.installation.addressTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('settings.installation.intro')}</p>
        </div>
        <CopyBlock value={origin} testId="installation-server-url" />
      </Card>

      <PlatformChoice platform={platform} onChange={setPlatform} />
      <Card className="flex flex-col items-start gap-3">
        <div>
          <h2 className="text-base font-semibold">{t('settings.installation.webTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('settings.installation.webBody')}</p>
        </div>
        {platform === currentPlatform() && pwaStatus === 'available' ? (
          <Button type="button" size="md" data-testid="pwa-install" onClick={() => void requestPwaInstall()}>
            {t('settings.installation.pwaInstall')}
          </Button>
        ) : null}
        {platform === currentPlatform() && pwaStatus === 'installed' ? (
          <p className="text-sm text-[var(--muted)]" data-testid="pwa-installed">
            {t('settings.installation.pwaInstalled')}
          </p>
        ) : null}
        {platform === currentPlatform() && pwaStatus === 'unavailable' ? (
          <p className="text-sm text-[var(--muted)]" data-testid="pwa-install-manual">
            {t('settings.installation.pwaInstallManual')}
          </p>
        ) : null}
        {platform === currentPlatform() && pwaDismissed ? (
          <p className="text-sm text-[var(--muted)]" data-testid="pwa-install-dismissed">
            {t('settings.installation.pwaInstallDismissed')}
          </p>
        ) : null}
        <p className="text-sm text-[var(--muted)]">{t(WEB_INSTRUCTIONS[platform])}</p>
      </Card>

      {isLocalAccessInstallPlatform(platform) ? (
        <Card className="flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold">{t('settings.installation.desktopTitle')}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">{t('settings.installation.desktopBody')}</p>
          </div>
          <DesktopDownloads origin={origin} platform={platform} />
          {platform === 'macos' ? (
            <>
              <p className="text-sm text-[var(--muted)]">{t('settings.installation.macSetupHint')}</p>
              <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium">{t('settings.installation.macSetupBlockedTitle')}</h3>
                <p className="text-sm text-[var(--muted)]">{t('settings.installation.macSetupBlockedHint')}</p>
                <CopyBlock value={MAC_SETUP_COMMAND} testId="installation-macos-setup-command" />
              </section>
            </>
          ) : <LocalAccessInstallInstructions origin={origin} platform={platform} />}
        </Card>
      ) : null}

      <Card className="flex flex-col gap-4">
        <div>
          <h2 className="text-base font-semibold">{t('settings.installation.cliTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('settings.installation.cliBody')}</p>
        </div>
        {platform === 'windows' ? <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('settings.installation.cliWindows')}</h3>
          <p className="text-xs text-[var(--muted)]">{t('settings.installation.cliWindowsHint')}</p>
          <CopyBlock value={windowsCommand} testId="installation-cli-windows" />
        </section> : platform === 'macos' || platform === 'linux' ? <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('settings.installation.cliUnix')}</h3>
          <p className="text-xs text-[var(--muted)]">{t('settings.installation.cliUnixHint')}</p>
          <CopyBlock value={unixCommands} testId="installation-cli-unix" />
        </section> : <p className="text-sm text-[var(--muted)]">{t('settings.installation.cliDesktopOnly')}</p>}
      </Card>

    </div>
  );
}

/** Daily computer access management is separate from installing the app. */
export function DevicesSection() {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ machineId: string; action: 'permission' | 'remove' }>();
  // The connect guide is a sub-screen kept in the URL, like a provider editor.
  const [view, setView] = useSettingsView();
  const connecting = view === 'connect';
  const setConnecting = (open: boolean): void => setView(open ? 'connect' : undefined);
  useSettingsDetail(connecting ? t('settings.devices.connect') : undefined, () => setConnecting(false));
  const [platform, setPlatform] = useState<InstallPlatform>(() => {
    const current = currentPlatform();
    return current === 'ios' || current === 'android' ? 'windows' : current;
  });
  const origin = window.location.origin.replace(/\/$/, '');
  const [machines, setMachines] = useState<LocalMachineAccessDTO[]>([]);
  const selected = useSyncExternalStore(subscribeLocalSelection, selectedLocalConnection);
  // Only a fresh inventory can invalidate this browser's choice. Offline is not revoked.
  const machineState = useSettingsLoad('devices', () => localAccessService.machines(), (response) => {
    setMachines(response.machines);
    const id = selectedLocalConnection();
    if (settingsResources.state('devices').fresh && id !== undefined &&
        !response.machines.some(machine => machine.machineId === id && machine.enabled)) {
      clearLocalConnection(id);
    }
  }, false);
  const locked = !machineState.fresh || saving;

  function updateMachines(update: (list: LocalMachineAccessDTO[]) => LocalMachineAccessDTO[]): void {
    // Do not turn invalidated presence into fresh data after a permission write.
    const current = settingsResources.state('devices');
    if (current.fresh && current.data) {
      settingsResources.accept('devices', { machines: update((current.data as LocalMachinesResponse).machines) });
    }
  }

  async function setMachineEnabled(machineId: string, enabled: boolean): Promise<void> {
    if (locked) return;
    setSaving(true);
    setFailure(undefined);
    try {
      const result = await localAccessService.setEnabled(machineId, enabled);
      if (result.machineId !== machineId || result.enabled !== enabled) {
        setFailure({ machineId, action: 'permission' });
        return;
      }
      if (enabled) selectLocalConnection(machineId);
      else clearLocalConnection(machineId);
      updateMachines(list => list.map(machine => machine.machineId === machineId ? { ...machine, enabled: result.enabled } : machine));
      if (enabled && selectedLocalConnection() !== machineId) {
        setFailure({ machineId, action: 'permission' });
      }
    } catch {
      setFailure({ machineId, action: 'permission' });
    } finally {
      setSaving(false);
    }
  }

  async function removeMachine(machine: LocalMachineAccessDTO): Promise<void> {
    if (locked || !window.confirm(t('settings.devices.removeConfirm', { name: machineName(machine) }))) return;
    setSaving(true);
    setFailure(undefined);
    try {
      await localAccessService.remove(machine.machineId);
      clearLocalConnection(machine.machineId);
      updateMachines(list => list.filter(entry => entry.machineId !== machine.machineId));
    } catch {
      setFailure({ machineId: machine.machineId, action: 'remove' });
    } finally {
      setSaving(false);
    }
  }

  if (connecting) return (
    <div className="flex min-w-0 flex-col gap-4">
      <SettingsSubscreenHeader title={t('settings.devices.connect')} onBack={() => setConnecting(false)} />
      <p className="break-words text-sm text-[var(--muted)]">{t('settings.devices.setupIntro', { origin })}</p>
      <PlatformChoice platform={platform} onChange={setPlatform} desktopOnly />
      <Card className="flex flex-col gap-3">
        {isLocalAccessInstallPlatform(platform) ? <>
          <p className="text-sm">{t('settings.devices.setupDesktop')}</p>
          <DesktopDownloads origin={origin} platform={platform} />
          <LocalAccessInstallInstructions origin={origin} platform={platform} />
        </> : <>
          <h3 className="text-sm font-medium">{t('settings.devices.setupLinuxTitle')}</h3>
          <p className="text-sm text-[var(--muted)]">{t('settings.devices.setupLinux')}</p>
          <CopyBlock value={`curl -fsSL ${origin}/install.sh | sh &&\n"$HOME/.local/bin/pop" login ${origin} --no-chat &&\n"$HOME/.local/bin/pop" local-access`} testId="devices-linux-setup" />
        </>}
        <p className="text-sm text-[var(--muted)]">{t('settings.devices.setupNext')}</p>
      </Card>
    </div>
  );

  return <div className="flex min-w-0 flex-col gap-4">
    <CurrentClient />
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="text-base font-semibold">{t('settings.devices.computers')}</h2>
        <Button type="button" data-testid="devices-connect" onClick={() => setConnecting(true)}>
          <Plus aria-hidden="true" size={16} />{t('settings.devices.connect')}
        </Button>
      </div>
      <p className="text-sm text-[var(--muted)]">{t('settings.devices.intro')}</p>
      <p role="status" className="text-sm text-[var(--muted)]">{selected === undefined
        ? t('settings.installation.localAccessServerOnly')
        : t('settings.devices.usingComputer', { name: machines.find(machine => machine.machineId === selected)?.hostname || t('settings.devices.unnamed') })}</p>
      {machines.length > 0 ? <ul className="divide-y divide-[var(--border)]">{machines.map(machine => (
        <MachineRow key={machine.machineId} machine={machine} selected={selected === machine.machineId} fresh={machineState.fresh} locked={locked}
          failure={failure?.machineId === machine.machineId ? failure.action : undefined}
          onPermission={(enabled) => void setMachineEnabled(machine.machineId, enabled)} onRemove={() => void removeMachine(machine)} />
      ))}</ul> : machineState.fresh ? <p className="text-sm">{t('settings.installation.localAccessNone')}</p> : null}
    </Card>
  </div>;
}

function MachineRow({ machine, selected, fresh, locked, failure, onPermission, onRemove }: {
  machine: LocalMachineAccessDTO; selected: boolean; fresh: boolean; locked: boolean; failure: 'permission' | 'remove' | undefined;
  onPermission: (enabled: boolean) => void; onRemove: () => void;
}) {
  const name = machineName(machine);
  return <li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
    <div className="flex items-center gap-3">
      <Laptop aria-hidden="true" size={20} className="shrink-0 text-[var(--muted)]" />
      <div className="min-w-0">
        <h3 className="break-words text-base font-semibold">{name}</h3>
        <p className="text-sm text-[var(--muted)]">{!fresh ? t('settings.sync.unconfirmed') : t(machine.connected
          ? 'settings.installation.localAccessOnline' : 'settings.installation.localAccessOffline')}</p>
      </div>
    </div>
    <SwitchField
      id={`local-access-${machine.machineId}`} testId={`local-access-${machine.machineId}`}
      label={t('settings.devices.allow', { name })}
      checked={machine.enabled && selected} disabled={locked}
      onChange={onPermission}
    />
    {failure === 'permission' ? <StatusNote failed>{t('settings.devices.accessFailed')}</StatusNote> : null}
    <details>
      <summary className="cursor-pointer py-1 text-sm font-medium" aria-label={t('settings.devices.detailsFor', { name })}>
        {t('settings.devices.details')}
      </summary>
      <dl className="my-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-[var(--muted)]">{t('settings.devices.system')}</dt><dd>{platformName(machine.platform)}</dd>
        {machine.arch ? <><dt className="text-[var(--muted)]">{t('settings.devices.arch')}</dt><dd className="break-words">{machine.arch}</dd></> : null}
        {machine.clientVersion ? <><dt className="text-[var(--muted)]">{t('settings.devices.version')}</dt><dd className="break-words">{machine.clientVersion}</dd></> : null}
        <dt className="text-[var(--muted)]">{t('settings.devices.machineId')}</dt><dd className="break-all font-mono">{machine.machineId}</dd>
      </dl>
      <Button type="button" variant="danger" disabled={locked}
        onClick={onRemove}>{t('settings.devices.remove')}</Button>
      {failure === 'remove' ? <StatusNote failed>{t('settings.devices.removeFailed')}</StatusNote> : null}
    </details>
  </li>;
}

function CurrentClient() {
  const client = clientEnvironment();
  const mobile = client.platform === 'ios' || client.platform === 'android';
  const Icon = mobile ? Smartphone : client.kind === 'web' ? Globe : client.kind === 'desktop' ? Monitor : AppWindow;
  return <Card className="flex items-start gap-3">
    <Icon size={20} aria-hidden="true" className="shrink-0 text-[var(--muted)]" />
    <div className="min-w-0">
      <h2 className="text-base font-semibold">{t('settings.devices.currentClient')}</h2>
      {client.deviceLabel !== 'This device' && <p className="mt-1 font-medium">{client.deviceLabel}</p>}
      <p className="mt-1 text-sm">{client.appLabel}{client.platform ? ` · ${platformName(client.platform)}` : ''}</p>
      <p className="mt-1 text-sm text-[var(--muted)]">{t('settings.devices.currentHint')}</p>
    </div>
  </Card>;
}

function machineName(machine: LocalMachineAccessDTO): string {
  return machine.hostname.trim() || t('settings.devices.unnamed');
}

type InstallPlatform = 'windows' | 'macos' | 'linux' | 'ios' | 'android';
type LocalAccessInstallPlatform = Extract<InstallPlatform, 'windows' | 'macos'>;

const WEB_INSTRUCTIONS: Record<InstallPlatform, Parameters<typeof t>[0]> = {
  windows: 'settings.installation.webWindows', macos: 'settings.installation.webMac',
  linux: 'settings.installation.webLinux', ios: 'settings.installation.webIphone', android: 'settings.installation.webAndroid',
};
function currentPlatform(): InstallPlatform {
  const platform = clientEnvironment().platform;
  return platform in WEB_INSTRUCTIONS ? platform as InstallPlatform : 'windows';
}

function isLocalAccessInstallPlatform(platform: InstallPlatform): platform is LocalAccessInstallPlatform {
  return platform === 'windows' || platform === 'macos';
}

function localAccessInstallCommand(origin: string, platform: LocalAccessInstallPlatform): string {
  return platform === 'windows'
    ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '${origin}/install-local-access.ps1' | iex"`
    : `tmp="$(mktemp)"\ncurl -fsSL ${origin}/install-local-access.sh -o "$tmp" && bash "$tmp"; rm -f "$tmp"`;
}

function DesktopDownloads({ origin, platform }: { origin: string; platform: LocalAccessInstallPlatform }) {
  return platform === 'windows' ? (
    <LinkButton
      href={`${origin}/local-access-installer?platform=windows&arch=amd64`}
      download variant="accent" size="md" className="self-start"
      data-testid="installation-local-access-windows-download"
    >
      {t('settings.installation.localAccessDownloadWindows')}
    </LinkButton>
  ) : (
    <div className="flex flex-wrap gap-2">
      {(['arm64', 'amd64'] as const).map(arch => (
        <LinkButton
          key={arch} href={`${origin}/local-access-installer?platform=darwin&arch=${arch}`}
          download variant="accent" size="md" data-testid={`installation-macos-${arch}-download`}
        >
          {t(arch === 'arm64' ? 'settings.installation.macAppleDownload' : 'settings.installation.macIntelDownload')}
        </LinkButton>
      ))}
    </div>
  );
}

function LocalAccessInstallInstructions({ origin, platform }: {
  origin: string;
  platform: LocalAccessInstallPlatform;
}) {
  const windows = platform === 'windows';
  return <section className="flex flex-col gap-2">
    <h3 className="text-sm font-medium">{t(windows
      ? 'settings.installation.localAccessWindows'
      : 'settings.installation.localAccessUnix')}</h3>
    <p className="text-xs text-[var(--muted)]">{t(windows
      ? 'settings.installation.localAccessWindowsHint'
      : 'settings.installation.localAccessUnixHint')}</p>
    <CopyBlock
      value={localAccessInstallCommand(origin, platform)}
      testId={windows ? 'installation-local-access-windows' : 'installation-local-access-unix'}
    />
  </section>;
}

function PlatformChoice({ platform, onChange, desktopOnly = false }: {
  platform: InstallPlatform; onChange: (platform: InstallPlatform) => void; desktopOnly?: boolean;
}) {
  return <Select id="installation-platform" label={t('settings.installation.platform')} value={platform}
    onChange={(event) => onChange(event.target.value as InstallPlatform)}>
    <option value="windows">Windows</option><option value="macos">macOS</option><option value="linux">Linux</option>
    {desktopOnly ? null : <><option value="ios">iPhone / iPad</option><option value="android">Android</option></>}
  </Select>;
}

function platformName(platform: string): string {
  if (platform === 'darwin' || platform === 'macos') return 'macOS';
  if (platform === 'win32' || platform === 'windows') return 'Windows';
  if (platform === 'linux') return 'Linux';
  if (platform === 'ios') return 'iOS / iPadOS';
  if (platform === 'android') return 'Android';
  return t('settings.devices.unknownSystem');
}

function CopyBlock({ value, testId }: { value: string; testId: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <pre
        data-testid={testId}
        className="max-w-full overflow-x-auto rounded bg-[var(--input-bg)] p-3 font-mono text-xs"
      >
        {value}
      </pre>
      <Button type="button" size="md" variant="ghost" data-testid={`${testId}-copy`} onClick={() => void copy()}>
        {copied ? t('common.copied') : t('common.copy')}
      </Button>
    </div>
  );
}
