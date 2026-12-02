/** Extensions the server makes thumbnails for; everything else keeps its icon. */
const THUMBNAIL_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif']);

export function isThumbnailImage(name: string): boolean {
  const extension = name.split('.').at(-1)?.toLowerCase();
  return extension !== undefined && extension !== name.toLowerCase() && THUMBNAIL_EXTENSIONS.has(extension);
}
