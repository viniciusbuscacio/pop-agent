import { useState, type CSSProperties } from 'react';
import { t } from '../i18n';
import { useFontStore, type FontSizeChoice } from '../store/font';
import { PALETTES, useThemeStore, type ThemeChoice } from '../store/theme';
import { COLORS, colorKeys, contrastIssue, importPalette, isColor, MAX_JSON, MODES, resolvedColors, type CustomId, type Mode, type Palette } from '../store/custom-palettes';
import { paletteProperties } from '../store/theme-device';
import { Button, Card, Pressable, Select, StatusNote, TextArea, TextField } from '../ui/controls';
import { SettingsSubscreenHeader, useSettingsDetail } from './settings-breadcrumbs';

type Panel = { kind: 'edit'; draft: Palette; id?: CustomId } | { kind: 'import' | 'export'; text: string } | { kind: 'delete'; id: CustomId; name: string };
const panelTitles = { edit: 'Edit theme', import: 'Import theme', export: 'Export theme', delete: 'Delete theme' } as const;

export function AppearanceSection() {
  const choice = useThemeStore((state) => state.choice);
  const setChoice = useThemeStore((state) => state.setChoice);
  const palette = useThemeStore((state) => state.palette);
  const setPalette = useThemeStore((state) => state.setPalette);
  const mode = useThemeStore((state) => state.mode);

  const saved = useThemeStore((state) => state.saved);
  const entries = [...PALETTES.map((entry) => ({ ...entry, custom: undefined })), ...saved.map(({ id, palette: custom }) => ({ id, name: custom.name, custom }))];
  const selected = saved.find(({ id }) => id === palette);
  const builtIn = PALETTES.find(({ id }) => id === palette) ?? PALETTES[0];
  const active = selected?.palette ?? { name: builtIn.name, base: builtIn.id, light: {}, dark: {} };
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState('');
  const close = () => { setPanel(undefined); setError(''); };
  useSettingsDetail(panel ? panelTitles[panel.kind] : undefined, close);
  if (panel?.kind === 'edit') return <PaletteEditor initial={panel.draft} id={panel.id} mode={mode} close={close} />;
  if (panel) return (
    <Card className="flex flex-col gap-4">
      <SettingsSubscreenHeader title={panelTitles[panel.kind]} onBack={close} />
      {panel.kind === 'delete' ? <p>Delete “{panel.name}” from this device? Its active theme will return to Pop.</p> : <>
        <p>{panel.kind === 'import' ? 'Paste palette JSON from an export or ask your agent to suggest colors from a screenshot. Import opens a preview.' : 'Copy this JSON to share the theme or import it on another device.'}</p>
        <TextArea id="palette-json" label="Palette JSON" value={panel.text} rows={9} readOnly={panel.kind === 'export'}
          maxLength={MAX_JSON + 1} onChange={(e) => { setPanel({ ...panel, text: e.target.value }); setError(''); }} />
      </>}
      {error && <StatusNote failed>{error}</StatusNote>}
      <div className="flex flex-wrap gap-2">
        {panel.kind === 'import' && <Button onClick={() => {
          try { setPanel({ kind: 'edit', draft: importPalette(panel.text) }); setError(''); }
          catch (err) { setError(err instanceof Error ? err.message : 'Import failed.'); }
        }}>Preview import</Button>}
        {panel.kind === 'delete' && <Button variant="danger" onClick={() => {
          try { useThemeStore.getState().remove(panel.id); close(); } catch { setError('Could not update device storage.'); }
        }}>Confirm delete</Button>}
        <Button variant="ghost" onClick={close}>{panel.kind === 'export' ? 'Done' : 'Cancel'}</Button>
      </div>
    </Card>
  );

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 text-sm text-[var(--key-fg-dim)]">{t('settings.appearance.palette')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="settings-palettes">
            {entries.map((entry) => (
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
                  data-palette={entry.custom?.base ?? entry.id}
                  style={entry.custom ? paletteProperties(entry.custom, mode) as CSSProperties : undefined}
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
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setPanel({ kind: 'edit', draft: { ...active, name: `${active.name.slice(0, 59)} copy` } })}>Duplicate & edit</Button>
          {selected && <Button onClick={() => setPanel({ kind: 'edit', draft: active, id: selected.id })}>Edit theme</Button>}
          <Button onClick={() => setPanel({ kind: 'import', text: '' })}>Import JSON</Button>
          <Button onClick={() => setPanel({ kind: 'export', text: JSON.stringify(active, null, 2) })}>Export JSON</Button>
          {selected && <Button variant="danger" onClick={() => setPanel({ kind: 'delete', id: selected.id, name: active.name })}>Delete theme</Button>}
        </div>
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

function PaletteEditor({ initial, id, mode, close }: { initial: Palette; id: CustomId | undefined; mode: Mode; close: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [side, setSide] = useState(mode);
  const [error, setError] = useState('');
  const colors = resolvedColors(draft, side);
  const issue = contrastIssue(draft);
  return <Card className="flex flex-col gap-4">
    <SettingsSubscreenHeader title="Edit theme" onBack={close} />
    <TextField id="palette-name" label="Theme name" maxLength={64} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
    <Select id="palette-preview-mode" label="Edit and preview mode" value={side} onChange={(e) => setSide(e.target.value as Mode)}>
      {MODES.map((m) => <option key={m} value={m}>{m === 'light' ? 'Light' : 'Dark'}</option>)}
    </Select>
    <section aria-label="Theme preview" data-palette={draft.base} data-theme={side} style={paletteProperties(draft, side) as CSSProperties}
      className="flex flex-col gap-2 rounded-[var(--radius-panel)] bg-[var(--bg)] p-4 text-[var(--screen-fg)]">
      <h3>{draft.name || 'Untitled theme'} · {side} preview</h3>
      <p className="self-end rounded-[var(--radius-control)] bg-[var(--bubble-bg)] p-2 text-[var(--bubble-fg)]">Your message</p>
      <p className={`rounded-[var(--radius-control)] p-2 ${draft.base === 'charcoal-indigo' ? 'bg-[var(--panel-bg)]' : ''}`}>An assistant reply with <span className="text-[var(--accent)]">accent text</span>.</p>
      <p className="rounded-[var(--radius-control)] bg-[var(--input-bg)] p-2 text-[var(--muted)]">Write a message…</p>
    </section>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {colorKeys.map((key) => <TextField key={key} id={`palette-${key}`} label={COLORS[key]} type="color" value={colors[key]}
        onChange={(e) => { const hex = e.target.value; if (isColor(hex)) setDraft({ ...draft, [side]: { ...draft[side], [key]: hex } }); }} />)}
    </div>
    <StatusNote failed={Boolean(issue)}>{issue ?? 'Contrast passes in light and dark modes.'}</StatusNote>
    {error && <StatusNote failed>{error}</StatusNote>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={Boolean(issue) || !draft.name.trim()} onClick={() => {
        try { useThemeStore.getState().save(draft, id); close(); }
        catch (err) { setError(err instanceof Error ? err.message : 'Could not save on this device.'); }
      }}>Save and apply</Button>
      <Button variant="ghost" onClick={close}>Cancel</Button>
    </div>
  </Card>;
}
