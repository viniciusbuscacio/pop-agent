import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Skill } from '../../domain/skills/skill.js';
import { project, prepareProjection } from './shadow-projection.js';
import { SHADOW_MODEL_DIRECTORY } from './shadow-identity.js';
import { BUNDLED_MODEL, routerConfig } from './shadow-config.js';
import { ProcessShadowCandidate } from './shadow-process.js';
import { SkillsVault } from './skills-vault.js';
import { VaultShadowSource } from './shadow-source.js';
import { OwnerTriggers } from './owner-triggers.js';

const dirs: string[] = [];
function temp() { const root = mkdtempSync(join(tmpdir(), 'pop-shadow-test-')); dirs.push(root); return root; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const skill: Skill = { slug: 'hello--world-', name: 'Original Name 日本', description: 'description\nnew line', whenToUse: 'whenToUse unique', body: 'BODY ONLY\n', source: 'auto' };
const snapshot = { revision: 'a'.repeat(64), skills: [skill] };
const q = (message: string, history: string[] = [], related: string[] = []) => ({ message, history, related });
function model(root: string) {
  const path = join(root, 'model');
  const revision = join(path, SHADOW_MODEL_DIRECTORY);
  mkdirSync(revision, { recursive: true });
  for (const file of ['tokenizer.json', 'table.i8', 'scales.f32']) writeFileSync(join(revision, file), 'synthetic');
  return path;
}

describe('shadow projection and configuration', () => {
  it('needs nothing from the operator: the bundled model and the calibrated cut', () => {
    const checkout = temp();
    // No bundle in this tree: the router stays off rather than guessing a path.
    expect(routerConfig(checkout)).toBeUndefined();
    const bundle = join(checkout, BUNDLED_MODEL, SHADOW_MODEL_DIRECTORY);
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'table.i8'), 'synthetic');
    expect(routerConfig(checkout)).toEqual({ limit: 20, cut: { keywordStrong: 3, keywordMin: 3, semanticZ: 0, semanticAlone: { similarity: 0.15, z: 1 } }, model: join(checkout, BUNDLED_MODEL) });
  });

  it('ships the model this build was verified against', () => {
    const config = routerConfig(join(import.meta.dirname, '../../../..'));
    expect(config).toBeDefined();
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../vendor/skill-router-manifest.json'), 'utf8')) as { model: { artifacts: Record<string, { bytes: number; sha256: string }> } };
    for (const [file, expected] of Object.entries(manifest.model.artifacts)) {
      const bytes = readFileSync(join(config!.model, SHADOW_MODEL_DIRECTORY, file));
      expect(bytes.length, file).toBe(expected.bytes);
      expect(createHash('sha256').update(bytes).digest('hex'), file).toBe(expected.sha256);
    }
    for (const notice of ['THIRD_PARTY_NOTICES.md', 'Apache-2.0.txt']) expect(readFileSync(join(config!.model, notice), 'utf8').length).toBeGreaterThan(1_000);
  });

  it('retains original name, description, whenToUse, source and body with stable safe mapping', () => {
    const entry = project(snapshot)[0]!;
    expect(entry.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(entry.slug).toBe(skill.slug);
    expect(entry.content).toContain(JSON.stringify(`${skill.name}. ${skill.description}. ${skill.whenToUse}`));
    expect(entry.content).toContain('pop-source: "auto"');
    expect(entry.content.endsWith(skill.body)).toBe(true);
    expect(project({ ...snapshot, revision: 'b'.repeat(64) })[0]?.name).toBe(entry.name);
    expect(() => project({ ...snapshot, skills: [{ ...skill, whenToUse: 'a'.repeat(1024) }] })).toThrow('invalidprojection');
    expect(() => project({ ...snapshot, skills: [{ ...skill, pinned: true }] })).toThrow();
    expect(() => project({ ...snapshot, skills: [{ ...skill, enabled: false }] })).toThrow();
  });
  it('writes private atomic versioned projections, bounded retention and reusable cache', async () => {
    const root = temp(); const cache = model(root); const privateRoot = join(root, 'shadow');
    const first = await prepareProjection(privateRoot, cache, snapshot);
    expect(first.mapping.get(project(snapshot)[0]!.name)).toBe(skill.slug);
    const cacheFile = `${createHash('sha256').update(first.directory).digest('hex')}.json`;
    writeFileSync(join(first.cache, cacheFile), 'cached', { mode: 0o600 });
    await prepareProjection(privateRoot, cache, snapshot);
    expect(readFileSync(join(first.cache, cacheFile), 'utf8')).toBe('cached');
    await prepareProjection(privateRoot, cache, { ...snapshot, revision: 'b'.repeat(64) });
    expect(readdirSync(privateRoot).sort()).toEqual([`revision-${'b'.repeat(64)}`, 'vectors']);
    expect(readdirSync(first.cache)).toEqual([]);
  });
  it('rejects symlink roots/model/cache children and permissive private root', async () => {
    const root = temp(); const cache = model(root);
    symlinkSync(cache, join(root, 'model-link'));
    await expect(prepareProjection(join(root, 'shadow'), join(root, 'model-link'), snapshot)).rejects.toThrow();
    mkdirSync(join(root, 'bad')); chmodSync(join(root, 'bad'), 0o755);
    await expect(prepareProjection(join(root, 'bad'), cache, snapshot)).rejects.toThrow();
    const projection = await prepareProjection(join(root, 'shadow'), cache, snapshot);
    symlinkSync(join(cache, 'sentence-transformers'), join(projection.cache, 'escape'));
    await expect(prepareProjection(join(root, 'shadow'), cache, snapshot)).rejects.toThrow();
  });
  it('detects disk edits/deletion and filters pinned, disabled and archived source entries', () => {
    const root = temp(); writeFileSync(join(root, 'skill.md'), 'one');
    let active = [skill, { ...skill, slug: 'pinned', pinned: true }, { ...skill, slug: 'disabled', enabled: false }];
    const repo = { all: () => active, get: () => skill, write: () => skill, delete: () => false, setEnabled: () => false };
    let mutation = 0;
    const source = new VaultShadowSource(root, repo, () => mutation);
    expect(source.snapshot().skills).toEqual([skill]);
    const initial = source.revision(); writeFileSync(join(root, 'skill.md'), 'edited');
    expect(source.revision()).not.toBe(initial);
    const edited = source.revision(); rmSync(join(root, 'skill.md')); active = []; mutation++;
    expect(source.revision()).not.toBe(edited); expect(source.snapshot().skills).toEqual([]);
    const beforeCommit = source.revision(); mutation++; expect(source.revision()).not.toBe(beforeCommit);
  });
  it('adds the owner\'s own-language triggers to built-ins only, as routing text, and reloads when they change', () => {
    const root = temp(); const dataSkills = join(root, 'skills'); mkdirSync(dataSkills, { recursive: true });
    const builtin: Skill = { slug: 'web-research', name: 'Web research', description: 'Research public information.', whenToUse: 'Look up facts online.', body: 'BODY', source: 'builtin' };
    const own: Skill = { slug: 'mine', name: 'Mine', description: 'd', whenToUse: 'w', body: 'B', source: 'user' };
    const repo = { all: () => [builtin, own], get: () => undefined, write: () => own, delete: () => false, setEnabled: () => false };
    const file = join(root, 'skill-triggers.json');
    const source = new VaultShadowSource(dataSkills, repo, () => 0, new OwnerTriggers(file));
    const before = source.revision();
    expect(source.snapshot().skills.map((entry) => entry.whenToUse)).toEqual(['Look up facts online.', 'w']);
    writeFileSync(file, JSON.stringify({ triggers: { 'web-research': 'pesquisar na internet, buscar preços', mine: 'ignorado' } }));
    expect(source.revision()).not.toBe(before);
    const skills = source.snapshot().skills;
    expect(skills[0]).toMatchObject({ whenToUse: 'Look up facts online. pesquisar na internet, buscar preços', body: 'BODY', description: 'Research public information.' });
    expect(skills[1]!.whenToUse).toBe('w'); // The owner edits their own skills in place.
  });
  it('tracks hidden legacy flat files and rejects their symlinks', () => {
    const root = temp();
    const hidden = join(root, '.hidden.md');
    const text = (enabled: boolean) => `---\nname: Hidden\ndescription: Git help\nwhenToUse: git\nenabled: ${enabled}\n---\nHidden body`;
    writeFileSync(hidden, text(true));
    const vault = new SkillsVault(root);
    const source = new VaultShadowSource(root, vault, () => vault.shadowMutation);
    expect(source.snapshot().skills.some((entry) => entry.name === 'Hidden')).toBe(true);
    const before = source.revision();
    writeFileSync(hidden, text(false));
    expect(source.revision()).not.toBe(before);
    expect(source.snapshot().skills.some((entry) => entry.name === 'Hidden')).toBe(false);
    rmSync(hidden);
    const outside = join(temp(), 'external.md');
    writeFileSync(outside, text(true)); symlinkSync(outside, hidden);
    expect(() => source.snapshot()).toThrow('invalidprojection');
  });
});

