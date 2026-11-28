import { describe, expect, it, vi } from 'vitest';
import type { ShadowCandidate, ShadowSnapshot } from '../ports/skill-shadow.js';
import { RouterEmbedder } from './router-embedder.js';

const unit = (seed: number): number[] => { const vector = new Array<number>(128).fill(0); vector[seed % 128] = 1; return vector; };

function setup(overrides: Partial<ShadowCandidate> = {}) {
  const routers: { initialize: ReturnType<typeof vi.fn>; embed: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  let active = 0; let peak = 0;
  const embedder = new RouterEmbedder({
    source: { revision: () => 'r1', snapshot: (): ShadowSnapshot => ({ revision: 'r1', skills: [] }) },
    create: () => {
      const router = {
        initialize: vi.fn(async () => { peak = Math.max(peak, ++active); }),
        query: vi.fn(async () => ({ slugs: [], warnings: 0 })),
        embed: vi.fn(async (texts: readonly string[]) => texts.map((text) => unit(text.length))),
        close: vi.fn(async () => { active -= 1; }),
        ...overrides,
      };
      routers.push(router as never);
      return router as ShadowCandidate;
    },
  });
  return { embedder, routers, peak: () => peak };
}

describe('RouterEmbedder', () => {
  it('returns one 128-number vector per text, in order, from a router it starts and closes', async () => {
    const s = setup();
    const vectors = await s.embedder.embed(['a', 'bbb'], 'passage');
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toBeInstanceOf(Float32Array);
    expect([vectors[0]![1], vectors[1]![3]]).toEqual([1, 1]);
    expect(s.embedder.dimension).toBe(128);
    expect(s.routers).toHaveLength(1);
    expect(s.routers[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('starts nothing for no texts', async () => {
    const s = setup();
    expect(await s.embedder.embed([], 'query')).toEqual([]);
    expect(s.routers).toHaveLength(0);
  });

  it('bounds each text, keeps an empty one in its place and splits a large request', async () => {
    const s = setup();
    const vectors = await s.embedder.embed(['x'.repeat(20_000), '  ', ...Array.from({ length: 250 }, () => 'y')], 'passage');
    expect(vectors).toHaveLength(252);
    const calls = s.routers[0]!.embed.mock.calls.map((call) => call[0] as string[]);
    expect(calls.map((batch) => batch.length)).toEqual([200, 52]);
    expect(calls[0]![0]).toHaveLength(8_000);
    expect(calls[0]![1]).toBe('-');
  });

  it('runs one router at a time, and a failed call does not block the next', async () => {
    const s = setup();
    await Promise.all([s.embedder.embed(['a'], 'passage'), s.embedder.embed(['b'], 'passage'), s.embedder.embed(['c'], 'passage')]);
    expect(s.peak()).toBe(1);
    const failing = setup({ embed: vi.fn(async () => { throw new Error('model-unavailable'); }) });
    await expect(failing.embedder.embed(['a'], 'passage')).rejects.toThrow('model-unavailable');
    expect(failing.routers[0]!.close).toHaveBeenCalledTimes(1);
    await expect(failing.embedder.embed(['b'], 'passage')).rejects.toThrow('model-unavailable');
    expect(failing.routers).toHaveLength(2);
  });

  it('refuses vectors of another size or count', async () => {
    await expect(setup({ embed: vi.fn(async () => [[1, 0, 0]]) }).embedder.embed(['a'], 'passage')).rejects.toThrow('dimension');
    await expect(setup({ embed: vi.fn(async () => []) }).embedder.embed(['a'], 'passage')).rejects.toThrow('count');
  });
});
