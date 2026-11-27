import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Retention for installed server generations (docs/specs/Spec-Pop-Installation.md).
 *
 * Every install leaves a complete generation behind -- about a gigabyte -- and
 * a verified archive in the download cache. Nothing removed them, so a server
 * that followed thirty releases carried thirty of each. The installer now
 * keeps the generation it just activated plus the newest previous ones, and
 * removes the rest once activation has succeeded.
 *
 * Deliberately narrow: only directories and archives this installer names are
 * candidates. Anything else an operator placed beside them is not ours to
 * judge and is left alone.
 */

/** The active generation and the two before it: one rollback target, and one more for a bad pair. */
export const KEPT_SERVER_GENERATIONS = 3;

/** `<version>-<architecture>-<activation time in ms>`, exactly as install-prebuilt.ts names them. */
const GENERATION = /^(\d+\.\d+\.\d+)-(amd64|arm64)-(\d{10,})$/;
/** `<sha256>-pop-agent-<version>-linux-<architecture>.tar.gz` in the download cache. */
const ARCHIVE = /^[0-9a-f]{64}-pop-agent-(\d+\.\d+\.\d+)-linux-(amd64|arm64)\.tar\.gz$/;

export interface RetentionPlan {
  /** Generation directory names to delete, oldest first. */
  generations: string[];
  /** Cached archive file names to delete. */
  archives: string[];
}

/**
 * Decides what to delete. Pure, so the rule is testable without a filesystem.
 *
 * `protect` names generations that must survive whatever their age: the one
 * just activated and the one systemd reports as running. They count toward
 * `keep`; the remaining places go to the newest other generations. An archive
 * is kept while any surviving generation has its version and architecture.
 */
export function planRetention(
  generations: readonly string[],
  archives: readonly string[],
  protect: readonly string[],
  keep: number = KEPT_SERVER_GENERATIONS,
): RetentionPlan {
  const known = generations
    .map((name) => ({ name, match: GENERATION.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({ name, version: match[1]!, architecture: match[2]!, at: Number(match[3]) }))
    .sort((a, b) => b.at - a.at);

  const protectedNames = new Set(protect);
  const survivors = new Set(known.filter((entry) => protectedNames.has(entry.name)).map((entry) => entry.name));
  for (const entry of known) {
    if (survivors.size >= Math.max(keep, 1)) break;
    survivors.add(entry.name);
  }

  const keptBuilds = new Set(
    known.filter((entry) => survivors.has(entry.name)).map((entry) => `${entry.version}-${entry.architecture}`),
  );
  return {
    generations: known.filter((entry) => !survivors.has(entry.name)).map((entry) => entry.name).reverse(),
    archives: archives.filter((name) => {
      const match = ARCHIVE.exec(name);
      return match !== null && !keptBuilds.has(`${match[1]!}-${match[2]!}`);
    }),
  };
}

/**
 * Applies the plan under `base`. `protect` takes absolute generation paths;
 * one outside `base` protects nothing here and is ignored. Symlinks are never
 * followed or removed, and a failure on one entry does not stop the others --
 * retention is housekeeping and must never turn a good install into a failed one.
 */
export function pruneServerReleases(
  base: string,
  protect: readonly (string | undefined)[],
  keep: number = KEPT_SERVER_GENERATIONS,
): { removed: string[]; failed: string[] } {
  const root = resolve(base);
  const cache = join(root, 'downloads');
  const names = (directory: string, wanted: 'directory' | 'file'): string[] => {
    try {
      return readdirSync(directory).filter((name) => {
        const stat = lstatSync(join(directory, name));
        return wanted === 'directory' ? stat.isDirectory() : stat.isFile();
      });
    } catch {
      return [];
    }
  };
  const protectedNames = protect
    .filter((path): path is string => path !== undefined && path.length > 0)
    .map((path) => resolve(path))
    .filter((path) => dirname(path) === root)
    .map((path) => basename(path));

  const plan = planRetention(names(root, 'directory'), names(cache, 'file'), protectedNames, keep);
  const removed: string[] = [];
  const failed: string[] = [];
  const remove = (path: string, label: string): void => {
    try {
      rmSync(path, { recursive: true, force: true });
      removed.push(label);
    } catch {
      failed.push(label);
    }
  };
  for (const name of plan.generations) remove(join(root, name), name);
  for (const name of plan.archives) remove(join(cache, name), `downloads/${name}`);
  return { removed, failed };
}
