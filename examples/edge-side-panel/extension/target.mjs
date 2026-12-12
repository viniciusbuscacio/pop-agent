// Match the raw input first: URL() alone normalizes backslashes and dot segments.
// Only the PWA root and Pop's current generated chat-id shape are launch targets.
const target = /^https:\/\/(?:[A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(?::[0-9]+)?(?:\/|\/chat\/chat-[A-Za-z0-9]{11})?$/;

export function popTarget(value) {
  if (typeof value !== 'string' || /\s/.test(value) || !target.test(value)) return null;
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}
