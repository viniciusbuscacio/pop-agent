import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_HYBRID_CUT } from '../../domain/skills/hybrid-cut.js';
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

describe('active selection', () => {
  const other: Skill = { slug: 'deploy', name: 'Deploy', description: 'Ship the site', whenToUse: 'deploying', body: 'deploy body', source: 'auto' };
  function active(overrides: Partial<ShadowCandidate> = {}, skills: Skill[] = [skill, other], waitMs?: number) {
    let revision = 'a';
    const events: ShadowDiagnostic[] = [];
    const candidate = { initialize: vi.fn(async () => undefined), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined), ...overrides };
    const create = vi.fn(() => candidate);
    const service = new SkillShadowService({ identity, mode: 'active', k: 5, ...(waitMs === undefined ? {} : { waitMs }), source: { revision: () => revision, snapshot: () => ({ revision, skills }) }, create, diagnostic: (event) => { events.push(event); } });
    return { service, events, candidate, create, change: () => { revision = 'b'; } };
  }

  it('returns the relevant skills in the candidate order and reports what was injected', async () => {
    const s = active({ query: vi.fn(async () => ({ slugs: ['deploy', 'git'], warnings: 0 })) });
    s.service.start(); await settle();
    expect(await s.service.select('how do I deploy with git?')).toEqual([other, skill]);
    expect(s.candidate.query).toHaveBeenCalledWith('how do I deploy with git?', 5, { type: 'hybrid', cut: DEFAULT_HYBRID_CUT });
    await settle();
    const event = s.events.find((entry) => entry.status === 'routed')!;
    expect(event).toMatchObject({ ...identity, mode: 'active', k: 5, candidateCount: 2, candidateSlugs: ['deploy', 'git'], eligible: 2, cut: DEFAULT_HYBRID_CUT });
    expect(event.candidateEnvelopeBytes).toBe(Buffer.byteLength(skillEnvelope([other.body, skill.body])));
    expect(event.reason).toBeUndefined();
    expect(event.fallback).toBeUndefined();
    for (const text of [skill.body, other.body, 'how do I deploy']) expect(JSON.stringify(s.events)).not.toContain(text);
    await s.service.close();
  });

  it('passes the configured cut to the candidate and never reports one in shadow mode', async () => {
    const cut = { keywordStrong: 8, keywordMin: 2, semanticZ: 2.5 };
    const candidate = { initialize: vi.fn(async () => undefined), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined) };
    const events: ShadowDiagnostic[] = [];
    const service = new SkillShadowService({ identity, mode: 'active', k: 3, cut, source: { revision: () => 'a', snapshot: () => ({ revision: 'a', skills: [skill] }) }, create: () => candidate, diagnostic: (event) => { events.push(event); } });
    service.start(); await settle();
    expect(await service.select('git')).toEqual([skill]);
    expect(candidate.query).toHaveBeenCalledWith('git', 3, { type: 'hybrid', cut });
    await settle(); expect(events.every((event) => event.cut === cut)).toBe(true);
    await service.close();
    const shadow = setup(); shadow.service.start(); await settle(); shadow.service.submit(input); await settle();
    expect(shadow.candidate.query).toHaveBeenCalledWith(input.message, 20);
    expect(shadow.events.some((event) => event.cut !== undefined)).toBe(false);
    await shadow.service.close();
  });

  it('treats an empty selection as an answer, not as a failure', async () => {
    const s = active({ query: vi.fn(async () => ({ slugs: [], warnings: 0 })) });
    s.service.start(); await settle();
    expect(await s.service.select('bom dia')).toEqual([]);
    await settle();
    expect(s.events.find((entry) => entry.status === 'routed')).toMatchObject({ candidateCount: 0, candidateSlugs: [] });
    await s.service.close();
  });

  it('hands the turn back while the candidate is not ready, then answers once it is', async () => {
    const s = active();
    expect(await s.service.select('git')).toBeUndefined();
    expect(s.candidate.query).not.toHaveBeenCalled();
    await settle();
    expect(s.events.find((entry) => entry.status === 'notready')).toMatchObject({ fallback: 'legacy', mode: 'active' });
    expect(await s.service.select('git')).toEqual([skill]);
    await s.service.close();
  });

  it('hands the turn back when the vault changed, before or during the query', async () => {
    const before = active(); before.service.start(); await settle();
    before.change();
    expect(await before.service.select('git')).toBeUndefined();
    expect(before.candidate.query).not.toHaveBeenCalled();
    await settle(); expect(before.create).toHaveBeenCalledTimes(2);
    await before.service.close();

    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const during = active({ query: () => new Promise((resolve) => { finish = resolve; }) });
    during.service.start(); await settle();
    const turn = during.service.select('git'); await tick();
    during.change(); finish({ slugs: ['git'], warnings: 0 });
    expect(await turn).toBeUndefined();
    await settle();
    expect(during.events.find((entry) => entry.status === 'stale')).toMatchObject({ fallback: 'legacy' });
    expect(during.events.some((entry) => entry.status === 'routed')).toBe(false);
    expect(during.create).toHaveBeenCalledTimes(2);
    await during.service.close();
  });

  it.each([
    ['an unknown slug', { slugs: ['missing'], warnings: 0 }, 'mapping'],
    ['a duplicate', { slugs: ['git', 'git'], warnings: 0 }, 'mapping'],
    ['more than the limit', { slugs: ['git', 'deploy', 'a', 'b', 'c', 'd'], warnings: 0 }, 'mapping'],
    ['a library warning', { slugs: ['git'], warnings: 1 }, 'warning'],
  ])('never injects %s', async (_label, answer, status) => {
    const s = active({ query: vi.fn(async () => answer) });
    s.service.start(); await settle();
    expect(await s.service.select('git')).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === status)).toMatchObject({ fallback: 'legacy' });
    expect(s.events.some((entry) => entry.status === 'routed')).toBe(false);
    await s.service.close();
  });

  it('never injects a pinned or disabled skill even if the candidate names it', async () => {
    for (const hidden of [{ ...other, pinned: true }, { ...other, enabled: false }]) {
      const s = active({ query: vi.fn(async () => ({ slugs: ['deploy'], warnings: 0 })) }, [skill, hidden]);
      s.service.start(); await settle();
      expect(await s.service.select('deploy')).toBeUndefined();
      await s.service.close();
    }
  });

  it('hands the turn back when the candidate throws, and stops trying after the second failure', async () => {
    const s = active({ query: vi.fn(async () => { throw new Error('private path'); }) });
    s.service.start(); await settle();
    expect(await s.service.select('git')).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === 'query-error')).toMatchObject({ fallback: 'legacy' });
    expect(JSON.stringify(s.events)).not.toContain('private');
    expect(await s.service.select('git')).toBeUndefined(); // Cooling down: no second process yet.
    expect(s.create).toHaveBeenCalledTimes(1);
    await s.service.close();
  });

  it('stops waiting after the bound, discards the late answer and stays single-flight meanwhile', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const query = vi.fn(async () => ({ slugs: ['git'], warnings: 0 })).mockImplementationOnce(() => new Promise<{ slugs: string[]; warnings: number }>((resolve) => { finish = resolve; }));
    const s = active({ query }, [skill, other], 15);
    s.service.start(); await settle();
    expect(await s.service.select('git')).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === 'wait-timeout')).toMatchObject({ fallback: 'legacy' });
    // The child is still working: the next turn does not queue behind it.
    expect(await s.service.select('git again')).toBeUndefined();
    await settle();
    expect(s.events.some((entry) => entry.status === 'busy')).toBe(true);
    expect(s.candidate.query).toHaveBeenCalledTimes(1);
    finish({ slugs: ['git'], warnings: 0 }); await settle();
    // Answered after chat moved on: it was not injected, so it is not reported as routed.
    expect(s.events.some((entry) => entry.status === 'routed')).toBe(false);
    expect(await s.service.select('git')).toEqual([skill]);
    await s.service.close();
  });

  it('answers nothing after shutdown', async () => {
    const s = active(); s.service.start(); await settle();
    await s.service.close();
    expect(await s.service.select('git')).toBeUndefined();
  });
});
