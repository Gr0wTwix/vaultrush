// Which games dock what in the phone bet bar (src/betbar.ts), and which do not need it. The bar holds the game's own elements, so each test also
// checks that there is still exactly one of them on the page.
//   docked:      Crash, Plinko, Mines (stake field + main button), Double (stake, 1/2 2x Max, the four lane buttons), Upgrade (the upgrade button),
//                a case page (how many + Open), the battle creator (Create battle)
//   not docked:  Coinflip and the battle lobby: their stake row and Create button are already at the top of the page on a phone
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const noop = (): void => {};
const ctx2d = new Proxy({}, { get: (_t, p) => (p === 'createLinearGradient' || p === 'createRadialGradient' ? () => ({ addColorStop: noop }) : p === 'measureText' ? () => ({ width: 10 }) : noop), set: () => true });

let stop: (() => void) | void, small = true;
const open = async (load: () => Promise<(el: HTMLElement) => unknown>): Promise<HTMLElement> => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width') ? small : false, addEventListener: noop, removeEventListener: noop }));
  (HTMLCanvasElement.prototype as any).getContext = () => ctx2d;
  (globalThis as any).ResizeObserver ??= class { observe(): void {} disconnect(): void {} unobserve(): void {} };
  const { resetAccount } = await import('../src/state.js');
  await (await import('../src/fair.js')).initFair();
  resetAccount();
  document.body.innerHTML = '<div id="toasts"></div><main id="view" class="view"></main>';
  const el = document.getElementById('view')!;
  stop = (await load())(el) as (() => void) | void;
  return el;
};
const inBar = (el: HTMLElement, sel: string): boolean => !!el.querySelector(`.betbar ${sel}`);
const once = (sel: string): boolean => document.querySelectorAll(sel).length === 1;

beforeEach(() => { vi.useFakeTimers(); small = true; });
afterEach(() => { if (typeof stop === 'function') stop(); stop = undefined; document.body.innerHTML = ''; document.body.className = ''; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('on a phone', () => {
  it('Crash: the stake field and the bet / cash-out button', async () => {
    const el = await open(async () => (await import('../src/views/crash.js')).render);
    expect(inBar(el, '#amt')).toBe(true); expect(inBar(el, '#actBtn')).toBe(true);
    expect(inBar(el, '[data-amt="half"]')).toBe(true);                                // 1/2, 2x and Max travel with the field
    expect(once('#amt') && once('#actBtn')).toBe(true);
    expect(inBar(el, '#auto')).toBe(false);                                           // the rest of the panel stays where it is
  });
  it('Plinko: the stake field and Drop', async () => {
    const el = await open(async () => (await import('../src/views/plinko.js')).render);
    expect(inBar(el, '#amt')).toBe(true); expect(inBar(el, '#drop')).toBe(true);
    expect(once('#amt') && once('#drop')).toBe(true);
  });
  it('Mines: the stake field and Start game / Cash out', async () => {
    const el = await open(async () => (await import('../src/views/mines.js')).render);
    expect(inBar(el, '#amt')).toBe(true); expect(inBar(el, '#act')).toBe(true);
    expect(once('#amt') && once('#act')).toBe(true);
    expect(inBar(el, '#rand')).toBe(false);
    expect(el.querySelector('.betbar label[for="amt"]')!.textContent).toBe('Bet amount');      // the field keeps its name for screen readers (the label is only hidden from the eye)
  });
  it('Double: the stake, 1/2 2x Max and the four lane buttons', async () => {
    const el = await open(async () => (await import('../src/views/double.js')).render);
    expect(inBar(el, '#amt')).toBe(true);
    expect(el.querySelectorAll('.betbar [data-bet]')).toHaveLength(4);
    expect(document.querySelectorAll('[data-bet]')).toHaveLength(4);
    expect(el.querySelectorAll('.betbar [data-op="half"], .betbar [data-op="double"], .betbar [data-op="max"]')).toHaveLength(3);
    expect(el.querySelectorAll('.lane .lane-sum')).toHaveLength(4);                   // the lanes keep their totals and lists
  });
  it('Upgrade: the upgrade button', async () => {
    const el = await open(async () => (await import('../src/views/upgrade.js')).render);
    expect(inBar(el, '#upBtn')).toBe(true); expect(once('#upBtn')).toBe(true);
  });
  it('a case page: how many to open, and Open', async () => {
    const el = await open(async () => { const m = await import('../src/views/cases.js'); return (e: HTMLElement) => m.renderCase(e, 'starter'); });
    expect(inBar(el, '#count')).toBe(true); expect(inBar(el, '#openBtn')).toBe(true);
    expect(once('#openBtn')).toBe(true);
    expect(inBar(el, '#demoBtn')).toBe(false);
  });
  it('the battle creator: Create battle', async () => {
    const el = await open(async () => (await import('../src/views/battles.js')).renderCreate);
    expect(inBar(el, '#createBtn')).toBe(true); expect(once('#createBtn')).toBe(true);
  });
  it('Coinflip and the battle lobby need no bar: their controls are at the top of the page', async () => {
    let el = await open(async () => (await import('../src/views/coinflip.js')).render);
    expect(el.querySelector('.betbar')).toBeNull();
    if (typeof stop === 'function') stop();
    el = await open(async () => (await import('../src/views/battles.js')).renderList);
    expect(el.querySelector('.betbar')).toBeNull();
  });
  it('leaving a game takes the bar and its mark on the page away', async () => {
    await open(async () => (await import('../src/views/plinko.js')).render);
    expect(document.body.classList.contains('has-betbar')).toBe(true);
    (stop as () => void)(); stop = undefined;
    expect(document.body.classList.contains('has-betbar')).toBe(false);
    expect(document.querySelector('.betbar')).toBeNull();
  });
});

describe('on a wide screen', () => {
  it('no game has a bar: the page is laid out as before', async () => {
    small = false;
    for (const load of [async () => (await import('../src/views/crash.js')).render, async () => (await import('../src/views/plinko.js')).render,
      async () => (await import('../src/views/mines.js')).render, async () => (await import('../src/views/double.js')).render,
      async () => (await import('../src/views/upgrade.js')).render, async () => (await import('../src/views/battles.js')).renderCreate]) {
      const el = await open(load);
      expect(el.querySelector('.betbar')).toBeNull();
      expect(document.body.classList.contains('has-betbar')).toBe(false);
      if (typeof stop === 'function') stop(); stop = undefined;
    }
  });
});