describe('isolated candidate process lifecycle', () => {
  it('single-flight rejects parallel work and timeout confirms kill before close returns', async () => {
    const root = temp(); const worker = join(root, 'worker.mjs');
    writeFileSync(worker, `process.on('message', m => { if (m.type === 'init') process.send({id:m.id,ok:true}); else if(m.type === 'query') { while(true) {} } });`);
    const candidate = new ProcessShadowCandidate({ root, model: root, workerUrl: pathToFileURL(worker), queryMs: 50 });
    await candidate.initialize(snapshot);
    const query = candidate.query(q('private prompt'), 20);
    await expect(candidate.query(q('must not queue'), 20)).rejects.toThrow();
    await expect(query).rejects.toThrow('query-timeout');
    await expect(candidate.close()).resolves.toBeUndefined();
    await expect(candidate.query(q('closed'), 20)).rejects.toThrow();
  });
  it('returns the vectors the worker embeds, and refuses a malformed answer', async () => {
    const root = temp(); const worker = join(root, 'worker.mjs');
    writeFileSync(worker, `process.on('message', m => { if (m.type === 'init') process.send({id:m.id,ok:true}); else if (m.type === 'embed') process.send({id:m.id,ok:true,vectors: m.texts[0] === 'bad' ? [[1,'x']] : m.texts[0] === 'short' ? [] : m.texts.map((t) => [t.length, 0.5])}); else if (m.type === 'close') { process.send({id:m.id,ok:true}); process.disconnect(); } });`);
    const candidate = new ProcessShadowCandidate({ root, model: root, workerUrl: pathToFileURL(worker) });
    await candidate.initialize(snapshot);
    try {
      expect(await candidate.embed(['ab', 'abcd'])).toEqual([[2, 0.5], [4, 0.5]]);
      await expect(candidate.embed(['bad'])).rejects.toThrow('mapping');
      await expect(candidate.embed(['short'])).rejects.toThrow('mapping');
    } finally { await candidate.close(); }
  });
  it('shutdown kills in-flight work, confirms exit, and is idempotent', async () => {
    const root = temp(); const worker = join(root, 'worker.mjs'); const pidFile = join(root, 'pid');
    writeFileSync(worker, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.on('message', m => { if(m.type === 'init') process.send({id:m.id,ok:true}); else { while(true) {} } });`);
    const candidate = new ProcessShadowCandidate({ root, model: root, workerUrl: pathToFileURL(worker) });
    await candidate.initialize(snapshot);
    const query = candidate.query(q('private prompt'), 20);
    const rejection = expect(query).rejects.toThrow('candidate-unavailable');
    const close = candidate.close(); expect(candidate.close()).toBe(close);
    await close; await rejection;
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  });
  it('a missing/corrupt offline model fails without downloads or original-cache mutation', async () => {
    const root = temp(); const cache = model(root);
    const worker = join(root, 'offline.mjs');
    writeFileSync(worker, `globalThis.fetch = () => { throw new Error('network forbidden'); }; await import(${JSON.stringify(new URL('./shadow-worker.ts', import.meta.url).href)});`);
    const candidate = new ProcessShadowCandidate({ root: join(root, 'shadow'), model: cache, workerUrl: pathToFileURL(worker) });
    await expect(candidate.initialize(snapshot)).rejects.toThrow('model-unavailable');
    await candidate.close();
    expect(readFileSync(join(cache, SHADOW_MODEL_DIRECTORY, 'table.i8'), 'utf8')).toBe('synthetic');
    expect(readdirSync(join(cache, SHADOW_MODEL_DIRECTORY)).sort()).toEqual(['scales.f32', 'table.i8', 'tokenizer.json']);
    const missing = new ProcessShadowCandidate({ root: join(root, 'missing-shadow'), model: join(root, 'absent'), workerUrl: pathToFileURL(worker) });
    await expect(missing.initialize(snapshot)).rejects.toThrow(); await missing.close();
    expect(readdirSync(root)).not.toContain('absent');
  });
  it('initialization timeout and rejected IPC response are caught and shut down', async () => {
    const root = temp(); const worker = join(root, 'worker.mjs');
    writeFileSync(worker, `process.on('message', () => {});`);
    const candidate = new ProcessShadowCandidate({ root, model: root, workerUrl: pathToFileURL(worker), initMs: 50 });
    await expect(candidate.initialize(snapshot)).rejects.toThrow('init-timeout');
    await candidate.close();
    writeFileSync(worker, `process.on('message', m => process.send({id:m.id,ok:false}));`);
    const rejected = new ProcessShadowCandidate({ root, model: root, workerUrl: pathToFileURL(worker) });
    await expect(rejected.initialize(snapshot)).rejects.toThrow(); await rejected.close();
  });
});

// Optional reproducible integration smoke: prepared source is read-only, all outputs are temporary.
it.skipIf(!process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE'])('routes with the real static128 bundle offline and reuses only its private cache', async () => {
  const root = temp(); const cache = process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE']!;
  const worker = join(root, 'offline.mjs');
  writeFileSync(worker, `globalThis.fetch = () => { throw new Error('network forbidden'); }; await import(${JSON.stringify(new URL('./shadow-worker.ts', import.meta.url).href)});`);
  const options = { root: join(root, 'shadow'), model: cache, workerUrl: pathToFileURL(worker) };
  const candidate = new ProcessShadowCandidate(options);
  const files = ['tokenizer.json', 'table.i8', 'scales.f32'];
  const hashes = () => files.map((file) => createHash('sha256').update(readFileSync(join(cache, SHADOW_MODEL_DIRECTORY, file))).digest('hex'));
  const before = hashes();
  try {
    await candidate.initialize(snapshot);
    expect(await candidate.query(q('whenToUse unique'), 20)).toEqual({ slugs: [skill.slug], warnings: 0 });
  } finally { await candidate.close(); }
  const cached = readdirSync(join(options.root, 'vectors'));
  expect(cached).toHaveLength(1);
  const data = JSON.parse(readFileSync(join(options.root, 'vectors', cached[0]!), 'utf8'));
  expect(data.entries[0].vector).toHaveLength(128);
  expect(data.fingerprint).toContain('prefix128-int8-v1');
  const restarted = new ProcessShadowCandidate(options);
  try {
    await restarted.initialize(snapshot);
    expect(await restarted.query(q('hello'), 1)).toEqual({ slugs: [skill.slug], warnings: 0 }); // Explicit top-k, not relevance policy.
    // The relevance policy active mode injects from: a greeting selects nothing, a matching request selects the skill.
    const open = { keywordStrong: 0.01, keywordMin: 0.01, semanticZ: 0 };
    expect(await restarted.query(q('hello'), 5, { type: 'hybrid', cut: open })).toEqual({ slugs: [], warnings: 0 });
    expect(await restarted.query(q('whenToUse unique'), 5, { type: 'hybrid', cut: open })).toEqual({ slugs: [skill.slug], warnings: 0 });
    // The same match, judged by a cut it cannot clear: Pop's bar decides, not the library's.
    expect(await restarted.query(q('whenToUse unique'), 5, { type: 'hybrid', cut: { keywordStrong: 999, keywordMin: 999, semanticZ: 0 } })).toEqual({ slugs: [], warnings: 0 });
  } finally { await restarted.close(); }
  expect(hashes()).toEqual(before);
}, 30_000);

// The meaning-alone leg end to end: the library's gates have to be opened at
// initialization, or a candidate with no shared keyword never reaches Pop's cut.
it.skipIf(!process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE'])('lets meaning alone select only when the cut opens that leg', async () => {
  const cache = process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE']!;
  const topics = ['baking sourdough bread at home', 'repairing a bicycle tyre puncture', 'filing an annual income tax return', 'training a puppy to sit', 'growing tomatoes on a balcony', 'tuning an acoustic guitar'];
  const skills: Skill[] = topics.map((topic, index) => ({ slug: `topic-${String(index)}`, name: topic, description: topic, whenToUse: topic, body: `BODY ${String(index)}\n`, source: 'auto' }));
  const vault = { revision: 'b'.repeat(64), skills };
  // Shares no keyword with any skill, and is not a greeting.
  const prompt = 'my loaf came out dense and flat again yesterday';
  const ask = async (cut: Parameters<ProcessShadowCandidate['query']>[2] & { type: 'hybrid' }) => {
    const candidate = new ProcessShadowCandidate({ root: join(temp(), 'shadow'), model: cache, cut: cut.cut });
    try { await candidate.initialize(vault); return await candidate.query(q(prompt), 8, cut); } finally { await candidate.close(); }
  };
  const keywordsOnly = await ask({ type: 'hybrid', cut: { keywordStrong: 1, keywordMin: 1, semanticZ: 0 } });
  expect(keywordsOnly).toEqual({ slugs: [], warnings: 0 });
  const withMeaning = await ask({ type: 'hybrid', cut: { keywordStrong: 1, keywordMin: 1, semanticZ: 0, semanticAlone: { similarity: -1, z: 0 } } });
  expect(withMeaning.warnings).toBe(0);
  expect(withMeaning.slugs.length).toBeGreaterThan(0);
  expect(withMeaning.slugs.length).toBeLessThan(skills.length);
  // Which one ranks first is the model's business, and on this model it is not
  // reliably the obvious one; the contract here is only that the leg opens.
}, 60_000);

// The conversation end to end through the real library and model: a message
// that names nothing finds its subject in what was said before, or in the title.
it.skipIf(!process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE'])('routes a message that names no subject through its history and its title', async () => {
  const cache = process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE']!;
  const topics: [string, string][] = [['bread', 'baking sourdough bread at home'], ['bicycle', 'repairing a bicycle tyre puncture'], ['taxes', 'filing an annual income tax return'], ['puppy', 'training a puppy to sit'], ['tomatoes', 'growing tomatoes on a balcony'], ['guitar', 'tuning an acoustic guitar']];
  const skills: Skill[] = topics.map(([slug, topic]) => ({ slug, name: topic, description: topic, whenToUse: topic, body: `BODY ${slug}\n`, source: 'auto' }));
  const cut = { keywordStrong: 3, keywordMin: 3, semanticZ: 0 };
  const candidate = new ProcessShadowCandidate({ root: join(temp(), 'shadow'), model: cache, cut });
  try {
    await candidate.initialize({ revision: 'c'.repeat(64), skills });
    const policy = { type: 'hybrid' as const, cut };
    expect((await candidate.query(q('and what about tomorrow?'), 8, policy)).slugs).toEqual([]);
    expect((await candidate.query(q('and what about tomorrow?', ['my bicycle has a puncture in the tyre']), 8, policy)).slugs).toContain('bicycle');
    expect((await candidate.query(q('and what about tomorrow?', [], ['Tuning my acoustic guitar']), 8, policy)).slugs).toContain('guitar');
    // A new subject is found even after a conversation about another one.
    const changed = await candidate.query(q('now help me with growing tomatoes on my balcony', ['my bicycle has a puncture in the tyre', 'the bicycle tyre again']), 8, policy);
    expect(changed.slugs).toContain('tomatoes');
    expect(changed.warnings).toBe(0);
  } finally { await candidate.close(); }
}, 60_000);

it.skipIf(!process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE'])('embeds texts with the real bundle: unit vectors, close for the same subject in two languages', async () => {
  const root = temp(); const cache = process.env['POP_AGENT_TEST_STATIC128_MODEL_CACHE']!;
  const candidate = new ProcessShadowCandidate({ root: join(root, 'shadow'), model: cache });
  try {
    await candidate.initialize(snapshot);
    const [en, pt, other] = await candidate.embed([
      'Reconcile credit card statements. Compare the statement total with payments, installments and refunds.',
      'Conciliar faturas de cartão de crédito. Compare o total da fatura com pagamentos, parcelas e estornos.',
      'Explain merge sort by tracing the merge step on a small list.',
    ]);
    const dot = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index]!, 0);
    expect(en).toHaveLength(128);
    expect(dot(en!, en!)).toBeCloseTo(1, 4);
    // The same subject in another language is far closer than another subject in the same one.
    expect(dot(en!, pt!)).toBeGreaterThan(dot(en!, other!) + 0.2);
  } finally { await candidate.close(); }
}, 60_000);
