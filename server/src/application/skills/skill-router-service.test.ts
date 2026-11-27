import { describe, expect, it } from 'vitest';
import type { Skill } from '../../domain/skills/skill.js';
import type { Embedder } from '../ports/embedder.js';
import type { SkillVectorsRepo, StoredSkillVector } from '../ports/skill-vectors-repo.js';
import type { SkillsRepo } from '../ports/skills-repo.js';
import { SkillRouterService, type RoutedSkill } from './skill-router-service.js';

function skill(slug: string, name: string, whenToUse: string): Skill {
  return { slug, name, description: name, whenToUse, body: `body-${slug}`, source: 'builtin' };
}

const SKILLS: Skill[] = [
  skill('recipes', 'Recipes', 'when the user asks about food or cooking'),
  skill('git', 'Git', 'when the user asks about commits or branches'),
];

function repo(skills: Skill[]): SkillsRepo {
  return {
    all: () => skills,
    get: (slug) => skills.find((s) => s.slug === slug),
    write: () => skills[0]!,
    delete: () => true,
    setEnabled: () => true,
  };
}

/** Maps a phrase to a fixed vector so semantics are controllable. */
class StubEmbedder implements Embedder {
  readonly dimension = 2;
  /** Every batch it was asked to embed, so a test can see what was recomputed. */
  readonly batches: string[][] = [];
  countCalls = (): number => this.batches.length;
  constructor(private readonly map: (text: string) => number[]) {}
  embed(texts: string[]): Promise<Float32Array[]> {
    this.batches.push(texts);
    return Promise.resolve(texts.map((t) => Float32Array.from(this.map(t))));
  }
}

/** An in-memory {@link SkillVectorsRepo}, standing in for the SQLite table. */
class FakeVectors implements SkillVectorsRepo {
  readonly rows = new Map<string, StoredSkillVector>();
  all = (): StoredSkillVector[] => [...this.rows.values()];
  save = (slug: string, signature: string, vector: Float32Array): void => {
    this.rows.set(slug, { slug, signature, vector });
  };
  keepOnly = (slugs: readonly string[]): void => {
    const keep = new Set(slugs);
    for (const slug of [...this.rows.keys()]) if (!keep.has(slug)) this.rows.delete(slug);
  };
}

