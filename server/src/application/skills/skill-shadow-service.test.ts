import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '../../domain/skills/skill.js';
import { skillEnvelope } from '../../domain/skills/skill-envelope.js';
import type { ShadowCandidate, ShadowDiagnostic } from '../ports/skill-shadow.js';
import { SkillRouterService } from './skill-router-service.js';
import { SkillShadowService } from './skill-shadow-service.js';

const identity = { packageVersion: 'test', packageSha256: 'a'.repeat(64), modelFingerprint: 'b'.repeat(64) };
const skill: Skill = { slug: 'git', name: 'Git', description: 'Git branches', whenToUse: 'git commits', body: 'Olá 🌍\nbody', source: 'user' };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }
function setup(overrides: Partial<ShadowCandidate> = {}) {
  let revision = 'a';
  let now = 0;
  const events: ShadowDiagnostic[] = [];
  const candidate = { initialize: vi.fn(async () => undefined), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined), ...overrides };
  const create = vi.fn(() => candidate);
  const service = new SkillShadowService({ identity, source: { revision: () => revision, snapshot: () => ({ revision, skills: [skill] }) }, create, k: 20, now: () => now, diagnostic: (event) => { events.push(event); } });
  return { service, events, candidate, create, change: () => { revision = 'b'; }, advance: () => { now += 60_001; } };
}
const input = { message: 'git branches', revision: 'a', selected: [skill] };

