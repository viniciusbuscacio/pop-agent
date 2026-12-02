/**
 * Turns an image into a small picture for the Files grid (docs/specs/
 * Spec-Pop-Frontend.md, "Files and other explorers"). The grid must never
 * download the originals to draw itself: a folder of phone photos is hundreds
 * of megabytes, and a thumbnail is a few kilobytes.
 */
export interface FileThumbnailer {
  /**
   * A WebP no larger than `size` pixels on its longest side, or nothing when
   * the bytes are not an image this server can decode.
   */
  render(bytes: Buffer, size: number): Promise<Buffer | undefined>;
}

/** Extensions worth asking a thumbnail for. Everything else gets an icon. */
export const THUMBNAIL_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'];

/** An original larger than this is not decoded for a thumbnail. */
export const MAX_THUMBNAIL_SOURCE_BYTES = 40 * 1024 * 1024;

export const THUMBNAIL_SIZES: readonly number[] = [160, 320];
