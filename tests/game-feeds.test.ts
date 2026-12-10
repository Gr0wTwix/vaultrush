// The feeds under Mines ("Live games") and Upgrade ("Live upgrades", "Upgrade king"). They were filled with made-up players everywhere, also on
// the live site next to real players. Now made-up players appear only where the rest of the site simulates activity (feed.ts: not live, and
// the admin setting allows it), and the panel says they are simulated. While the site is live the panels show the player's own results only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ live: false }));
vi.mock('../src/live.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/live.js')>()), isLive: () => srv.live }));

const noop = (): void => {};
const ctx2d = new Proxy({}, { get: (_t, p) => (p === 'createLinearGradient' || p === 'createRadialGradient' ? () => ({ addColorStop: noop }) : noop), set: () => true });

let stop: (() => void) | undefined;
const open = async (view: 'mines' | 'upgrade'): Promise<HTMLElement> => {
  vi.resetModules();
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  (HTMLCanvasElement.prototype as any).getContext = () => ctx2d;
  const { resetAccount } = await import('../src/state.js');
  resetAccount();
  document.body.innerHTML = '<div id="toasts"></div><main id="view"></main>';
  const el = document.getElementById('view')!;
  const mod = view === 'mines' ? await import('../src/views/mines.js') : await import('../src/views/upgrade.js');
  stop = mod.render(el) as (() => void) | undefined;
  return el;
};

beforeEach(() => { vi.useFakeTimers(); srv.live = false; });
afterEach(() => { stop?.(); stop = undefined; document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Mines: the boards under the game', () => {
  it('while the site is live: no made-up players, now or later, and the panel says whose boards these are', async () => {
    srv.live = true;
    const el = await open('mines');
    expect(el.querySelectorAll('#liveGames .lg-card')).toHaveLength(0);
    expect(el.querySelector('#liveGames')!.textContent).toMatch(/No games yet/);
    expect(el.querySelector('#liveGamesHead')!.textContent).toMatch(/Your games/);
    expect(el.querySelector('#liveGamesHead .live-dot')).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(el.querySelectorAll('#liveGames .lg-card')).toHaveLength(0);
  });
  it('in the demo without live play: simulated boards, and the panel says they are simulated', async () => {
    const el = await open('mines');
    expect(el.querySelectorAll('#liveGames .lg-card').length).toBeGreaterThanOrEqual(6);
    expect(el.querySelector('#liveGamesHead')!.textContent).toMatch(/simulated/i);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(el.querySelectorAll('#liveGames .lg-card').length).toBeGreaterThan(6);
  });
});

describe('Upgrade: the list under the game and the "Upgrade king"', () => {
  it('while the site is live: no made-up players and no made-up king', async () => {
    srv.live = true;
    const el = await open('upgrade');
    expect(el.querySelectorAll('#liveUp .lu-row')).toHaveLength(0);
    expect(el.querySelector('#liveUp')!.textContent).toMatch(/No upgrades yet/);
    expect(el.querySelector('#liveUpHead')!.textContent).toMatch(/Your upgrades/);
    expect(el.querySelector('#upKing')!.textContent).toBe('');
    expect((el.querySelector('#upKing') as HTMLElement).hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(el.querySelectorAll('#liveUp .lu-row')).toHaveLength(0);
    expect(el.querySelector('#upKing')!.textContent).toBe('');
  });
  it('in the demo without live play: simulated rows, marked as simulated', async () => {
    const el = await open('upgrade');
    expect(el.querySelectorAll('#liveUp .lu-row').length).toBeGreaterThanOrEqual(6);
    expect(el.querySelector('#liveUpHead')!.textContent).toMatch(/simulated/i);
  });
});
