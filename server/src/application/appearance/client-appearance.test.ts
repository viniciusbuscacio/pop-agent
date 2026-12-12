import { beforeEach, describe, expect, it } from 'vitest';
import type { RunEvent } from '../ports/event-sink.js';
import { ClientAppearanceRegistry } from './client-appearance.js';

const CHAT = 'chat-AAAAAAAAAAA';
const PHONE = { theme: 'pop', mode: 'dark', choice: 'system', target: 'tab-phone-0001' } as const;

let events: RunEvent[];
let registry: ClientAppearanceRegistry;

beforeEach(() => {
  events = [];
  registry = new ClientAppearanceRegistry({ sink: { emit: (event) => events.push(event) } });
});

describe('ClientAppearanceRegistry', () => {
  it('remembers the last device that wrote in each conversation', () => {
    registry.note(CHAT, PHONE);
    registry.note('chat-BBBBBBBBBBB', { ...PHONE, theme: 'clay', target: 'tab-desktop-01' });
    expect(registry.current(CHAT)).toEqual(PHONE);
    expect(registry.current('chat-BBBBBBBBBBB')?.theme).toBe('clay');
  });

  it('forgets the device when the next message comes from a client with no appearance', () => {
    registry.note(CHAT, PHONE);
    registry.note(CHAT, undefined);
    expect(registry.current(CHAT)).toBeUndefined();
    expect(registry.change(CHAT, { theme: 'graphite' })).toEqual({ ok: false, reason: 'unknown_device' });
    expect(events).toEqual([]);
  });

  it('asks only that device to change, and only what was asked', () => {
    registry.note(CHAT, PHONE);
    expect(registry.change(CHAT, { theme: 'graphite' })).toEqual({ ok: true, theme: 'graphite', choice: 'system' });
    expect(events).toEqual([{ kind: 'appearance-change', target: 'tab-phone-0001', theme: 'graphite' }]);
    expect(registry.current(CHAT)).toMatchObject({ theme: 'graphite', mode: 'dark', choice: 'system' });

    expect(registry.change(CHAT, { mode: 'light' })).toEqual({ ok: true, theme: 'graphite', choice: 'light' });
    expect(events.at(-1)).toEqual({ kind: 'appearance-change', target: 'tab-phone-0001', mode: 'light' });
    expect(registry.current(CHAT)).toMatchObject({ theme: 'graphite', mode: 'light', choice: 'light' });
  });

  it('targets the reporting tab when selecting Carvão & Índigo', () => {
    registry.note(CHAT, PHONE);
    expect(registry.change(CHAT, { theme: 'charcoal-indigo' })).toEqual({ ok: true, theme: 'charcoal-indigo', choice: 'system' });
    expect(events).toEqual([{ kind: 'appearance-change', target: PHONE.target, theme: 'charcoal-indigo' }]);
  });

  it('retains the custom report on a targeted mode change but never selects a custom ID', () => {
    registry.note(CHAT, { ...PHONE, theme: 'custom' });
    expect(registry.change(CHAT, { theme: 'custom' })).toEqual({ ok: false, reason: 'unknown_theme' });
    expect(registry.change(CHAT, { mode: 'light' })).toEqual({ ok: true, theme: 'custom', choice: 'light' });
    expect(registry.change(CHAT, { theme: 'forest' })).toEqual({ ok: true, theme: 'forest', choice: 'light' });
    expect(events).toEqual([
      { kind: 'appearance-change', target: PHONE.target, mode: 'light' },
      { kind: 'appearance-change', target: PHONE.target, theme: 'forest' },
    ]);
  });

  it('refuses a theme that does not exist', () => {
    registry.note(CHAT, PHONE);
    expect(registry.change(CHAT, { theme: 'neon' })).toEqual({ ok: false, reason: 'unknown_theme' });
    expect(events).toEqual([]);
  });

  it('does not grow without bound', () => {
    for (let index = 0; index < 600; index += 1) registry.note(`chat-${String(index)}`, PHONE);
    expect(registry.current('chat-0')).toBeUndefined();
    expect(registry.current('chat-599')).toEqual(PHONE);
  });
});
