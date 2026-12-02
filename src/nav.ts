// Page addresses are real paths (/crash, /case/starter), not #/crash. The router in app.ts registers itself here; pages move with go().
// Same-site links are turned into in-page moves by one click listener in app.ts, so a plain <a href="/crash"> works everywhere.
let onNavigate: (() => void) | null = null;
export const setNavigator = (fn: () => void): void => { onNavigate = fn; };

/** Go to another page of the site. Going to the page you are already on does nothing (as before with #/ links). */
export function go(to: string, opts: { replace?: boolean } = {}): void {
  const url = new URL(to, location.origin);
  const next = url.pathname + url.search + url.hash;
  if (next === location.pathname + location.search + location.hash) return;
  history[opts.replace ? 'replaceState' : 'pushState'](null, '', next);
  onNavigate?.();
}

/** The current page's path without a trailing slash ('/' for Home). */
export const currentPath = (): string => location.pathname.replace(/\/+$/, '') || '/';

/** An old #/crash link (bookmarks, shared links, the old Steam return): the path it means, or null. */
export function legacyHashPath(hash: string = location.hash): string | null {
  return /^#\/[\w/-]*(\?.*)?$/.test(hash) ? hash.slice(1) : null;
}
