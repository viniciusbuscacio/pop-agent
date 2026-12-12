const KEY = 'pop-agent.local-machine-selection-v2';
const LEGACY_KEY = 'pop-agent.local-connection';

const selectionChanged = new EventTarget();

export function subscribeLocalSelection(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  selectionChanged.addEventListener('change', listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    selectionChanged.removeEventListener('change', listener);
  };
}

export function selectedLocalConnection(): string | undefined {
  try {
    // Older builds could automatically persist a machine merely because it was
    // the only one online. That made every ordinary send depend on PLA without
    // an explicit user choice. Drop the old key once; v2 stores only selections
    // made through the visible computer access control.
    localStorage.removeItem(LEGACY_KEY);
    return localStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function selectLocalConnection(id: string | undefined): void {
  try {
    localStorage.removeItem(LEGACY_KEY);
    if (id === undefined || id === '') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, id);
    selectionChanged.dispatchEvent(new Event('change'));
  } catch {
    // Storage denied: the user can still send with server tools only.
  }
}

/** Clears a rejected persisted selector without overwriting a newer user choice. */
export function clearLocalConnection(id: string): void {
  try {
    if (localStorage.getItem(KEY) === id) selectLocalConnection(undefined);
  } catch {
    // Storage denied already behaves as server-only.
  }
}