describe('SkillRouterService', () => {

  it('routes lexically without an embedder', async () => {
    const service = new SkillRouterService({ skills: repo(SKILLS) });
    expect(await service.route('what git branches exist?')).toEqual(['body-git']);
  });

  it('routes by meaning when a request shares no words with the skill', async () => {
    // "recipes" skill vector aligns with a cooking query that shares no tokens.
    const embedder = new StubEmbedder((text) =>
      /cook|dinner|food|recipe/.test(text) ? [1, 0] : [0, 1],
    );
    const service = new SkillRouterService({ skills: repo(SKILLS), embedder });

    const bodies = await service.route('make dinner tonight');
    expect(bodies).toContain('body-recipes');
  });

  it('reports every selection so the caller can log it', async () => {
    const seen: RoutedSkill[][] = [];
    const service = new SkillRouterService({
      skills: repo(SKILLS),
      onRoute: (selection) => seen.push(selection),
    });
    await service.route('what git branches exist?');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.map((entry) => entry.slug)).toEqual(['git']);
    expect(seen[0]?.[0]?.score).toBeGreaterThan(0);
    // The lexical component travels with it: the bar is set on that scale.
    expect(seen[0]?.[0]?.lexical).toBeGreaterThan(0);
  });

  it('keeps a pinned skill away from the per-turn selection', async () => {
    const pinned = SKILLS.map((entry) =>
      entry.slug === 'git' ? { ...entry, pinned: true } : entry,
    );
    const service = new SkillRouterService({ skills: repo(pinned) });
    expect(await service.route('what git branches exist?')).toEqual([]);
  });

  it('counts a use for every skill it puts in front of the model', async () => {
    const recorded: { slugs: string[]; at: string }[] = [];
    const service = new SkillRouterService({
      skills: repo(SKILLS),
      usage: {
        record: (slugs, at) => recorded.push({ slugs: [...slugs], at }),
        all: () => [],
      },
      clock: { now: () => Date.UTC(2026, 7, 7, 18) },
    });

    await service.route('what git branches exist?');
    expect(recorded).toEqual([{ slugs: ['git'], at: '2026-08-07T18:00:00.000Z' }]);
  });

  it('counts nothing for a turn that routed nothing', async () => {
    const recorded: string[][] = [];
    const service = new SkillRouterService({
      skills: repo(SKILLS),
      usage: { record: (slugs) => recorded.push([...slugs]), all: () => [] },
    });

    await service.route('what is the weather like today?');
    expect(recorded).toEqual([]);
  });

  it('caches skill vectors across calls', async () => {
    const embedder = new StubEmbedder(() => [1, 0]);
    const service = new SkillRouterService({ skills: repo(SKILLS), embedder });

    await service.route('first');
    const afterFirst = embedder.countCalls();
    await service.route('second');
    // The second call embeds only the message, not the skills again.
    expect(embedder.countCalls()).toBe(afterFirst + 1);
  });

  it('persists the vectors, so a restart does not re-embed the vault', async () => {
    const vectors = new FakeVectors();
    const first = new SkillRouterService({
      skills: repo(SKILLS),
      embedder: new StubEmbedder(() => [1, 0]),
      vectors,
    });
    await first.route('first');
    expect(vectors.all().map((row) => row.slug).sort()).toEqual(['git', 'recipes']);

    // A new process, same store: only the message is embedded.
    const embedder = new StubEmbedder(() => [1, 0]);
    const restarted = new SkillRouterService({ skills: repo(SKILLS), embedder, vectors });
    await restarted.route('second');
    expect(embedder.countCalls()).toBe(1);
  });

  it('re-embeds only the skill whose routing text changed', async () => {
    const vectors = new FakeVectors();
    await new SkillRouterService({
      skills: repo(SKILLS),
      embedder: new StubEmbedder(() => [1, 0]),
      vectors,
    }).route('first');

    const edited = SKILLS.map((entry) =>
      entry.slug === 'git' ? { ...entry, description: 'Now about tags' } : entry,
    );
    const embedder = new StubEmbedder(() => [1, 0]);
    await new SkillRouterService({ skills: repo(edited), embedder, vectors }).route('second');

    // One passage batch, holding git alone; recipes came off the disk.
    const passages = embedder.batches.filter((batch) =>
      batch.some((text) => text.includes('when the user')),
    );
    expect(passages).toHaveLength(1);
    expect(passages[0]).toHaveLength(1);
    expect(passages[0]?.[0]).toContain('Now about tags');
  });

  it('discards stored vectors from a different embedding model', async () => {
    const vectors = new FakeVectors();
    vectors.save('recipes', 'stale', Float32Array.from([1, 0, 0, 0])); // four dimensions
    vectors.save('gone', 'stale', Float32Array.from([1, 0])); // a skill since deleted

    const embedder = new StubEmbedder(() => [1, 0]); // dimension 2
    await new SkillRouterService({ skills: repo(SKILLS), embedder, vectors }).route('first');

    expect(vectors.rows.has('gone')).toBe(false);
    expect(vectors.rows.get('recipes')?.vector.length).toBe(2);
  });

  it('never routes a skill the user disabled', async () => {
    const disabled = SKILLS.map((entry) =>
      entry.slug === 'git' ? { ...entry, enabled: false as const } : entry,
    );
    const service = new SkillRouterService({ skills: repo(disabled) });
    expect(await service.route('what git branches exist?')).toEqual([]);
  });
});


it('retains archived vectors across cold starts without routing archived skills', async () => {
  const archived = skill('retired', 'Retired cooking recipes', 'when cooking food');
  const vectors = new FakeVectors();
  const embedder = new StubEmbedder(() => [1, 0]);
  const deps = { skills: repo(SKILLS), archive: { archived: () => [archived] }, vectors, embedder };
  await new SkillRouterService(deps).route('cooking');
  expect(vectors.rows.has('retired')).toBe(true);
  const result = await new SkillRouterService(deps).route('cooking');
  expect(vectors.rows.has('retired')).toBe(true);
  expect(result).not.toContain(archived.body);
});

