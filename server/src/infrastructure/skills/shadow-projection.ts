import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { SHADOW_MODEL_DIRECTORY } from './shadow-identity.js';
import type { ShadowSnapshot } from '../../application/ports/skill-shadow.js';

export function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}
export async function noSymlinks(path: string): Promise<void> {
  path = resolve(path);
  for (let current = path;; current = dirname(current)) {
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new Error('invalidprojection');
    if (current === dirname(current)) break;
  }
  if (await realpath(path) !== path) throw new Error('invalidprojection');
}
async function privateDirectory(path: string): Promise<void> {
  await noSymlinks(dirname(path));
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  await noSymlinks(path);
  const stat = await lstat(path);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid?.()) throw new Error('invalidprojection');
}
async function checkTree(path: string, budget = { n: 0 }, depth = 0): Promise<void> {
  if (++budget.n > 20_000 || depth > 32) throw new Error('invalidprojection');
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error('invalidprojection');
  if (stat.isDirectory()) for (const name of await readdir(path)) await checkTree(join(path, name), budget, depth + 1);
  else if (!stat.isFile()) throw new Error('invalidprojection');
}
export function project(snapshot: ShadowSnapshot): { name: string; slug: string; content: string }[] {
  if (!/^[a-f0-9]{64}$/.test(snapshot.revision) || snapshot.skills.length > 2000) throw new Error('invalidprojection');
  let bytes = 0;
  const names = new Set<string>();
  return snapshot.skills.map((skill) => {
    if (skill.pinned || skill.enabled === false || Buffer.byteLength(skill.body) > 512 * 1024) throw new Error('invalidprojection');
    const name = `p-${createHash('sha256').update(skill.slug).digest('hex').slice(0, 40)}`;
    const description = `${skill.name}. ${skill.description}. ${skill.whenToUse}`;
    if ([...description].length > 1024 || !description.trim() || names.has(name)) throw new Error('invalidprojection');
    names.add(name);
    const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nmetadata:\n  pop-slug: ${JSON.stringify(skill.slug)}\n  pop-source: ${JSON.stringify(skill.source)}\n---\n${skill.body}`;
    bytes += Buffer.byteLength(content);
    if (Buffer.byteLength(content) > 1024 * 1024 || bytes > 16 * 1024 * 1024) throw new Error('invalidprojection');
    return { name, slug: skill.slug, content };
  });
}
export async function prepareProjection(root: string, model: string, snapshot: ShadowSnapshot, vault?: string): Promise<{ directory: string; cache: string; mapping: Map<string, string> }> {
  root = resolve(root); model = resolve(model);
  if (within(root, model) || within(model, root) || (vault && (within(resolve(vault), model) || within(model, resolve(vault))))) throw new Error('invalidprojection');
  const entries = project(snapshot); // Reject the whole revision, never truncate it.
  try { await noSymlinks(model); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('model-unavailable');
    throw error;
  }
  const modelDir = join(model, SHADOW_MODEL_DIRECTORY);
  for (const file of ['tokenizer.json', 'table.i8', 'scales.f32']) {
    const path = join(modelDir, file);
    try {
      await noSymlinks(path);
      const info = await lstat(path);
      if (!info.isFile() || info.size === 0 || info.size > 16 * 1024 * 1024) throw new Error('model-unavailable');
    } catch { throw new Error('model-unavailable'); }
  }
  await privateDirectory(root);
  await checkTree(root);
  const cache = join(root, 'vectors');
  await privateDirectory(cache);
  const directory = join(root, `revision-${snapshot.revision}`);
  // No old process is alive when this runs. Keep one revision/cache only, including after crashes.
  for (const name of await readdir(root)) {
    if (name !== 'vectors') await rm(join(root, name), { recursive: true, force: true });
  }
  const cacheName = `${createHash('sha256').update(directory).digest('hex')}.json`;
  for (const name of await readdir(cache)) if (name !== cacheName) await rm(join(cache, name), { recursive: true, force: true });
  const staging = join(root, `.staging-${randomUUID()}`);
  await privateDirectory(staging);
  const mapping = new Map<string, string>();
  try {
    for (const entry of entries) {
      await privateDirectory(join(staging, entry.name));
      await writeFile(join(staging, entry.name, 'SKILL.md'), entry.content, { flag: 'wx', mode: 0o600 });
      mapping.set(entry.name, entry.slug);
    }
    await writeFile(join(staging, '.mapping.json'), JSON.stringify({ schema: 1, revision: snapshot.revision, entries: [...mapping] }), { flag: 'wx', mode: 0o600 });
    await rename(staging, directory);
    return { directory, cache, mapping };
  } finally { await rm(staging, { recursive: true, force: true }); }
}
