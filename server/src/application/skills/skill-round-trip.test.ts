import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '../../domain/skills/skill.js';
import type { ShadowCandidate, ShadowSnapshot } from '../ports/skill-shadow.js';
import { SkillRoundTrip } from './skill-round-trip.js';

const cut = { keywordStrong: 3, keywordMin: 3, semanticZ: 0, semanticAlone: { similarity: 0.15, z: 1 } };
const keywordOnly = { keywordStrong: 3, keywordMin: 3, semanticZ: 0 };
const existing: Skill = { slug: 'deploy', name: 'Deploy', description: 'Ship the site', whenToUse: 'deploying', body: 'deploy body', source: 'user' };
const candidate = { slug: 'tutor-frances', name: 'Tutor de francês', description: 'Corrige exercícios.', whenToUse: 'Quando pedir para estudar francês.', body: '1. Corrija.' };
const q = (message: string, history: string[] = []) => ({ message, history, related: [] });

function setup(answers: string[][], overrides: Partial<ShadowCandidate> = {}) {
  const initialized: ShadowSnapshot[] = [];
  const router = {
    initialize: vi.fn(async (snapshot: ShadowSnapshot) => { initialized.push(snapshot); }),
    query: vi.fn(async () => ({ slugs: answers.shift() ?? [], warnings: 0 })),
    embed: vi.fn(async () => [] as number[][]),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
  const trip = new SkillRoundTrip({ source: { revision: () => 'r1', snapshot: () => ({ revision: 'r1', skills: [existing] }) }, create: () => router, cut });
  return { trip, router, initialized };
}

describe('SkillRoundTrip', () => {
  it('asks the router on the vault as it would be with the candidate in it', async () => {
    const s = setup([['deploy'], ['tutor-frances', 'deploy']]);
    expect(await s.trip.reachable(candidate, [q('oi tudo bem'), q('me ajude a estudar francês', ['oi tudo bem'])])).toBe(true);
    expect(s.initialized[0]!.skills.map((skill) => skill.slug)).toEqual(['deploy', 'tutor-frances']);
    expect(s.initialized[0]!.skills[1]).toMatchObject({ whenToUse: candidate.whenToUse, source: 'auto' });
    expect(s.initialized[0]!.revision).toMatch(/^[0-9a-f]{64}$/);
    // Stricter than chat: a keyword match, among the first five.
    expect(s.router.query).toHaveBeenLastCalledWith(q('me ajude a estudar francês', ['oi tudo bem']), 5, { type: 'hybrid', cut: keywordOnly });
    expect(s.router.close).toHaveBeenCalledTimes(1);
  });

  it('stops at the first message that finds it', async () => {
    const s = setup([['tutor-frances'], ['never asked']]);
    expect(await s.trip.reachable(candidate, [q('a'), q('b')])).toBe(true);
    expect(s.router.query).toHaveBeenCalledTimes(1);
  });

  it('says no when not one message of the conversation reaches it', async () => {
    const s = setup([['deploy'], [], ['deploy']]);
    expect(await s.trip.reachable(candidate, [q('a'), q('b'), q('c')])).toBe(false);
    expect(s.router.close).toHaveBeenCalledTimes(1);
  });

  it('replaces the current version when the candidate rewrites an existing skill', async () => {
    const s = setup([['deploy']]);
    await s.trip.reachable({ ...candidate, slug: 'deploy', whenToUse: 'novo gatilho' }, [q('a')]);
    expect(s.initialized[0]!.skills).toHaveLength(1);
    expect(s.initialized[0]!.skills[0]!.whenToUse).toBe('novo gatilho');
  });

  it('answers "could not ask" rather than "not found" when the router fails, and still closes it', async () => {
    for (const overrides of [{ initialize: vi.fn(async () => { throw new Error('model-unavailable'); }) }, { query: vi.fn(async () => { throw new Error('query-timeout'); }) }]) {
      const s = setup([], overrides);
      expect(await s.trip.reachable(candidate, [q('a')])).toBeUndefined();
      expect(s.router.close).toHaveBeenCalledTimes(1);
    }
    const closing = setup([['tutor-frances']], { close: vi.fn(async () => { throw new Error('teardown'); }) });
    expect(await closing.trip.reachable(candidate, [q('a')])).toBe(true);
  });

  it('has nothing to ask without a message', async () => {
    const s = setup([]);
    expect(await s.trip.reachable(candidate, [])).toBeUndefined();
    expect(s.router.initialize).not.toHaveBeenCalled();
  });
});
