// Admin step G part 2 on the game site (migration 0030): error reports with no account and no IP, at most 5 per page load.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ calls: [] as [string, any][] }));
vi.mock('../src/backend.js', async orig => ({
  ...(await orig<typeof import('../src/backend.js')>()),
  backendEnabled: () => true,
  call: async (fn: string, args: any) => { srv.calls.push([fn, args]); throw new Error('function report_error does not exist'); },
}));
const { browserFamily, initErrorReports, ownSource, report, resetErrorReports, routeNow } = await import('../src/error-report.js');
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve(); };

beforeEach(() => { srv.calls = []; resetErrorReports(); history.replaceState(null, '', '/crash?id=abc'); });

describe('error reports', () => {
  it('names the browser family only', () => {
    expect(browserFamily('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0')).toBe('edge');
    expect(browserFamily('Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/133.0')).toBe('firefox');
    expect(browserFamily('Mozilla/5.0 AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')).toBe('safari');
    expect(browserFamily('Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0 Safari/537.36')).toBe('chrome');
    expect(browserFamily('curl/8')).toBe('other');
  });
  it('keeps only our own script files, and the section without what follows "?"', () => {
    expect(ownSource(`${location.origin}/immutable/index-AbC.js`, 10, 4)).toBe('/assets/index-AbC.js:10:4');    // the build folder, reported under the name the database knows
    expect(ownSource(`${location.origin}/assets/index-AbC.js`, 10, 4)).toBe('/assets/index-AbC.js:10:4');       // a page built before the folder moved
    expect(ownSource(`${location.origin}/immutable/deep/index-AbC.js`, 1, 1)).toBeNull();
    expect(ownSource(`${location.origin}/catalogue/index-AbC.js`, 1, 1)).toBeNull();
    expect(ownSource('https://elsewhere.example/assets/index-AbC.js', 1, 1)).toBeNull();
    expect(ownSource('chrome-extension://abc/content.js', 1, 1)).toBeNull();
    expect(routeNow()).toBe('/crash');
  });
  it('sends each different error once, at most 5 a page load, ignores known noise, and never throws when the database is missing it', async () => {
    report('TypeError: a is undefined', '/assets/index-AbC.js:1:2');
    report('TypeError: a is undefined', '/assets/index-AbC.js:1:2');
    report('ResizeObserver loop completed with undelivered notifications.', null);
    for (let i = 0; i < 10; i++) report(`Error number ${i}`, null);
    await flush();
    expect(srv.calls).toHaveLength(5);
    expect(srv.calls[0]).toEqual(['report_error', { p_message: 'TypeError: a is undefined', p_source: '/assets/index-AbC.js:1:2', p_route: '/crash', p_browser: expect.any(String) }]);
  });
  it('listens to page errors and unhandled promise failures, but not to other sites\' scripts', async () => {
    initErrorReports();
    window.dispatchEvent(new ErrorEvent('error', { message: 'Boom in our code', filename: `${location.origin}/immutable/index-AbC.js`, lineno: 3, colno: 9 }));
    window.dispatchEvent(new ErrorEvent('error', { message: 'Boom elsewhere', filename: 'https://ads.example/x.js', lineno: 1, colno: 1 }));
    const ev = new Event('unhandledrejection') as Event & { reason: unknown };
    ev.reason = new Error('Promise went wrong');
    window.dispatchEvent(ev);
    await flush();
    expect(srv.calls.map(c => c[1].p_message)).toEqual(['Boom in our code', 'Promise went wrong']);
    expect(srv.calls[0]![1].p_source).toBe('/assets/index-AbC.js:3:9');
  });
});
