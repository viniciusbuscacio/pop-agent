import type { Embedder, EmbeddingKind } from '../ports/embedder.js';
import type { ShadowCandidate, ShadowSource } from '../ports/skill-shadow.js';

/**
 * Text vectors from the Skill Router's own model, for recognising a skill that
 * already exists (docs/specs/Spec-Pop-Skills-and-Tools.md).
 *
 * Duplicate detection used to compare skills with the E5 model while the
 * router chose them with static128: two models with two ideas of what is
 * similar, so a skill could be "new" to one and "the same" to the other. One
 * model answers both questions now. E5 remains for semantic memory only.
 *
 * Each call starts a router process of its own and closes it: the distiller
 * asks a few times every ten minutes, and the live router must stay free for
 * chat. Calls are serialized, since they share one private directory.
 */
export interface RouterEmbedderDeps {
  source: ShadowSource;
  /** A fresh, unstarted router with its own private directory. */
  create: () => ShadowCandidate;
}

/** The static128 model's vector length. */
export const ROUTER_EMBEDDING_DIMENSION = 128;
const MAX_TEXT_CHARS = 8_000;
const BATCH = 200;

export class RouterEmbedder implements Embedder {
  readonly dimension = ROUTER_EMBEDDING_DIMENSION;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: RouterEmbedderDeps) {}

  /** The model has no query/passage distinction; `kind` is accepted for the port. */
  embed(texts: string[], _kind: EmbeddingKind): Promise<Float32Array[]> {
    if (texts.length === 0) return Promise.resolve([]);
    const next = this.tail.then(() => this.run(texts));
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async run(texts: string[]): Promise<Float32Array[]> {
    const router = this.deps.create();
    try {
      await router.initialize(this.deps.source.snapshot());
      const vectors: Float32Array[] = [];
      for (let start = 0; start < texts.length; start += BATCH) {
        // An empty text has no direction; a space-free placeholder keeps positions aligned.
        const batch = texts.slice(start, start + BATCH).map((text) => (text.trim().length === 0 ? '-' : text.slice(0, MAX_TEXT_CHARS)));
        for (const vector of await router.embed(batch)) {
          if (vector.length !== this.dimension) throw new Error('dimension');
          vectors.push(Float32Array.from(vector));
        }
      }
      if (vectors.length !== texts.length) throw new Error('count');
      return vectors;
    } finally {
      try { await router.close(); } catch { /* The call is over either way. */ }
    }
  }
}