describe('SkillRouterService with an active selector', () => {
  const usage = () => {
    const recorded: string[][] = [];
    return { recorded, repo: { record: (slugs: readonly string[]) => { recorded.push([...slugs]); }, all: () => [] } };
  };

  it('injects what the selector chose and counts exactly those uses', async () => {
    const counted = usage();
    const routed: RoutedSkill[][] = [];
    const service = new SkillRouterService({
      skills: repo(SKILLS),
      usage: counted.repo,
      onRoute: (selection) => routed.push(selection),
      selector: { select: () => Promise.resolve([SKILLS[0]!]) },
    });
    // The shared router would have picked git for this message; the selector decides.
    expect(await service.route('what git branches exist?')).toEqual(['body-recipes']);
    expect(counted.recorded).toEqual([['recipes']]);
    expect(routed).toEqual([]); // The shared selection never ran, so it reported nothing.
  });

  it('accepts an empty selection without falling back or counting anything', async () => {
    const counted = usage();
    const service = new SkillRouterService({ skills: repo(SKILLS), usage: counted.repo, selector: { select: () => Promise.resolve([]) } });
    expect(await service.route('what git branches exist?')).toEqual([]);
    expect(counted.recorded).toEqual([]);
  });

  it('routes with the shared router when the selector hands the turn back or throws', async () => {
    for (const select of [() => Promise.resolve(undefined), () => Promise.reject(new Error('down')), () => { throw new Error('down'); }]) {
      const counted = usage();
      const service = new SkillRouterService({ skills: repo(SKILLS), usage: counted.repo, selector: { select } });
      expect(await service.route('what git branches exist?')).toEqual(['body-git']);
      expect(counted.recorded).toEqual([['git']]);
    }
  });

  it('keeps the vector index current without embedding the message', async () => {
    const embedder = new StubEmbedder(() => [1, 0]);
    const vectors = new FakeVectors();
    const service = new SkillRouterService({ skills: repo(SKILLS), embedder, vectors, selector: { select: () => Promise.resolve([SKILLS[1]!]) } });
    expect(await service.route('what git branches exist?')).toEqual(['body-git']);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect([...vectors.rows.keys()].sort()).toEqual(['git', 'recipes']);
    // One passage batch for the vault; no query embedding, because nothing was ranked here.
    expect(embedder.batches).toHaveLength(1);
    expect(embedder.batches[0]).toHaveLength(2);
  });
});

describe('SkillRouterService.select', () => {
  it('returns the skills themselves and counts nothing, with either router', async () => {
    const recorded: string[][] = [];
    const usage = { record: (slugs: readonly string[]) => { recorded.push([...slugs]); }, all: () => [] };
    const shared = new SkillRouterService({ skills: repo(SKILLS), usage });
    expect(await shared.select('what git branches exist?')).toEqual([SKILLS[1]]);
    const active = new SkillRouterService({ skills: repo(SKILLS), usage, selector: { select: () => Promise.resolve([SKILLS[0]!]) } });
    expect(await active.select('what git branches exist?')).toEqual([SKILLS[0]]);
    expect(recorded).toEqual([]);
    // The older contract still counts, for the tools that depend on it.
    await shared.route('what git branches exist?');
    expect(recorded).toEqual([['git']]);
  });

  it('reads the message together with what the owner said before it', async () => {
    const asked: string[] = [];
    const service = new SkillRouterService({ skills: repo(SKILLS), selector: { select: (message) => { asked.push(message); return Promise.resolve([]); } } });
    await service.select('e agora?', ['mostre os branches do git', 'bom dia']);
    expect(asked).toEqual(['e agora?\nmostre os branches do git\nbom dia']);
    // The shared router sees the same text when the selector hands the turn back.
    const fallback = new SkillRouterService({ skills: repo(SKILLS), selector: { select: () => Promise.resolve(undefined) } });
    expect(await fallback.select('e agora?', ['what git branches exist?'])).toEqual([SKILLS[1]]);
  });
});
