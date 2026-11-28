import { describe, expect, it } from 'vitest';
import type { Skill } from '../../domain/skills/skill.js';
import type { Embedder } from '../ports/embedder.js';
import type { SkillVectorsRepo, StoredSkillVector } from '../ports/skill-vectors-repo.js';
import type { SkillsRepo } from '../ports/skills-repo.js';
import { SkillRouterService } from './skill-router-service.js';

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

describe('SkillRouterService.select', () => {
  it('returns what the router chose, in its order', async () => {
    const service = new SkillRouterService({ skills: repo(SKILLS), selector: { select: () => Promise.resolve([SKILLS[1]!, SKILLS[0]!]) } });
    expect(await service.select('what git branches exist?')).toEqual([SKILLS[1], SKILLS[0]]);
  });

  it('hands the router the message, what the owner said before it and what names the subject', async () => {
    const asked: unknown[] = [];
    const service = new SkillRouterService({ skills: repo(SKILLS), selector: { select: (query) => { asked.push(query); return Promise.resolve([]); } } });
    await service.select('e agora?', ['mostre os branches do git', 'bom dia'], ['Branches do repositório']);
    expect(asked).toEqual([{ message: 'e agora?', history: ['mostre os branches do git', 'bom dia'], related: ['Branches do repositório'] }]);
  });

  it('announces nothing when the router cannot answer, rather than guessing another way', async () => {
    for (const select of [() => Promise.resolve(undefined), () => Promise.reject(new Error('down')), () => { throw new Error('down'); }]) {
      const service = new SkillRouterService({ skills: repo(SKILLS), selector: { select } });
      // The message names a skill outright; there is still no second selection to fall back to.
      expect(await service.select('what git branches exist?')).toEqual([]);
    }
  });

  it('selects nothing without a router at all', async () => {
    expect(await new SkillRouterService({ skills: repo(SKILLS) }).select('what git branches exist?')).toEqual([]);
  });

  it('keeps the vector index current without embedding the message', async () => {
    const embedder = new StubEmbedder(() => [1, 0]);
    const vectors = new FakeVectors();
    const service = new SkillRouterService({ skills: repo(SKILLS), embedder, vectors, selector: { select: () => Promise.resolve([SKILLS[1]!]) } });
    expect(await service.select('what git branches exist?')).toEqual([SKILLS[1]]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect([...vectors.rows.keys()].sort()).toEqual(['git', 'recipes']);
    // One passage batch for the vault; no query embedding, because nothing is ranked here.
    expect(embedder.batches).toHaveLength(1);
    expect(embedder.batches[0]).toHaveLength(2);
  });
});

describe('SkillRouterService.indexVault', () => {
  it('does nothing without an embedder', async () => {
    const vectors = new FakeVectors();
    await new SkillRouterService({ skills: repo(SKILLS), vectors }).indexVault();
    expect(vectors.all()).toEqual([]);
  });

  it('caches skill vectors across calls', async () => {
    const embedder = new StubEmbedder(() => [1, 0]);
    const service = new SkillRouterService({ skills: repo(SKILLS), embedder });
    await service.indexVault();
    await service.indexVault();
    expect(embedder.countCalls()).toBe(1);
  });

  it('persists the vectors, so a restart does not re-embed the vault', async () => {
    const vectors = new FakeVectors();
    await new SkillRouterService({ skills: repo(SKILLS), embedder: new StubEmbedder(() => [1, 0]), vectors }).indexVault();
    expect(vectors.all().map((row) => row.slug).sort()).toEqual(['git', 'recipes']);

    // A new process, same store: nothing is embedded.
    const embedder = new StubEmbedder(() => [1, 0]);
    await new SkillRouterService({ skills: repo(SKILLS), embedder, vectors }).indexVault();
    expect(embedder.countCalls()).toBe(0);
  });

  it('re-embeds only the skill whose routing text changed', async () => {
    const vectors = new FakeVectors();
    await new SkillRouterService({ skills: repo(SKILLS), embedder: new StubEmbedder(() => [1, 0]), vectors }).indexVault();

    const edited = SKILLS.map((entry) => (entry.slug === 'git' ? { ...entry, description: 'Now about tags' } : entry));
    const embedder = new StubEmbedder(() => [1, 0]);
    await new SkillRouterService({ skills: repo(edited), embedder, vectors }).indexVault();

    // One passage batch, holding git alone; recipes came off the disk.
    expect(embedder.batches).toHaveLength(1);
    expect(embedder.batches[0]).toHaveLength(1);
    expect(embedder.batches[0]?.[0]).toContain('Now about tags');
  });

  it('discards stored vectors from a different embedding model', async () => {
    const vectors = new FakeVectors();
    vectors.save('recipes', 'stale', Float32Array.from([1, 0, 0, 0])); // four dimensions
    vectors.save('gone', 'stale', Float32Array.from([1, 0])); // a skill since deleted

    await new SkillRouterService({ skills: repo(SKILLS), embedder: new StubEmbedder(() => [1, 0]), vectors }).indexVault();

    expect(vectors.rows.has('gone')).toBe(false);
    expect(vectors.rows.get('recipes')?.vector.length).toBe(2);
  });

  it('indexes pinned, disabled and archived skills too, for the distiller to dedup against', async () => {
    const vault = [SKILLS[0]!, { ...SKILLS[1]!, pinned: true }, { ...skill('off', 'Off', 'never'), enabled: false as const }];
    const archived = skill('retired', 'Retired cooking recipes', 'when cooking food');
    const vectors = new FakeVectors();
    const deps = { skills: repo(vault), archive: { archived: () => [archived] }, vectors, embedder: new StubEmbedder(() => [1, 0]) };
    await new SkillRouterService(deps).indexVault();
    expect([...vectors.rows.keys()].sort()).toEqual(['git', 'off', 'recipes', 'retired']);
    // A cold start keeps the archived vector rather than collecting it as a stranger.
    await new SkillRouterService(deps).indexVault();
    expect(vectors.rows.has('retired')).toBe(true);
  });
});
