import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SharpFileThumbnails } from './sharp-file-thumbnails.js';

async function picture(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } }).png().toBuffer();
}

describe('SharpFileThumbnails', () => {
  const thumbnails = new SharpFileThumbnails();

  it('makes a small WebP that keeps the proportions', async () => {
    const result = await thumbnails.render(await picture(1200, 600), 320);
    const meta = await sharp(result!).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([320, 160]);
  });

  it('never enlarges a picture that is already small', async () => {
    const meta = await sharp((await thumbnails.render(await picture(40, 20), 320))!).metadata();
    expect([meta.width, meta.height]).toEqual([40, 20]);
  });

  it('returns nothing for bytes that are not an image', async () => {
    expect(await thumbnails.render(Buffer.from('# just a markdown file\n'), 320)).toBeUndefined();
    expect(await thumbnails.render(Buffer.alloc(0), 320)).toBeUndefined();
  });

  it('serves many requests at once without losing any', async () => {
    const source = await picture(300, 300);
    const results = await Promise.all(Array.from({ length: 9 }, () => thumbnails.render(source, 160)));
    expect(results.every((result) => result !== undefined && result.length > 0)).toBe(true);
  });
});
