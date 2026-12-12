/**
 * What a device looks like right now (docs/specs/Spec-Pop-Style-Guide.md,
 * "Design-system authority"). Appearance is chosen and stored on each device;
 * the device reports it with its requests so the agent can answer "which theme
 * am I using?" and change it there when asked. The server never stores it.
 */

export const APPEARANCE_HEADER = 'x-pop-agent-appearance';

/** The themes, default first. The web theme store offers exactly these. */
export const APPEARANCE_THEMES = ['pop', 'graphite', 'clay', 'midnight', 'forest', 'charcoal-indigo'] as const;
export type AppearanceTheme = (typeof APPEARANCE_THEMES)[number];

export const APPEARANCE_MODES = ['system', 'light', 'dark'] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export interface ClientAppearance {
  /** Local palettes report only a generic identity, never their name or colors. */
  theme: AppearanceTheme | 'custom';
  /** What is on screen. */
  mode: 'light' | 'dark';
  /** What the owner chose; `system` resolves to `mode`. */
  choice: AppearanceMode;
  /** Names this one tab, so a change reaches it and no other device. */
  target: string;
}

/**
 * The agent asked one tab, named by `target`, to change how it looks. Every
 * other tab ignores it. It is deliberately not part of `StreamEvent`: that
 * union is compiled into the terminal client, which has no appearance and
 * never receives this event.
 */
export interface AppearanceChangeEvent {
  kind: 'appearance-change';
  target: string;
  theme?: string;
  mode?: AppearanceMode;
}

/**
 * The event-stream version at which a client understands
 * `appearance-change`. Only clients that report an appearance announce it.
 */
export const APPEARANCE_EVENT_VERSION = 4;

const TARGET = /^[A-Za-z0-9-]{8,48}$/;

export function formatAppearance(appearance: ClientAppearance): string {
  return [appearance.theme, appearance.mode, appearance.choice, appearance.target].join(';');
}

/** Strict: anything unexpected is no appearance at all, never a guess. */
export function parseAppearance(value: string | undefined): ClientAppearance | undefined {
  if (value === undefined || value.length > 120) return undefined;
  const [theme, mode, choice, target, ...rest] = value.split(';');
  if (rest.length > 0 || target === undefined || !TARGET.test(target)) return undefined;
  if (theme !== 'custom' && !APPEARANCE_THEMES.includes(theme as AppearanceTheme)) return undefined;
  if (mode !== 'light' && mode !== 'dark') return undefined;
  if (!APPEARANCE_MODES.includes(choice as AppearanceMode)) return undefined;
  return { theme: theme as ClientAppearance['theme'], mode, choice: choice as AppearanceMode, target };
}
