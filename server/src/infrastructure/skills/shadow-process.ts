import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { CandidatePolicy, ShadowCandidate, ShadowSnapshot } from '../../application/ports/skill-shadow.js';
import type { HybridCut } from '../../domain/skills/hybrid-cut.js';
import type { RoutingQuery } from '../../domain/skills/routing-query.js';

/** One isolated process, one request, no queue. Timeouts kill and await actual exit. */
export class ProcessShadowCandidate implements ShadowCandidate {
  private child: ChildProcess | undefined;
  private exited: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private pending: { id: number; resolve: (value: Response) => void; reject: (code?: string) => void; timer: NodeJS.Timeout } | undefined;
  private nextId = 0;
  private timeoutReason: string | undefined;
  constructor(private readonly options: { root: string; model: string; vault?: string; cut?: HybridCut; initMs?: number; queryMs?: number; workerUrl?: URL }) {}
  async initialize(snapshot: ShadowSnapshot): Promise<void> {
    if (this.child || this.closing) throw new Error('notready');
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const child = fork(fileURLToPath(this.options.workerUrl ?? new URL(`./shadow-worker.${extension}`, import.meta.url)), [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [...(extension === 'ts' ? ['--import', 'tsx'] : []), '--max-old-space-size=256'],
      env: { NODE_ENV: 'production', PATH: process.env['PATH'] ?? '', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' },
    });
    this.child = child;
    this.exited = new Promise<void>((resolve) => {
      child.once('exit', () => { this.rejectPending(); resolve(); });
      child.once('error', () => { this.rejectPending(); if (!child.pid) resolve(); });
    });
    child.on('message', (value: Response) => {
      if (this.closing || !this.pending || value?.id !== this.pending.id) return;
      const pending = this.pending;
      this.pending = undefined;
      clearTimeout(pending.timer);
      if (value.ok) pending.resolve(value); else pending.reject(['invalidprojection', 'model-unavailable', 'mapping'].includes(value.code ?? '') ? value.code : undefined);
    });
    await this.request({ type: 'init', root: this.options.root, model: this.options.model, vault: this.options.vault, cut: this.options.cut, snapshot }, this.options.initMs ?? 60_000, 'init-timeout');
  }
  async query(query: RoutingQuery, k: number, policy: CandidatePolicy = { type: 'top-k' }): Promise<{ slugs: string[]; warnings: number }> {
    const result = await this.request({ type: 'query', prompt: query.message, history: query.history, related: query.related, k, policy }, this.options.queryMs ?? 15_000, 'query-timeout');
    if (!Array.isArray(result.slugs) || result.slugs.some((slug) => typeof slug !== 'string') || typeof result.warnings !== 'number' || !Number.isSafeInteger(result.warnings) || result.warnings < 0 || result.slugs.length > k) throw new Error('mapping');
    return { slugs: result.slugs, warnings: result.warnings };
  }
  async embed(texts: readonly string[]): Promise<number[][]> {
    const result = await this.request({ type: 'embed', texts }, this.options.queryMs ?? 15_000, 'query-timeout');
    const vectors = result.vectors;
    if (!Array.isArray(vectors) || vectors.length !== texts.length || vectors.some((vector) => !Array.isArray(vector) || vector.length === 0 || vector.some((value) => typeof value !== 'number' || !Number.isFinite(value)))) throw new Error('mapping');
    return vectors;
  }
  private request(payload: object, timeout: number, timeoutReason: string): Promise<Response> {
    if (this.pending || !this.child?.connected || this.closing) return Promise.reject(new Error('notready'));
    return new Promise<Response>((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        // Rejection is not cancellation. Keep CPU-bound work owned until actual exit.
        this.timeoutReason = timeoutReason;
        void this.close().catch(() => undefined);
      }, timeout);
      this.pending = { id, resolve, reject: (code) => reject(new Error(code ?? 'candidate-unavailable')), timer };
      this.child!.send({ ...payload, id }, (error) => { if (error) this.rejectPending(); });
    });
  }
  private rejectPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.reject(this.timeoutReason);
    this.pending = undefined;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const child = this.child;
    if (!child) return Promise.resolve();
    this.closing = (async () => {
      // Graceful disposal only while idle; occupied native work is killed, not abandoned.
      try {
        if (!this.pending && child.connected) child.send({ id: ++this.nextId, type: 'close' }, () => undefined);
        else child.kill('SIGKILL');
      } catch { child.kill('SIGKILL'); }
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
      let deadline: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.exited, new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => { this.rejectPending(); reject(new Error('teardown-timeout')); }, 5000);
        })]);
        this.child = undefined;
        this.rejectPending();
      } finally { clearTimeout(timer); clearTimeout(deadline); }
    })();
    return this.closing;
  }
}
interface Response { id: number; ok: boolean; slugs?: string[]; warnings?: number; vectors?: number[][]; code?: string }
