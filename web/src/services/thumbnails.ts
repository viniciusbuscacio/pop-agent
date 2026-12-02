import { fileThumbnailBlob } from './api';
import { session } from './session';

/**
 * Thumbnails for the Files grid (docs/specs/Spec-Pop-Frontend.md, "Files and
 * other explorers"). Fetched a few at a time and kept in memory only: the
 * device caches Files metadata, never file content, and a thumbnail is
 * content. Everything is dropped when the session changes.
 */

const SIZE = 320;
const CONCURRENT = 4;
const MAX_KEPT = 240;

/** An object URL, or null for a file the server could not make a thumbnail of. */
type Kept = string | null;

const kept = new Map<string, Kept>();
const inFlight = new Map<string, Promise<Kept>>();
const waiting: (() => void)[] = [];
let running = 0;
let generation = session.generation();

function dropAll(): void {
  for (const url of kept.values()) if (url !== null) URL.revokeObjectURL(url);
  kept.clear();
  inFlight.clear();
}

/** A new sign-in must not be shown the pictures of the one before. */
function sameSession(): void {
  if (session.generation() === generation) return;
  generation = session.generation();
  dropAll();
}

function remember(key: string, value: Kept): void {
  kept.delete(key);
  kept.set(key, value);
  while (kept.size > MAX_KEPT) {
    const [oldest, url] = kept.entries().next().value as [string, Kept];
    kept.delete(oldest);
    if (url !== null) URL.revokeObjectURL(url);
  }
}

function slot(): Promise<void> {
  if (running < CONCURRENT) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function release(): void {
  const next = waiting.shift();
  if (next === undefined) running -= 1;
  else next();
}

export const thumbnails = {
  /** What is already known, without asking the server. */
  peek(path: string, version: string): Kept | undefined {
    sameSession();
    return kept.get(`${path}\n${version}`);
  },

  /**
   * The thumbnail of a file, as a URL this service owns (do not revoke it),
   * or null when there is none. `version` changes when the file does.
   */
  load(path: string, version: string): Promise<Kept> {
    sameSession();
    const key = `${path}\n${version}`;
    const known = kept.get(key);
    if (known !== undefined) {
      remember(key, known);
      return Promise.resolve(known);
    }
    const pending = inFlight.get(key);
    if (pending !== undefined) return pending;
    const started = generation;
    const request = (async (): Promise<Kept> => {
      await slot();
      try {
        const blob = await fileThumbnailBlob(path, SIZE);
        // An answer that arrives after sign-out belongs to nobody.
        if (session.generation() !== started) return null;
        const value = blob === undefined ? null : URL.createObjectURL(blob);
        remember(key, value);
        return value;
      } finally {
        release();
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, request);
    return request;
  },

  clear(): void {
    dropAll();
  },
};
