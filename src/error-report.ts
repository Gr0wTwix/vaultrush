// Error reports (admin step G part 2, migration 0030). When the page hits an error, it sends the error message, the script file and line,
// the page section and the browser family to the database, so staff see it on the admin site's System page. No account, no IP address:
// the database stores only whether someone was signed in, removes e-mail addresses and ids from the message, and keeps reports 30 days.
// The Privacy Policy (section 4) says so. At most 5 different errors per page load; errors from browser extensions are ignored.
import { backendEnabled, call } from './backend.js';

const MAX = 5;
const IGNORED = /ResizeObserver loop|Script error\.?$|^Load failed$|chrome-extension:|moz-extension:|safari-extension:/;
let sent = 0;
const seen = new Set<string>();

export function browserFamily(ua: string): string {
  if (/Edg\//.test(ua)) return 'edge';
  if (/OPR\//.test(ua)) return 'opera';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

/** The folder the build writes our scripts to (assetsDir in vite.config.ts; tests/security-headers.test.ts keeps the two in step). */
export const BUILD_DIR = 'immutable';
/** "/assets/index-x.js:10:20" for our own scripts, null for anything else (another site, an extension, inline). The database's filter
 *  (report_error, 0030) knows our scripts by the /assets/ prefix they had before the build folder got its own name, so a script is reported
 *  under that prefix; its fingerprinted file name says which script it is. */
export function ownSource(file: string | undefined, line?: number, col?: number): string | null {
  if (!file) return null;
  try {
    const u = new URL(file, location.href);
    const m = new RegExp(`^/(?:${BUILD_DIR}|assets)/([A-Za-z0-9._-]+\\.js)$`).exec(u.pathname);
    if (u.origin !== location.origin || !m) return null;
    const path = `/assets/${m[1]}`;
    return line ? `${path}:${line}:${col ?? 0}` : path;
  } catch { return null; }
}

/** The section of the site, without anything after "?" (a player id or a code could be there). */
export const routeNow = (): string => (location.pathname || '/').slice(0, 40);

export function report(message: string, source: string | null): void {
  const msg = String(message || '').slice(0, 500);
  if (!backendEnabled() || sent >= MAX || msg.length < 3 || IGNORED.test(msg)) return;
  const key = `${msg}|${source ?? ''}`;
  if (seen.has(key)) return;
  seen.add(key); sent++;
  void call('report_error', { p_message: msg, p_source: source, p_route: routeNow(), p_browser: browserFamily(navigator.userAgent) }).catch(() => undefined);
}

let on = false;
export function initErrorReports(): void {
  if (on) return;
  on = true;
  window.addEventListener('error', e => {
    if (e.filename && !ownSource(e.filename)) return;                     // someone else's script: not ours to report
    report(e.message, ownSource(e.filename, e.lineno, e.colno));
  });
  window.addEventListener('unhandledrejection', e => {
    const r = e.reason as { message?: unknown } | undefined;
    report(typeof r?.message === 'string' ? r.message : String(e.reason ?? ''), null);
  });
}

/** For tests. */
export function resetErrorReports(): void { sent = 0; seen.clear(); }