describe('comparison-only shadow', () => {
  it('preserves legacy bodies and usage once, never awaits candidate inference', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const s = setup({ query: vi.fn(() => new Promise<{ slugs: string[]; warnings: number }>((resolve) => { finish = resolve; })) });
    s.service.start(); await settle();
    const record = vi.fn();
    const repo = { all: () => [skill], get: () => skill, write: () => skill, delete: () => false, setEnabled: () => false };
    const legacy = new SkillRouterService({ skills: repo, usage: { record, all: () => [] } });
    const compared = new SkillRouterService({ skills: repo, comparison: s.service, usage: { record, all: () => [] } });
    expect(await compared.route(input.message)).toEqual(await legacy.route(input.message));
    expect(record).toHaveBeenCalledTimes(2);
    await settle();
    expect(s.candidate.query).toHaveBeenCalledWith(input.message, 20);
    s.service.submit(input); await settle();
    expect(s.events.at(-1)?.status).toBe('busy');
    finish({ slugs: ['git'], warnings: 0 }); await settle();
    const event = s.events.find((event) => event.status === 'compared')!;
    expect(event.legacyBodyBytes).toBe(Buffer.byteLength(skill.body));
    expect(event).toMatchObject(identity);
    expect(event.eligibleMetadataBytes).toBe(Buffer.byteLength(`${skill.name}. ${skill.description}. ${skill.whenToUse}`));
    expect(event.candidateMetadataBytes).toBe(event.legacyMetadataBytes);
    expect(event.candidateEnvelopeBytes).toBe(Buffer.byteLength(skillEnvelope([skill.body])));
    expect(event.legacyEnvelopeBytes).toBe(event.candidateEnvelopeBytes);
    expect(event.overlap).toBe(1);
    expect(event.intersectionSlugs).toEqual(['git']);
    expect(event.legacyOnlySlugs).toEqual([]);
    expect(event.candidateOnlySlugs).toEqual([]);
    expect(event.timestamp).toBe('1970-01-01T00:00:00.000Z');
    expect(event.comparisonId).toBeTruthy();
    expect(new Set(s.events.map((e) => e.eventId)).size).toBe(s.events.length);
    expect(s.events.find((e) => e.status === 'busy')?.reason).toBe('busy');
    for (const text of [skill.body, skill.name, skill.description, skill.whenToUse, input.message]) expect(JSON.stringify(s.events)).not.toContain(text);
    await s.service.close();
  });
  it('discards edits/deletions/eligibility changes during inference', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const s = setup({ query: () => new Promise((resolve) => { finish = resolve; }) });
    s.service.start(); await settle(); s.service.submit(input); await settle();
    s.change(); finish({ slugs: ['git'], warnings: 0 }); await settle();
    expect(s.events.at(-1)?.status).toBe('stale');
    expect(s.events.some((e) => e.status === 'compared')).toBe(false);
    await s.service.close();
  });
  it('skips notready without buffering tasks and permits only one retry after cooldown', async () => {
    const s = setup({ initialize: vi.fn(async () => { throw new Error('private path'); }) });
    s.service.start(); s.service.submit(input); await settle();
    s.service.submit(input); await settle(); expect(s.create).toHaveBeenCalledTimes(1);
    s.advance(); s.service.submit(input); await settle(); expect(s.create).toHaveBeenCalledTimes(2);
    s.advance(); s.service.submit(input); await settle(); expect(s.create).toHaveBeenCalledTimes(2);
    expect(s.candidate.query).not.toHaveBeenCalled();
    expect(JSON.stringify(s.events)).not.toContain('private');
    await s.service.close();
  });
  it('catches rejected query/close and warns without a comparison', async () => {
    const warning = setup({ query: async () => ({ slugs: ['git'], warnings: 1 }) });
    warning.service.start(); await settle(); warning.service.submit(input); await settle();
    expect(warning.events.at(-1)?.status).toBe('warning'); await warning.service.close();
    const failing = setup({ query: async () => { throw new Error('private'); }, close: async () => { throw new Error('private'); } });
    failing.service.start(); await settle(); failing.service.submit(input); await settle();
    expect(failing.events.map((e) => e.status)).toContain('close-error');
    await expect(failing.service.close()).resolves.toBeUndefined();
  });
  it('swallows throwing/rejecting diagnostics and rejects unmapped or duplicate selections', async () => {
    const source = { revision: () => 'a', snapshot: () => ({ revision: 'a', skills: [skill] }) };
    for (const diagnostic of [() => { throw new Error('observer'); }, async () => { throw new Error('observer'); }]) {
      const service = new SkillShadowService({ identity, source, create: () => ({ initialize: async () => {}, query: async () => ({ slugs: ['missing'], warnings: 0 }), close: async () => {} }), k: 1, diagnostic });
      service.start(); await settle(); service.submit(input); await settle(); await service.close();
    }
  });
  it.each([['missing'], ['git', 'git'], []])('rejects unmapped, duplicate or wrong-count result %j', async (...slugs: string[]) => {
    const s = setup({ query: async () => ({ slugs, warnings: 0 }) });
    s.service.start(); await settle(); s.service.submit(input); await settle();
    expect(s.events.some((event) => event.status === 'compared')).toBe(false);
    expect(s.events.some((event) => event.reason === 'mapping')).toBe(true);
    await s.service.close();
  });
  it('does not call diagnostics synchronously and suppresses comparison after shutdown', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const s = setup({ query: () => new Promise((resolve) => { finish = resolve; }) });
    s.service.start(); s.service.submit(input);
    expect(s.events).toEqual([]);
    await settle(); s.service.submit(input); await settle();
    const closing = s.service.close();
    finish({ slugs: ['git'], warnings: 0 }); await closing; await settle();
    expect(s.events.some((event) => event.status === 'compared')).toBe(false);
  });
  it('rejects stale legacy body mapping and refreshes a stale revision before another query', async () => {
    const s = setup(); s.service.start(); await settle();
    s.service.submit({ ...input, selected: [{ ...skill, body: 'changed' }] }); await settle();
    expect(s.events.some((event) => event.reason === 'mapping')).toBe(true);
    await s.service.close();
    const stale = setup(); stale.service.start(); await settle(); stale.change(); stale.service.submit(input); await settle();
    expect(stale.candidate.query).not.toHaveBeenCalled();
    expect(stale.events.some((event) => event.status === 'stale')).toBe(true);
    expect(stale.create).toHaveBeenCalledTimes(2);
    await stale.service.close();
  });
  it('preserves indexing of pinned, disabled and archived skills and books only legacy usage', async () => {
    const pinned = { ...skill, slug: 'pinned', pinned: true };
    const disabled = { ...skill, slug: 'disabled', enabled: false };
    const archived = { ...skill, slug: 'archived' };
    const skills = [skill, pinned, disabled];
    const saved: string[] = [];
    const record = vi.fn();
    const submit = vi.fn();
    const embed = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0])));
    const router = new SkillRouterService({
      skills: { all: () => skills, get: () => skill, write: () => skill, delete: () => false, setEnabled: () => false },
      archive: { archived: () => [archived] },
      embedder: { dimension: 2, embed },
      vectors: { all: () => [], save: (slug) => { saved.push(slug); }, keepOnly: () => {} },
      usage: { record, all: () => [] }, comparison: { capture: () => 'a', submit },
    });
    expect(await router.route(input.message)).toEqual([skill.body]);
    expect(saved).toEqual(['git', 'pinned', 'disabled', 'archived']);
    expect(embed).toHaveBeenCalledTimes(2); // One passage batch and one legacy query, not a speculative second route.
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0]).toEqual(['git']);
    expect(submit).toHaveBeenCalledWith({ ...input, selected: [skill] });
  });
  it('off legacy has no comparison calls; broken observer cannot change its output', async () => {
    const repo = { all: () => [skill], get: () => skill, write: () => skill, delete: () => false, setEnabled: () => false };
    expect(await new SkillRouterService({ skills: repo }).route(input.message)).toEqual([skill.body]);
    const comparison = { capture: () => { throw new Error('observer'); }, submit: () => { throw new Error('observer'); } };
    expect(await new SkillRouterService({ skills: repo, comparison }).route(input.message)).toEqual([skill.body]);
    const asyncObserver = { capture: () => 'a', submit: async () => { throw new Error('observer'); } };
    expect(await new SkillRouterService({ skills: repo, comparison: asyncObserver }).route(input.message)).toEqual([skill.body]);
    await settle();
  });
});
