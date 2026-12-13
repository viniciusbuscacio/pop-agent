import type { MessageClient } from '../../domain/chat/chat.js';
import { sidebarNote, sidebarRisk, withoutSidebarNote } from './sidebar-note.js';
import { withoutLoopCommandNote } from './loop-command.js';

/** Per-message client-reported origin; never infer it from earlier turns. */

const NAMES: Record<string, string> = {
  desktop: 'Pop Agent Desktop',
  cli: 'the terminal (Pop Agent CLI)',
  web: 'the web app in a browser',
  pwa: 'the installed app',
  api: 'a script calling the API directly',
  task: 'a scheduled task, with nobody watching',
};

const BROWSER_NAMES = {
  edge: 'Microsoft Edge', firefox: 'Firefox', chromium: 'a Chromium-family browser', safari: 'Safari',
} satisfies Record<NonNullable<MessageClient['browserFamily']>, string>;

type ChannelOrigin = Pick<MessageClient, 'kind' | 'platform' | 'browserFamily' | 'appearance' | 'sidebarContext'>;

function describe({ kind, platform, browserFamily, sidebarContext }: ChannelOrigin): string {
  let name = NAMES[kind] ?? kind;
  if (sidebarContext) {
    const names = { edge: 'Microsoft Edge', chrome: 'Google Chrome', chromium: 'a Chromium-family browser', unknown: 'an unidentified browser' };
    name = `the Pop side panel in ${names[sidebarContext.browser]}`;
  } else if ((kind === 'web' || kind === 'pwa') && browserFamily && Object.hasOwn(BROWSER_NAMES, browserFamily)) {
    name = `${kind === 'web' ? 'the web app' : 'the installed app'} in ${BROWSER_NAMES[browserFamily]}`;
  }
  return platform === undefined || platform.length === 0 ? name : `${name} on ${platform}`;
}

/** Keep each turn self-contained, including missing metadata. Never include IPs. */
export function channelNote(
  current: ChannelOrigin | undefined,
  _previousKind?: string,
): string {
  if (current === undefined) {
    return '[Pop Agent: this message arrived through an unidentified client; device and platform are unknown. Do not infer them from earlier messages.]';
  }
  // The theme is per device, so it is stated per message like the device itself.
  const look = current.appearance === undefined
    ? ''
    : ` That device shows the "${current.appearance.theme}" theme in ${current.appearance.mode} mode${current.appearance.choice === 'system' ? ' (following the system setting)' : ''}; set_appearance reads or changes it there.`;
  return `[Pop Agent: this message arrived through ${describe(current)}.${look} Client-reported origin for this message only; do not infer other messages or the local-tool destination from it.]` + sidebarNote(current.sidebarContext?.tabs);
}

function afterChannel(prompt: string): string {
  return withoutMessageTime(prompt).replace(/^\[Pop Agent: this message arrived through [^\r\n]*\.\]\r?\n\r?\n/u, '');
}

export function promptSidebarRisk(prompt: string) { return sidebarRisk(afterChannel(prompt)); }

/** Exclude Pop's transport metadata from per-message skill relevance. */
export function withoutChannelNote(prompt: string): string {
  return withoutLoopCommandNote(withoutSidebarNote(afterChannel(prompt)).replace(/^\[Pop attachment archive: [^\r\n]*\]\n\n/u, ''));
}

/** Validate device-supplied formatting metadata before it reaches a prompt. */
export function validTimeZone(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 80) return undefined;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return undefined; }
}

const MESSAGE_TIME = /^\[Pop message time: (\{[^\r\n]*\})\]\n\n/u;

/** Persist this framing in the run journal/pi transcript, never in message text. */
export function withMessageTime(prompt: string, receivedAt: string, timeZone?: string): string {
  const zone = validTimeZone(timeZone);
  return `[Pop message time: ${JSON.stringify({ receivedAt, ...(zone === undefined ? {} : { timeZone: zone }) })}]\n\n${prompt}`;
}

export function withoutMessageTime(prompt: string): string { return prompt.replace(MESSAGE_TIME, ''); }

/** Recomputed at each actual prompt/steering preparation, not session creation. */
export function currentTimeNote(prompt: string, now: number): string {
  const match = MESSAGE_TIME.exec(prompt);
  let receivedAt: string | undefined;
  let zone: string | undefined;
  if (match?.[1] !== undefined) {
    try {
      const value = JSON.parse(match[1]) as { receivedAt?: string; timeZone?: string };
      if (typeof value.receivedAt === 'string' && Number.isFinite(Date.parse(value.receivedAt))) receivedAt = new Date(value.receivedAt).toISOString();
      if (typeof value.timeZone === 'string') zone = validTimeZone(value.timeZone);
    } catch { /* Old or malformed framing must not prevent a response. */ }
  }
  const date = new Date(now);
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone ?? 'UTC', dateStyle: 'full', timeStyle: 'long', hourCycle: 'h23',
  }).format(date);
  return `[Pop current time: ${date.toISOString()}; local: ${local}; time zone: ${zone ?? 'UTC (device time zone unavailable)'}.${receivedAt === undefined ? '' : ` Original message received at: ${receivedAt}.`} This clock is current for this turn; older timestamped turns are historical. Interpret relative dates using the message time and its stated zone; ask if a delayed message makes the intended date ambiguous.]`;
}
