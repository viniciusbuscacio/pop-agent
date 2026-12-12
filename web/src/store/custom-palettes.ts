import styles from '../styles/tokens.css?raw';

export const PALETTES = [
  { id: 'pop', name: 'Pop' }, { id: 'graphite', name: 'Graphite' },
  { id: 'clay', name: 'Clay' }, { id: 'midnight', name: 'Midnight' },
  { id: 'forest', name: 'Forest' }, { id: 'charcoal-indigo', name: 'Carvão & Índigo' },
] as const;
export type Builtin = (typeof PALETTES)[number]['id'];
export type Mode = 'light' | 'dark';
export const MODES = ['light', 'dark'] as const;

// Only these fixed semantic properties can receive user data. Document, shape,
// shadows and translucent overlays are deliberately owned by the built-in base.
export const COLORS = {
  bg: 'Canvas', 'panel-bg': 'Panel', 'panel-hover': 'Selected surface', 'input-bg': 'Input',
  'screen-fg': 'Primary text', 'key-fg-dim': 'Secondary text', muted: 'Muted text',
  'titlebar-fg': 'Title text', accent: 'Accent', 'accent-hover': 'Hovered accent', 'accent-fg': 'Text on accent',
  'bubble-bg': 'Owner bubble', 'bubble-fg': 'Owner bubble text', border: 'Border',
  'notice-bg': 'Notice', 'notice-border': 'Notice border', danger: 'Danger', success: 'Success',
  'switch-thumb-on': 'Switch thumb',
} as const;
export type Color = keyof typeof COLORS;
export const colorKeys = Object.keys(COLORS) as Color[];
export type ColorMap = Partial<Record<Color, string>>;
export type Palette = { name: string; base: Builtin; light: ColorMap; dark: ColorMap };
export type CustomId = `custom-${string}`;
export type SavedPalette = { id: CustomId; palette: Palette };
export const MAX_PALETTES = 48;
export const MAX_JSON = 4096;
export const isBuiltin = (value: unknown): value is Builtin => PALETTES.some(({ id }) => id === value);
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isColor = (value: unknown): value is string => typeof value === 'string' && value.length === 7 && /^#[\da-f]{6}$/i.test(value);

export function validatePalette(value: unknown): Palette {
  if (!isObject(value) || Object.keys(value).some((k) => !['name', 'base', ...MODES].includes(k))) throw Error('Use only name, base, light and dark.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 64 || /\p{Cc}/u.test(value.name)) throw Error('Use a name of 1–64 characters.');
  if (!isBuiltin(value.base)) throw Error('Choose a known built-in base theme.');
  const result: Palette = { name: value.name.trim(), base: value.base, light: {}, dark: {} };
  for (const mode of MODES) {
    const map = value[mode];
    if (!isObject(map)) throw Error(`Provide a ${mode} color map (it can be empty).`);
    for (const [key, hex] of Object.entries(map)) {
      if (!Object.hasOwn(COLORS, key) || !isColor(hex)) throw Error(`Invalid ${mode} color: use listed keys and #RRGGBB values only.`);
      result[mode][key as Color] = hex.toLowerCase();
    }
  }
  return result;
}

export function importPalette(text: string): Palette {
  if (text.length > MAX_JSON) throw Error('Palette JSON is too large.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw Error('Invalid JSON. Paste a palette object.'); }
  return validatePalette(value);
}

// Resolve against the shipped token maps, not the currently themed document:
// edits and imports must be checked in both modes, including before first paint.
function hexTokens(selector: string): Record<string, string> {
  const block = styles.split(`${selector} {`)[1]?.split('}')[0] ?? '';
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)].map(([, k, v]) => [k, v]));
}
const bases = new Map(PALETTES.flatMap(({ id }) => MODES.map((mode) =>
  [`${id}-${mode}`, hexTokens(`[data-palette='${id}'][data-theme='${mode}']`)] as const)));
const indigoBubble = hexTokens("[data-palette='charcoal-indigo'] .user-bubble");
export function resolvedColors(palette: Palette, mode: Mode): Record<Color, string> {
  const map = { ...bases.get(`${palette.base}-${mode}`), ...palette[mode] };
  const bubble = palette.base === 'charcoal-indigo' ? indigoBubble : map;
  return { ...map, 'bubble-bg': map['bubble-bg'] ?? bubble.accent, 'bubble-fg': map['bubble-fg'] ?? bubble['accent-fg'] } as Record<Color, string>;
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return .2126 * channel(1) + .7152 * channel(3) + .0722 * channel(5);
}

/** First failing pair, with enough detail to repair it in the editor. */
export function contrastIssue(palette: Palette): string | undefined {
  for (const mode of MODES) {
    const colors = resolvedColors(palette, mode);
    const check = (fg: Color, surfaces: Color[], floor: number) => {
      for (const bg of surfaces) {
        const a = luminance(colors[fg]), b = luminance(colors[bg]);
        const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (!(ratio >= floor)) return `${mode}: ${COLORS[fg]} on ${COLORS[bg]} is ${ratio.toFixed(2)}:1; needs ${floor}:1.`;
      }
    };
    const surfaces: Color[] = ['bg', 'panel-bg', 'input-bg', 'panel-hover', 'notice-bg'];
    const issue = check('screen-fg', surfaces, 7) ?? check('key-fg-dim', surfaces, 7)
      ?? check('muted', ['bg', 'panel-bg', 'input-bg'], 4.5) ?? check('accent-fg', ['accent', 'accent-hover'], 4.5)
      ?? check('accent', ['bg', 'panel-bg'], 4.5) ?? check('danger', ['bg', 'panel-bg'], 4.5)
      ?? check('success', ['bg', 'panel-bg'], 3) ?? check('switch-thumb-on', ['accent'], 2)
      ?? check('bubble-fg', ['bubble-bg'], 4.5) ?? check('titlebar-fg', ['bg'], 4.5);
    if (issue) return issue;
  }
}

export function readLibrary(text: string | null): SavedPalette[] {
  if (!text || text.length > MAX_JSON * MAX_PALETTES) return [];
  const values: unknown = JSON.parse(text);
  if (!Array.isArray(values) || values.length > MAX_PALETTES) return [];
  const result: SavedPalette[] = [];
  for (const value of values) {
    if (!isObject(value) || typeof value.id !== 'string' || !/^custom-[\da-f]{32}$/.test(value.id) || result.some(({ id }) => id === value.id)) continue;
    try {
      const palette = validatePalette(value.palette);
      if (!contrastIssue(palette)) result.push({ id: value.id as CustomId, palette });
    } catch { /* One obsolete entry must not discard the other themes. */ }
  }
  return result;
}
