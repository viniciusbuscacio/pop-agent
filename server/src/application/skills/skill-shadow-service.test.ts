import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_HYBRID_CUT } from '../../domain/skills/hybrid-cut.js';
import type { Skill } from '../../domain/skills/skill.js';
import type { ShadowCandidate, ShadowDiagnostic } from '../ports/skill-shadow.js';
import { SkillShadowService } from './skill-shadow-service.js';

const identity = { packageVersion: 'test', packageSha256: 'a'.repeat(64), modelFingerprint: 'b'.repeat(64) };
const skill: Skill = { slug: 'git', name: 'Git', description: 'Git branches', whenToUse: 'git commits', body: 'Olá 🌍\nbody', source: 'user' };
const q = (message: string, history: string[] = [], related: string[] = []) => ({ message, history, related });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function settle() { for (let i = 0; i < 8; i++) await tick(); }
describe('the skill router', () => {
  const other: Skill = { slug: 'deploy', name: 'Deploy', description: 'Ship the site', whenToUse: 'deploying', body: 'deploy body', source: 'auto' };
  function active(overrides: Partial<ShadowCandidate> = {}, skills: Skill[] = [skill, other], waitMs?: number) {
    let revision = 'a';
    const events: ShadowDiagnostic[] = [];
    const candidate = { initialize: vi.fn(async () => undefined), embed: vi.fn(async () => [] as number[][]), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined), ...overrides };
    const create = vi.fn(() => candidate);
    const service = new SkillShadowService({ identity, k: 5, ...(waitMs === undefined ? {} : { waitMs }), source: { revision: () => revision, snapshot: () => ({ revision, skills }) }, create, diagnostic: (event) => { events.push(event); } });
    return { service, events, candidate, create, change: () => { revision = 'b'; } };
  }

  it('returns the relevant skills in the candidate order and reports what was injected', async () => {
    const s = active({ query: vi.fn(async () => ({ slugs: ['deploy', 'git'], warnings: 0 })) });
    s.service.start(); await settle();
    expect(await s.service.select(q('how do I deploy with git?'))).toEqual([other, skill]);
    expect(s.candidate.query).toHaveBeenCalledWith(q('how do I deploy with git?'), 5, { type: 'hybrid', cut: DEFAULT_HYBRID_CUT });
    await settle();
    const event = s.events.find((entry) => entry.status === 'routed')!;
    expect(event).toMatchObject({ ...identity, mode: 'active', k: 5, candidateCount: 2, candidateSlugs: ['deploy', 'git'], eligible: 2, cut: DEFAULT_HYBRID_CUT });
    expect(event.candidateBodyBytes).toBe(Buffer.byteLength(other.body) + Buffer.byteLength(skill.body));
    expect(event.reason).toBeUndefined();
    expect(event.fallback).toBeUndefined();
    for (const text of [skill.body, other.body, 'how do I deploy']) expect(JSON.stringify(s.events)).not.toContain(text);
    await s.service.close();
  });

  it('passes the configured cut to the candidate and reports it on every event', async () => {
    const cut = { keywordStrong: 8, keywordMin: 2, semanticZ: 2.5 };
    const candidate = { initialize: vi.fn(async () => undefined), embed: vi.fn(async () => [] as number[][]), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined) };
    const events: ShadowDiagnostic[] = [];
    const service = new SkillShadowService({ identity, k: 3, cut, source: { revision: () => 'a', snapshot: () => ({ revision: 'a', skills: [skill] }) }, create: () => candidate, diagnostic: (event) => { events.push(event); } });
    service.start(); await settle();
    expect(await service.select(q('git'))).toEqual([skill]);
    expect(candidate.query).toHaveBeenCalledWith(q('git'), 3, { type: 'hybrid', cut });
    await settle(); expect(events.every((event) => event.cut === cut)).toBe(true);
    await service.close();
  });

  it('hands the conversation to the candidate whole, and logs its size but never its text', async () => {
    const s = active();
    s.service.start(); await settle();
    const query = q('quanto custa?', ['pesquise a API de transcrição', 'meus áudios estão lentos'], ['Migração da transcrição para a nuvem']);
    expect(await s.service.select(query)).toEqual([skill]);
    expect(s.candidate.query).toHaveBeenCalledWith(query, 5, { type: 'hybrid', cut: DEFAULT_HYBRID_CUT });
    await settle();
    expect(s.events.find((entry) => entry.status === 'routed')).toMatchObject({ historyCount: 2, relatedCount: 1 });
    for (const text of ['quanto custa', 'transcrição', 'áudios']) expect(JSON.stringify(s.events)).not.toContain(text);
    await s.service.close();
  });

  it('counts the whole query against the input limit', async () => {
    const s = active();
    s.service.start(); await settle();
    expect(await s.service.select(q('x', ['y'.repeat(20_000), 'z'.repeat(20_000)]))).toBeUndefined();
    expect(s.candidate.query).not.toHaveBeenCalled();
    await settle();
    expect(s.events.find((entry) => entry.status === 'input-limit')).toMatchObject({ fallback: 'none' });
    await s.service.close();
  });

  it('treats an empty selection as an answer, not as a failure', async () => {
    const s = active({ query: vi.fn(async () => ({ slugs: [], warnings: 0 })) });
    s.service.start(); await settle();
    expect(await s.service.select(q('bom dia'))).toEqual([]);
    await settle();
    expect(s.events.find((entry) => entry.status === 'routed')).toMatchObject({ candidateCount: 0, candidateSlugs: [] });
    await s.service.close();
  });

  it('starts itself and waits for the start rather than losing the first turn', async () => {
    const s = active();
    // Never started: the first message of a fresh process still gets its skills.
    expect(await s.service.select(q('git'))).toEqual([skill]);
    expect(s.create).toHaveBeenCalledTimes(1);
    await settle();
    expect(s.events.map((entry) => entry.status)).toEqual(['ready', 'routed']);
    await s.service.close();
  });

  it('gives up on a start that outlasts the wait, and answers once it finishes', async () => {
    let started!: () => void;
    const s = active({ initialize: vi.fn(() => new Promise<void>((resolve) => { started = resolve; })) }, [skill, other], 15);
    expect(await s.service.select(q('git'))).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === 'busy')).toMatchObject({ fallback: 'none', mode: 'active' });
    started(); await settle();
    expect(await s.service.select(q('git'))).toEqual([skill]);
    await s.service.close();
  });

  it('waits for the query of another conversation instead of skipping the turn', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const query = vi.fn(async () => ({ slugs: ['deploy'], warnings: 0 })).mockImplementationOnce(() => new Promise<{ slugs: string[]; warnings: number }>((resolve) => { finish = resolve; }));
    const s = active({ query });
    s.service.start(); await settle();
    const first = s.service.select(q('git')); await tick();
    const second = s.service.select(q('deploy')); await tick();
    finish({ slugs: ['git'], warnings: 0 });
    expect(await first).toEqual([skill]);
    expect(await second).toEqual([other]);
    expect(query).toHaveBeenCalledTimes(2);
    await s.service.close();
  });

  it('follows a vault that changed before the turn, and discards an answer it changed under', async () => {
    const before = active(); before.service.start(); await settle();
    before.change();
    // Changed before the turn: the router restarts on the new vault and still answers.
    expect(await before.service.select(q('git'))).toEqual([skill]);
    expect(before.create).toHaveBeenCalledTimes(2);
    await before.service.close();

    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const during = active({ query: () => new Promise((resolve) => { finish = resolve; }) });
    during.service.start(); await settle();
    const turn = during.service.select(q('git')); await tick();
    during.change(); finish({ slugs: ['git'], warnings: 0 });
    expect(await turn).toBeUndefined();
    await settle();
    expect(during.events.find((entry) => entry.status === 'stale')).toMatchObject({ fallback: 'none' });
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
    expect(await s.service.select(q('git'))).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === status)).toMatchObject({ fallback: 'none' });
    expect(s.events.some((entry) => entry.status === 'routed')).toBe(false);
    await s.service.close();
  });

  it('never injects a pinned or disabled skill even if the candidate names it', async () => {
    for (const hidden of [{ ...other, pinned: true }, { ...other, enabled: false }]) {
      const s = active({ query: vi.fn(async () => ({ slugs: ['deploy'], warnings: 0 })) }, [skill, hidden]);
      s.service.start(); await settle();
      expect(await s.service.select(q('deploy'))).toBeUndefined();
      await s.service.close();
    }
  });

  it('recovers from failures after a cooldown instead of staying off until restart', async () => {
    let clock = 0;
    const events: ShadowDiagnostic[] = [];
    const candidate = { initialize: vi.fn(async () => undefined), embed: vi.fn(async () => [] as number[][]), query: vi.fn(async () => ({ slugs: ['git'], warnings: 0 })), close: vi.fn(async () => undefined) };
    candidate.initialize.mockRejectedValueOnce(new Error('private path')).mockRejectedValueOnce(new Error('private path')).mockRejectedValueOnce(new Error('private path'));
    const create = vi.fn(() => candidate);
    const service = new SkillShadowService({ identity, k: 5, waitMs: 50, now: () => clock, source: { revision: () => 'a', snapshot: () => ({ revision: 'a', skills: [skill] }) }, create, diagnostic: (event) => { events.push(event); } });
    expect(await service.select(q('git'))).toBeUndefined(); // First start fails.
    expect(await service.select(q('git'))).toBeUndefined(); // Cooling down: no second process yet.
    expect(create).toHaveBeenCalledTimes(1);
    clock += 60_001;
    expect(await service.select(q('git'))).toBeUndefined(); // Second start fails; the cooldown doubles.
    clock += 60_001;
    expect(await service.select(q('git'))).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(2);
    clock += 60_001;
    expect(await service.select(q('git'))).toBeUndefined(); // Third start fails; four minutes now.
    expect(create).toHaveBeenCalledTimes(3);
    clock += 240_001;
    expect(await service.select(q('git'))).toEqual([skill]); // The router is back without a restart.
    expect(create).toHaveBeenCalledTimes(4);
    await settle();
    expect(JSON.stringify(events)).not.toContain('private');
    await service.close();
  });

  it('never replaces a child whose exit it could not confirm', async () => {
    let clock = 0;
    const candidate = { initialize: vi.fn(async () => undefined), embed: vi.fn(async () => [] as number[][]), query: vi.fn(async () => { throw new Error('boom'); }), close: vi.fn(async () => { throw new Error('still running'); }) };
    const create = vi.fn(() => candidate);
    const events: ShadowDiagnostic[] = [];
    const service = new SkillShadowService({ identity, k: 5, waitMs: 50, now: () => clock, source: { revision: () => 'a', snapshot: () => ({ revision: 'a', skills: [skill] }) }, create, diagnostic: (event) => { events.push(event); } });
    expect(await service.select(q('git'))).toBeUndefined();
    clock += 3_600_000;
    expect(await service.select(q('git'))).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(1);
    await settle();
    expect(events.map((entry) => entry.status)).toContain('close-error');
    await expect(service.close()).resolves.toBeUndefined();
  });

  it('hands the turn back when a query throws', async () => {
    const s = active({ query: vi.fn(async () => { throw new Error('private path'); }) });
    s.service.start(); await settle();
    expect(await s.service.select(q('git'))).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === 'query-error')).toMatchObject({ fallback: 'none' });
    expect(JSON.stringify(s.events)).not.toContain('private');
    expect(await s.service.select(q('git'))).toBeUndefined(); // Cooling down: no second process yet.
    expect(s.create).toHaveBeenCalledTimes(1);
    await s.service.close();
  });

  it('stops waiting after the bound, discards the late answer and stays single-flight meanwhile', async () => {
    let finish!: (value: { slugs: string[]; warnings: number }) => void;
    const query = vi.fn(async () => ({ slugs: ['git'], warnings: 0 })).mockImplementationOnce(() => new Promise<{ slugs: string[]; warnings: number }>((resolve) => { finish = resolve; }));
    const s = active({ query }, [skill, other], 15);
    s.service.start(); await settle();
    expect(await s.service.select(q('git'))).toBeUndefined();
    await settle();
    expect(s.events.find((entry) => entry.status === 'wait-timeout')).toMatchObject({ fallback: 'none' });
    // The child is still working: the next turn does not queue behind it.
    expect(await s.service.select(q('git again'))).toBeUndefined();
    await settle();
    expect(s.events.some((entry) => entry.status === 'busy')).toBe(true);
    expect(s.candidate.query).toHaveBeenCalledTimes(1);
    finish({ slugs: ['git'], warnings: 0 }); await settle();
    // Answered after chat moved on: it was not injected, so it is not reported as routed.
    expect(s.events.some((entry) => entry.status === 'routed')).toBe(false);
    expect(await s.service.select(q('git'))).toEqual([skill]);
    await s.service.close();
  });

  it('answers nothing after shutdown', async () => {
    const s = active(); s.service.start(); await settle();
    await s.service.close();
    expect(await s.service.select(q('git'))).toBeUndefined();
  });
});
