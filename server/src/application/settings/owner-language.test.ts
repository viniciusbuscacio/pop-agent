import { describe, expect, it } from 'vitest';
import type { ChatSummary, Message } from '../../domain/chat/chat.js';
import { OwnerLanguage } from './owner-language.js';

const PT = 'você pode ver por que isso não está funcionando? quero que rode de novo agora, mas tbm com mais calma';
const EN = 'what is the best way to do this, and how can you help with that? it was not what I would have';

function setup(byChat: Record<string, { role: string; content: string }[]>, chosen = '') {
  let now = 1_000_000; let reads = 0; let choice = chosen; let fail = false;
  const language = new OwnerLanguage({
    chats: {
      list: () => { if (fail) throw new Error('db'); return Object.keys(byChat).map((id, index) => ({ id, updatedAt: `2026-11-${String(10 + index)}` }) as ChatSummary); },
      getMessages: (id) => { reads += 1; return (byChat[id] ?? []) as Message[]; },
    },
    chosen: () => choice,
    clock: { now: () => now },
  });
  return { language, reads: () => reads, advance: (ms: number) => { now += ms; }, choose: (value: string) => { choice = value; }, break: () => { fail = true; } };
}
const user = (content: string, times = 4) => Array.from({ length: times }, () => ({ role: 'user', content }));

describe('OwnerLanguage', () => {
  it('infers the language from the owner\'s side of recent conversations only', () => {
    const s = setup({ a: [...user(PT), ...Array.from({ length: 30 }, () => ({ role: 'assistant', content: EN }))] });
    expect(s.language.detected()).toBe('pt');
    expect(s.language.current()).toBe('pt');
  });

  it('falls back to English when the conversations do not say', () => {
    const s = setup({ a: [{ role: 'user', content: 'ok' }] });
    expect(s.language.detected()).toBeUndefined();
    expect(s.language.current()).toBe('en');
  });

  it('lets the Settings choice win, and follows it when it changes', () => {
    const s = setup({ a: user(PT) }, 'es');
    expect(s.language.current()).toBe('es');
    expect(s.language.detected()).toBe('pt');
    s.choose('');
    expect(s.language.current()).toBe('pt');
  });

  it('reads the conversations once per refresh window', () => {
    const s = setup({ a: user(PT), b: user(PT) });
    s.language.detected(); s.language.current(); s.language.detected();
    expect(s.reads()).toBe(2);
    s.advance(6 * 60 * 60_000 + 1);
    s.language.detected();
    expect(s.reads()).toBe(4);
  });

  it('keeps the last answer when the store cannot be read', () => {
    const s = setup({ a: user(PT) });
    expect(s.language.detected()).toBe('pt');
    s.break(); s.advance(7 * 60 * 60_000);
    expect(s.language.detected()).toBe('pt');
  });
});
