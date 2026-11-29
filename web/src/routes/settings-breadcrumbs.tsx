import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { BackButton } from '../ui/controls';
import { t } from '../i18n';

export type SettingsDetail = { label: string; back: () => void };
export const SettingsDetailContext = createContext<((detail: SettingsDetail | undefined) => void) | undefined>(undefined);

/** Optional outside Settings, so the provider wizard also works during setup. */
export function useSettingsDetail(label: string | undefined, back: () => void): void {
  const publish = useContext(SettingsDetailContext);
  const backRef = useRef(back);
  useEffect(() => { backRef.current = back; });
  useEffect(() => {
    publish?.(label === undefined ? undefined : { label, back: () => backRef.current() });
    return () => publish?.(undefined);
  }, [label, publish]);
}

/**
 * The sub-screen a Settings section is showing, as one short string.
 * Settings keeps it in the URL (`&view=`), so reload and the browser's Back
 * keep the place; undefined is the section's own list.
 */
export type SettingsView = { value: string | undefined; set: (next: string | undefined) => void };
export const SettingsViewContext = createContext<SettingsView | undefined>(undefined);

/** Local state outside Settings (first-run setup), the URL inside it. */
export function useSettingsView(): [string | undefined, (next: string | undefined) => void] {
  const shared = useContext(SettingsViewContext);
  const [local, setLocal] = useState<string>();
  return shared === undefined ? [local, setLocal] : [shared.value, shared.set];
}

/** The one heading every Settings sub-screen opens with: Back, then its title. */
export function SettingsSubscreenHeader({ title, onBack, testId = 'settings-subscreen-back' }: { title: string; onBack: () => void; testId?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <BackButton data-testid={testId} aria-label={t('common.back')} onClick={onBack} />
      <h2 className="min-w-0 break-words text-base font-semibold">{title}</h2>
    </div>
  );
}
