// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchBlob = vi.fn();
let generation = 1;
vi.mock('./api', () => ({ fileThumbnailBlob: (path: string, size: number) => fetchBlob(path, size) as Promise<Blob | undefined> }));
vi.mock('./session', () => ({ session: { generation: () => generation } }));

const created: string[] = [];
const revoked: string[] = [];

beforeEach(async () => {
  generation += 1;
  created.length = 0;
  revoked.length = 0;
  fetchBlob.mockReset().mockImplementation(() => Promise.resolve(new Blob(['x'])));
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => { const url = `blob:${String(created.length)}`; created.push(url); return url; }, revokeObjectURL: (url: string) => { revoked.push(url); } });
  (await import('./thumbnails')).thumbnails.clear();
  revoked.length = 0;
});

describe('thumbnails', () => {
  it('fetches a thumbnail once and then answers from memory', async () => {
    const { thumbnails } = await import('./thumbnails');
    expect(thumbnails.peek('a.png', 'v1')).toBeUndefined();
    const [first, second] = await Promise.all([thumbnails.load('a.png', 'v1'), thumbnails.load('a.png', 'v1')]);
    expect(first).toBe('blob:0');
    expect(second).toBe('blob:0');
    expect(await thumbnails.load('a.png', 'v1')).toBe('blob:0');
    expect(thumbnails.peek('a.png', 'v1')).toBe('blob:0');
    expect(fetchBlob).toHaveBeenCalledTimes(1);
    expect(fetchBlob).toHaveBeenCalledWith('a.png', 320);
  });

  it('fetches again when the file changed', async () => {
    const { thumbnails } = await import('./thumbnails');
    await thumbnails.load('a.png', 'v1');
    await thumbnails.load('a.png', 'v2');
    expect(fetchBlob).toHaveBeenCalledTimes(2);
  });

  it('remembers that a file has no thumbnail instead of asking again', async () => {
    const { thumbnails } = await import('./thumbnails');
    fetchBlob.mockResolvedValue(undefined);
    expect(await thumbnails.load('notes.png', 'v1')).toBeNull();
    expect(await thumbnails.load('notes.png', 'v1')).toBeNull();
    expect(fetchBlob).toHaveBeenCalledTimes(1);
  });

  it('asks the server for only a few at a time', async () => {
    const { thumbnails } = await import('./thumbnails');
    const releases: (() => void)[] = [];
    fetchBlob.mockImplementation(() => new Promise<Blob>((resolve) => releases.push(() => resolve(new Blob(['x'])))));
    const all = Array.from({ length: 10 }, (_, index) => thumbnails.load(`${String(index)}.png`, 'v1'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchBlob).toHaveBeenCalledTimes(4);
    while (releases.length > 0) { releases.shift()!(); await new Promise((resolve) => setTimeout(resolve, 0)); }
    expect((await Promise.all(all)).every((url) => url !== null)).toBe(true);
    expect(fetchBlob).toHaveBeenCalledTimes(10);
  });

  it('keeps a bounded number in memory and frees the oldest', async () => {
    const { thumbnails } = await import('./thumbnails');
    for (let index = 0; index < 245; index += 1) await thumbnails.load(`${String(index)}.png`, 'v1');
    expect(revoked).toEqual(['blob:0', 'blob:1', 'blob:2', 'blob:3', 'blob:4']);
    expect(thumbnails.peek('0.png', 'v1')).toBeUndefined();
    expect(thumbnails.peek('244.png', 'v1')).toBe('blob:244');
  });

  it('drops everything when the session changes, including an answer still on its way', async () => {
    const { thumbnails } = await import('./thumbnails');
    await thumbnails.load('a.png', 'v1');
    let finish: (blob: Blob) => void = () => undefined;
    fetchBlob.mockImplementation(() => new Promise<Blob>((resolve) => { finish = resolve; }));
    const late = thumbnails.load('b.png', 'v1');
    await Promise.resolve();
    await Promise.resolve();
    generation += 1;
    expect(thumbnails.peek('a.png', 'v1')).toBeUndefined();
    expect(revoked).toContain('blob:0');
    finish(new Blob(['x']));
    expect(await late).toBeNull();
    expect(thumbnails.peek('b.png', 'v1')).toBeUndefined();
  });
});
