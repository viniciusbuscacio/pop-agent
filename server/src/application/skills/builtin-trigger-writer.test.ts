import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '../../domain/skills/skill.js';
import type { OwnerTriggersDocument } from '../ports/owner-triggers-store.js';
import { BuiltinTriggerWriter } from './builtin-trigger-writer.js';

const skill = (slug: string, extra: Partial<Skill> = {}): Skill => ({ slug, name: slug, description: 'd', whenToUse: 'w', body: 'b', source: 'builtin', ...extra });
const VAULT = [skill('web-research'), skill('code-work'), skill('manual', { pinned: true }), skill('off', { enabled: false }), skill('mine', { source: 'user' }), skill('learned', { source: 'auto' })];

function setup(options: { language?: string; stored?: OwnerTriggersDocument; answer?: string | Error } = {}) {
  let document: OwnerTriggersDocument = options.stored ?? { triggers: {} };
  const writes: OwnerTriggersDocument[] = [];
  const journal: string[] = [];
  const complete = vi.fn(async (_request: { prompt: string; maxTokens: number }) => {
    const answer = options.answer ?? 'web-research: pesquisar na internet\ncode-work: corrigir bug';
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const writer = new BuiltinTriggerWriter({
    skills: { all: () => VAULT },
    store: { document: () => document, write: (next) => { document = next; writes.push(next); } },
    language: () => options.language ?? 'pt',
    complete,
    onJournal: (line) => journal.push(line),
  });
  return { writer, writes, journal, complete, document: () => document };
}

describe('BuiltinTriggerWriter', () => {
  it('writes nothing for an owner who writes English', async () => {
    const s = setup({ language: 'en' });
    await s.writer.run();
    expect(s.complete).not.toHaveBeenCalled();
    expect(s.writes).toEqual([]);
  });

  it('asks once for the routable built-ins and stores the answer with its language', async () => {
    const s = setup();
    await s.writer.run();
    const prompt = s.complete.mock.calls[0]![0].prompt;
    expect(prompt).toContain('- web-research:');
    expect(prompt).toContain('- code-work:');
    for (const slug of ['manual', 'off', 'mine', 'learned']) expect(prompt).not.toContain(`- ${slug}:`);
    expect(s.document()).toEqual({ language: 'pt', triggers: { 'web-research': 'pesquisar na internet', 'code-work': 'corrigir bug' } });
    await s.writer.run();
    expect(s.complete).toHaveBeenCalledTimes(1);
  });

  it('keeps triggers that are already there and asks only for the missing ones', async () => {
    const s = setup({ stored: { language: 'pt', triggers: { 'web-research': 'do dono' } }, answer: 'web-research: outra coisa\ncode-work: corrigir bug' });
    await s.writer.run();
    expect(s.complete.mock.calls[0]![0].prompt).not.toContain('- web-research:');
    expect(s.document().triggers).toEqual({ 'web-research': 'do dono', 'code-work': 'corrigir bug' });
  });

  it('adopts a complete hand-written file as the owner\'s language without asking the model', async () => {
    const s = setup({ stored: { triggers: { 'web-research': 'a', 'code-work': 'b' } } });
    await s.writer.run();
    expect(s.complete).not.toHaveBeenCalled();
    expect(s.document()).toEqual({ language: 'pt', triggers: { 'web-research': 'a', 'code-work': 'b' } });
    await s.writer.run();
    expect(s.writes).toHaveLength(1);
  });

  it('replaces triggers written for another language', async () => {
    const s = setup({ language: 'es', stored: { language: 'pt', triggers: { 'web-research': 'pesquisar', 'code-work': 'corrigir' } }, answer: 'web-research: buscar en internet\ncode-work: arreglar error' });
    await s.writer.run();
    expect(s.document()).toEqual({ language: 'es', triggers: { 'web-research': 'buscar en internet', 'code-work': 'arreglar error' } });
  });

  it('leaves the file alone when the model fails or answers nothing usable, and tries again next time', async () => {
    const failed = setup({ answer: new Error('provider down') });
    await failed.writer.run();
    expect(failed.writes).toEqual([]);
    expect(failed.journal[0]).toContain('failed=provider down');
    const useless = setup({ answer: 'Sorry, I cannot do that.' });
    await useless.writer.run(); await useless.writer.run();
    expect(useless.writes).toEqual([]);
    expect(useless.complete).toHaveBeenCalledTimes(2);
  });

  it('stores what it got when the answer covers only some skills', async () => {
    const s = setup({ answer: 'code-work: corrigir bug' });
    await s.writer.run();
    expect(s.document()).toEqual({ language: 'pt', triggers: { 'code-work': 'corrigir bug' } });
    expect(s.journal[0]).toContain('missing=2 written=1');
  });
});
