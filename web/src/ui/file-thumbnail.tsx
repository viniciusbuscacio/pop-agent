import { useEffect, useRef, useState, type ReactNode } from 'react';
import { thumbnails } from '../services/thumbnails';

/**
 * The picture of one file in the Files grid. It asks for its thumbnail only
 * when it is about to be seen, and it is deliberately inert: taps, long
 * presses and drags belong to the row around it, which owns selection and
 * menus, so the image must not capture any of them.
 */
export function FileThumbnail({ path, version, fallback }: { path: string; version: string; fallback: ReactNode }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null | undefined>(() => thumbnails.peek(path, version));

  useEffect(() => {
    const known = thumbnails.peek(path, version);
    setUrl(known);
    if (known !== undefined) return;
    let live = true;
    const load = (): void => {
      void thumbnails.load(path, version).then(
        (value) => { if (live) setUrl(value); },
        () => { if (live) setUrl(null); },
      );
    };
    const element = holder.current;
    if (element === null || typeof IntersectionObserver === 'undefined') {
      load();
      return () => { live = false; };
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    }, { rootMargin: '200px' });
    observer.observe(element);
    return () => { live = false; observer.disconnect(); };
  }, [path, version]);

  return (
    <span ref={holder} data-testid="file-thumbnail" className="pointer-events-none flex h-full w-full select-none items-center justify-center">
      {typeof url === 'string' ? (
        <img src={url} alt="" draggable={false} className="h-full w-full object-cover" onError={() => setUrl(null)} />
      ) : (
        <span className="text-[var(--muted)]">{fallback}</span>
      )}
    </span>
  );
}
