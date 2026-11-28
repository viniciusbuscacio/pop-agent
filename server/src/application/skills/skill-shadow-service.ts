import { randomUUID } from 'node:crypto';
import { DEFAULT_HYBRID_CUT, type HybridCut } from '../../domain/skills/hybrid-cut.js';
import type { RoutingQuery } from '../../domain/skills/routing-query.js';
import type { Skill } from '../../domain/skills/skill.js';
import type { SkillRouteSelector, ShadowCandidate, ShadowDiagnostic, ShadowIdentity, ShadowSnapshot, ShadowSource } from '../ports/skill-shadow.js';

/**
 * How long a chat turn waits for the candidate in active mode before the
 * shared router takes the turn. A query is a few milliseconds; this is the
 * ceiling for a stalled child, not a budget anyone expects to spend.
 */
export const ACTIVE_WAIT_MS = 2_000;

/**
 * The Skill Router: one owner of the child process that runs the vendored
 * skill-router library, and the only source of the skills a turn announces.
 * Every way it can fail to answer -- not ready, busy, a vault that changed
 * under it, a warning, a bad mapping, an error, a stall -- ends the same way:
 * the turn announces nothing. There is no second router behind it.
 */
export class SkillShadowService implements SkillRouteSelector {
  private candidate: ShadowCandidate | undefined;
  private snapshot: ShadowSnapshot | undefined;
  private busy = false;
  private stopped = false;
  private failures = 0;
  private retryAt = 0;
  /** A child whose exit could not be confirmed is never replaced: two may not run at once. */
  private disabled = false;
  private work: Promise<void> = Promise.resolve();
  constructor(private readonly deps: {
    source: ShadowSource; create: () => ShadowCandidate; k: number; identity: ShadowIdentity;
    diagnostic: (event: ShadowDiagnostic) => void | Promise<void>;
    now?: () => number;
    waitMs?: number;
    cut?: HybridCut;
  }) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private cut(): HybridCut { return this.deps.cut ?? DEFAULT_HYBRID_CUT; }
  private emit(status: string, extra: Partial<ShadowDiagnostic> = {}): void {
    const event: ShadowDiagnostic = { ...this.deps.identity, mode: 'active', k: this.deps.k, timestamp: new Date(this.now()).toISOString(), eventId: randomUUID(), status, ...(status === 'ready' || status === 'routed' ? {} : { reason: status }), cut: this.cut(), ...extra };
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
    if (this.stopped || this.disabled || this.busy || this.now() < this.retryAt) return;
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
        this.failures = 0;
        this.emit('ready', { revision: snapshot.revision, eligible: snapshot.skills.length, eligibleMetadataBytes: metadataBytes(snapshot.skills), initMs: this.now() - at });
      } catch (error) { await this.fail(reason(error, 'init-error')); }
      finally { this.busy = false; }
    }).catch(() => { this.busy = false; this.emit('error'); });
  }
  /**
   * The skills to announce for this message, or `undefined` when the router
   * cannot answer this turn. Chat awaits this, so every wait is bounded and a
   * late answer is discarded rather than announced.
   *
   * A router that is starting, or answering another conversation, is waited
   * for: a query takes milliseconds and a start about a second, and without a
   * second router behind this one, not waiting would mean a turn with no
   * skills for no reason. The child stays owned until it actually finishes.
   */
  async select(query: RoutingQuery): Promise<Skill[] | undefined> {
    if (this.stopped) return undefined;
    const stale = this.snapshot !== undefined && this.capture() !== this.snapshot.revision;
    if (!this.busy && (stale || !this.snapshot || !this.candidate)) this.initialize();
    if (this.busy) await this.settled();
    return this.answer(query);
  }
  /** Resolves when the work in flight ends or the wait bound passes, whichever is first. */
  private settled(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.deps.waitMs ?? ACTIVE_WAIT_MS); });
    return Promise.race([this.work, bound]).finally(() => clearTimeout(timer));
  }
  private answer(query: RoutingQuery): Promise<Skill[] | undefined> {
    const comparisonId = randomUUID();
    const emit = (status: string, extra: Partial<ShadowDiagnostic> = {}): void => this.emit(status, { comparisonId, ...extra });
    const none = (status: string): Promise<undefined> => { emit(status, { fallback: 'none' }); return Promise.resolve(undefined); };
    if (this.stopped) return Promise.resolve(undefined);
    if (this.busy) return none('busy');
    if (!this.snapshot || !this.candidate) { const turn = none('notready'); this.initialize(); return turn; }
    const snapshot = this.snapshot;
    if (this.capture() !== snapshot.revision) { const turn = none('stale'); this.initialize(); return turn; }
    if (query.message.length + query.history.reduce((n, text) => n + text.length, 0) + query.related.reduce((n, text) => n + text.length, 0) > 32_768) return none('input-limit');
    this.busy = true;
    const candidate = this.candidate;
    const at = this.now();
    // Once chat has stopped waiting, whatever the child answers was not announced:
    // it is neither returned nor reported as routed.
    let abandoned = false;
    const fallback = (): Partial<ShadowDiagnostic> => (abandoned ? {} : { fallback: 'none' });
    const work = (async (): Promise<Skill[] | undefined> => {
      let refresh = false;
      try {
        const result = await candidate.query(query, this.deps.k, { type: 'hybrid', cut: this.cut() });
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
          historyCount: query.history.length, relatedCount: query.related.length,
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
        emit('wait-timeout', { revision: snapshot.revision, fallback: 'none' });
        abandoned = true;
        resolve(undefined);
      }, this.deps.waitMs ?? ACTIVE_WAIT_MS);
    });
    return Promise.race([work, waited]).finally(() => clearTimeout(timer));
  }
  /**
   * A failure costs the turn and starts a cooldown; it does not end the
   * router. With nothing behind this one, a breaker that stayed open until
   * restart would leave the owner without skills over one bad start. The
   * cooldown doubles from a minute to five, and a good start resets it.
   */
  private async fail(status: string, extra: Partial<ShadowDiagnostic> = {}): Promise<void> {
    this.snapshot = undefined;
    this.failures += 1;
    this.retryAt = this.now() + Math.min(60_000 * 2 ** (this.failures - 1), 300_000);
    this.emit(status, extra);
    try { await this.candidate?.close(); this.candidate = undefined; }
    catch { this.disabled = true; this.emit('close-error'); }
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
