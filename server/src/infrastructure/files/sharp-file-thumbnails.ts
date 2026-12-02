import sharp from 'sharp';
import type { FileThumbnailer } from '../../application/ports/file-thumbnails.js';

/**
 * Thumbnails with sharp, which the server already ships for the agent's own
 * image work. Decoding is bounded twice: by pixels, so a small file that
 * unpacks into a huge canvas is refused, and by how many run at once, so
 * opening a folder of photos does not occupy every core.
 */

/** About 64 megapixels: larger than any phone photo, far smaller than a decompression bomb. */
const MAX_INPUT_PIXELS = 64_000_000;
const CONCURRENT = 2;

export class SharpFileThumbnails implements FileThumbnailer {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  async render(bytes: Buffer, size: number): Promise<Buffer | undefined> {
    await this.acquire();
    try {
      return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        // Phone photos carry their rotation as metadata; honour it, then drop all metadata.
        .rotate()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 72 })
        .toBuffer();
    } catch {
      // Not an image, a damaged one, or one past the pixel limit: the grid shows an icon.
      return undefined;
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.running < CONCURRENT) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next === undefined) this.running -= 1;
    else next();
  }
}
