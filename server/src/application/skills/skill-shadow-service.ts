import { randomUUID } from 'node:crypto';
import { DEFAULT_HYBRID_CUT, type HybridCut } from '../../domain/skills/hybrid-cut.js';
import { skillEnvelope } from '../../domain/skills/skill-envelope.js';
import type { Skill } from '../../domain/skills/skill.js';
import type { SkillRouteComparison, SkillRouteSelector, ShadowCandidate, ShadowDiagnostic, ShadowIdentity, ShadowSnapshot, ShadowSource } from '../ports/skill-shadow.js';

/**
 * How long a chat turn waits for the candidate in active mode before the
 * shared router takes the turn. A query is a few milliseconds; this is the
 * ceiling for a stalled child, not a budget anyone expects to spend.
 */
export const ACTIVE_WAIT_MS = 2_000;

/**
 * One owner of the independent router's child process, in one of two modes.
 * `shadow` compares and never touches chat: `submit` is the only entry and no
 * candidate body leaves. `active` answers `select`, and its bodies are what
 * the bridge injects -- with the shared router as the fallback for every way
 * the candidate can fail to answer.
 */
export class SkillShadowService implements SkillRouteComparison, SkillRouteSelector {
  private candidate: ShadowCandidate | undefined;
  private snapshot: ShadowSnapshot | undefined;
  private busy = false;
  private stopped = false;
  private failures = 0;
  private retryAt = 0;
  private work: Promise<void> = Promise.resolve();
  constructor(private readonly deps: {
    source: ShadowSource; create: () => ShadowCandidate; k: number; identity: ShadowIdentity;
    diagnostic: (event: ShadowDiagnostic) => void | Promise<void>;
    now?: () => number;
    mode?: 'shadow' | 'active';
    waitMs?: number;
    cut?: HybridCut;
  }) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private cut(): HybridCut { return this.deps.cut ?? DEFAULT_HYBRID_CUT; }
  private emit(status: string, extra: Partial<ShadowDiagnostic> = {}): void {
    const event: ShadowDiagnostic = { ...this.deps.identity, mode: this.deps.mode ?? 'shadow', k: this.deps.k, timestamp: new Date(this.now()).toISOString(), eventId: randomUUID(), status, ...(status === 'compared' || status === 'ready' || status === 'routed' ? {} : { reason: status }), ...(this.deps.mode === 'active' ? { cut: this.cut() } : {}), ...extra };
    setImmediate(() => {
      try { void Promise.resolve(this.deps.diagnostic(event)).catch(() => undefined); }
      catch { /* Diagnostic observers are never on the chat failure path. */ }
    });
  }
  capture(): string | undefined {
    try { return this.deps.source.revision(); } catch { return undefined; }
  }
  start(): void { this.initialize(); }
  private initialize(): void {
    if (this.stopped || this.busy || this.failures >= 2 || this.now() < this.retryAt) return;
    this.busy = true;
    // A macrotask ensures even snapshot/setup work cannot extend the chat's await chain.
    this.work = new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
      const at = this.now();
      try {
        await this.candidate?.close();
        this.candidate = undefined;
        this.snapshot = undefined;
        if (this.stopped) return;
        const snapshot = this.deps.source.snapshot();
        const candidate = this.deps.create();
        this.candidate = candidate;
        await candidate.initialize(snapshot);
        if (this.stopped) return;
        if (this.capture() !== snapshot.revision) { this.emit('stale'); return; }
        this.snapshot = snapshot;
        this.emit('ready', { revision: snapshot.revision, eligible: snapshot.skills.length, eligibleMetadataBytes: metadataBytes(snapshot.skills), initMs: this.now() - at });
      } catch (error) { await this.fail(reason(error, 'init-error')); }
      finally { this.busy = false; }
    }).catch(() => { this.busy = false; this.emit('error'); });
  }
  submit(input: Parameters<SkillRouteComparison['submit']>[0]): void {
    const comparisonId = randomUUID();
    const emit = (status: string, extra: Partial<ShadowDiagnostic> = {}) => this.emit(status, { comparisonId, ...(input.revision === undefined ? {} : { revision: input.revision }), ...extra });
    if (this.stopped) return;
    if (this.busy) { emit('busy'); return; }
    if (!this.snapshot || !this.candidate) { emit('notready'); this.initialize(); return; }
    const snapshot = this.snapshot;
    if (!input.revision || input.revision !== snapshot.revision || this.capture() !== snapshot.revision) {
      emit('stale'); this.initialize(); return;
    }
    if (input.message.length > 32_768) { emit('input-limit'); return; }
    this.busy = true;
    const candidate = this.candidate;
    this.work = new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
      const at = this.now();
      try {
        if (this.stopped || this.capture() !== snapshot.revision) { emit('stale'); return; }
        const result = await candidate.query(input.message, this.deps.k);
        if (this.stopped || this.capture() !== snapshot.revision) { emit('stale'); return; }
        // Warnings do not become trusted comparisons, even if the library returned results.
        if (result.warnings) { emit('warning', { revision: snapshot.revision }); return; }
        const bySlug = new Map(snapshot.skills.map((skill) => [skill.slug, skill]));
        if (result.slugs.length !== Math.min(this.deps.k, snapshot.skills.length) || new Set(result.slugs).size !== result.slugs.length) throw new Error('mapping');
        const selected = result.slugs.map((slug) => {
          const skill = bySlug.get(slug);
          if (!skill || skill.pinned || skill.enabled === false) throw new Error('mapping');
          return skill;
        });
        if (new Set(input.selected.map((skill) => skill.slug)).size !== input.selected.length || input.selected.some((skill) => {
          const original = bySlug.get(skill.slug);
          return !original || original.body !== skill.body || original.name !== skill.name || original.description !== skill.description || original.whenToUse !== skill.whenToUse;
        })) throw new Error('mapping');
        const legacy = input.selected.map((skill) => skill.body);
        const bodies = selected.map((skill) => skill.body);
        const legacySlugs = input.selected.map((skill) => skill.slug);
        emit('compared', {
          revision: snapshot.revision, eligible: snapshot.skills.length,
          legacyCount: legacy.length, candidateCount: selected.length,
          legacySlugs, candidateSlugs: result.slugs,
          overlap: result.slugs.filter((slug) => legacySlugs.includes(slug)).length,
          intersectionSlugs: result.slugs.filter((slug) => legacySlugs.includes(slug)),
          legacyOnlySlugs: legacySlugs.filter((slug) => !result.slugs.includes(slug)),
          candidateOnlySlugs: result.slugs.filter((slug) => !legacySlugs.includes(slug)),
          eligibleMetadataBytes: metadataBytes(snapshot.skills),
          legacyMetadataBytes: metadataBytes(input.selected),
          candidateMetadataBytes: metadataBytes(selected),
          legacyBodyBytes: legacy.reduce((n, body) => n + Buffer.byteLength(body, 'utf8'), 0),
          candidateBodyBytes: bodies.reduce((n, body) => n + Buffer.byteLength(body, 'utf8'), 0),
          legacyEnvelopeBytes: Buffer.byteLength(skillEnvelope(legacy), 'utf8'),
          candidateEnvelopeBytes: Buffer.byteLength(skillEnvelope(bodies), 'utf8'),
          queryMs: this.now() - at,
        });
      } catch (error) { await this.fail(reason(error, 'query-error'), { comparisonId, revision: snapshot.revision }); }
      finally { this.busy = false; }
    }).catch(() => { this.busy = false; emit('error'); });
  }
  /**
   * Active mode: the skills to inject for this message, or `undefined` to hand
   * the turn to the shared router. Unlike `submit`, chat awaits this -- so the
   * wait is bounded, and a late answer is discarded rather than injected. The
   * child stays owned until it actually finishes; a turn that arrives in the
   * meantime falls back as `busy` instead of queueing behind it.
   */
  select(message: string): Promise<Skill[] | undefined> {
    const comparisonId = randomUUID();
    const emit = (status: string, extra: Partial<ShadowDiagnostic> = {}): void => this.emit(status, { comparisonId, ...extra });
    const legacy = (status: string): Promise<undefined> => { emit(status, { fallback: 'legacy' }); return Promise.resolve(undefined); };
    if (this.stopped) return Promise.resolve(undefined);
    if (this.busy) return legacy('busy');
    if (!this.snapshot || !this.candidate) { const turn = legacy('notready'); this.initialize(); return turn; }
    const snapshot = this.snapshot;
    if (this.capture() !== snapshot.revision) { const turn = legacy('stale'); this.initialize(); return turn; }
    if (message.length > 32_768) return legacy('input-limit');
    this.busy = true;
    const candidate = this.candidate;
    const at = this.now();
    // Once chat has stopped waiting, whatever the child answers was not injected:
    // it is neither returned nor reported as routed.
    let abandoned = false;
    const fallback = (): Partial<ShadowDiagnostic> => (abandoned ? {} : { fallback: 'legacy' });
    const work = (async (): Promise<Skill[] | undefined> => {
      let refresh = false;
      try {
        const result = await candidate.query(message, this.deps.k, { type: 'hybrid', cut: this.cut() });
        if (this.stopped) return undefined;
        if (this.capture() !== snapshot.revision) { refresh = true; emit('stale', { revision: snapshot.revision, ...fallback() }); return undefined; }
        if (result.warnings) { emit('warning', { revision: snapshot.revision, ...fallback() }); return undefined; }
        const bySlug = new Map(snapshot.skills.map((skill) => [skill.slug, skill]));
        if (result.slugs.length > this.deps.k || new Set(result.slugs).size !== result.slugs.length) throw new Error('mapping');
        const selected = result.slugs.map((slug) => {
          const skill = bySlug.get(slug);
          if (!skill || skill.pinned || skill.enabled === false) throw new Error('mapping');
          return skill;
        });
        if (abandoned) return undefined;
        const bodies = selected.map((skill) => skill.body);
        emit('routed', {
          revision: snapshot.revision, eligible: snapshot.skills.length,
          candidateCount: selected.length, candidateSlugs: result.slugs,
          candidateMetadataBytes: metadataBytes(selected),
          candidateBodyBytes: bodies.reduce((n, body) => n + Buffer.byteLength(body, 'utf8'), 0),
          candidateEnvelopeBytes: Buffer.byteLength(skillEnvelope(bodies), 'utf8'),
          queryMs: this.now() - at,
        });
        return selected;
      } catch (error) {
        await this.fail(reason(error, 'query-error'), { comparisonId, revision: snapshot.revision, ...fallback() });
        return undefined;
      } finally {
        this.busy = false;
        if (refresh) this.initialize();
      }
    })().catch(() => undefined);
    this.work = work.then(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        emit('wait-timeout', { revision: snapshot.revision, fallback: 'legacy' });
        abandoned = true;
        resolve(undefined);
      }, this.deps.waitMs ?? ACTIVE_WAIT_MS);
    });
    return Promise.race([work, waited]).finally(() => clearTimeout(timer));
  }
  private async fail(status: string, extra: Partial<ShadowDiagnostic> = {}): Promise<void> {
    this.snapshot = undefined;
    this.failures += 1;
    this.retryAt = this.now() + 60_000;
    this.emit(status, extra);
    try { await this.candidate?.close(); this.candidate = undefined; }
    catch { this.failures = 2; this.emit('close-error'); }
  }
  async close(): Promise<void> {
    this.stopped = true;
    try { await this.candidate?.close(); } catch { this.emit('close-error'); }
    await this.work;
    try { await this.candidate?.close(); } catch { this.emit('close-error'); }
    this.candidate = undefined;
    this.snapshot = undefined;
  }
}

/** Sum only original routing metadata, not projection front matter or raw text in logs. */
function metadataBytes(skills: readonly Skill[]): number {
  return skills.reduce((n, skill) => n + Buffer.byteLength(`${skill.name}. ${skill.description}. ${skill.whenToUse}`, 'utf8'), 0);
}
function reason(error: unknown, fallback: string): string {
  const allowed = ['invalidprojection', 'model-unavailable', 'mapping', 'stale', 'init-timeout', 'query-timeout'];
  return error instanceof Error && allowed.includes(error.message) ? error.message : fallback;
}
