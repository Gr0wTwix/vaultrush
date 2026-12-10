// The phone fixes of 2026-11-21: the page scrolls to the arena or the reels when a battle or an opening starts (the phone styles are checked in mobile-css.test.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bringIntoView } from '../src/ui.js';

const node = (top: number): Element => ({ getBoundingClientRect: () => ({ top }) }) as unknown as Element;
function env(o: { small: boolean; calm?: boolean; scrollY?: number; height?: number }): ReturnType<typeof vi.fn> {
  const scrollTo = vi.fn();
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width') ? o.small : !!o.calm }));
  vi.stubGlobal('scrollTo', scrollTo); vi.stubGlobal('scrollY', o.scrollY ?? 100); vi.stubGlobal('innerHeight', o.height ?? 800);
  return scrollTo;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('bringIntoView', () => {
  it('on a phone, scrolls the page so the node sits just under the top bar', () => {
    const scrollTo = env({ small: true });
    bringIntoView(node(600));
    expect(scrollTo).toHaveBeenCalledWith({ top: 100 + 600 - 78, behavior: 'smooth' });
  });
  it('does not move the page on wide screens, or when the top of the node is already in view, or when there is no node', () => {
    let scrollTo = env({ small: false }); bringIntoView(node(600)); expect(scrollTo).not.toHaveBeenCalled();
    scrollTo = env({ small: true }); bringIntoView(node(200)); expect(scrollTo).not.toHaveBeenCalled();
    bringIntoView(null); bringIntoView(undefined); expect(scrollTo).not.toHaveBeenCalled();
  });
  it('scrolls without animation when the player asked for less motion, and never above the top of the page', () => {
    const scrollTo = env({ small: true, calm: true, scrollY: 0 });
    bringIntoView(node(40));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
  it('never throws, so a game cannot break because scrolling failed', () => {
    env({ small: true }); vi.stubGlobal('scrollTo', () => { throw new Error('no scrolling here'); });
    expect(() => bringIntoView(node(600))).not.toThrow();
  });
});

import { ROUND_PAUSE, roundPauseMs } from '../src/ui.js';
import { state } from '../src/state.js';

describe('the pause between battle rounds', () => {
  it('rests long enough to read what was pulled, longer on slower speeds, and the old 400 ms is gone', () => {
    expect(ROUND_PAUSE.normal).toBeGreaterThan(ROUND_PAUSE.fast); expect(ROUND_PAUSE.fast).toBeGreaterThan(ROUND_PAUSE.turbo);
    expect(ROUND_PAUSE.turbo).toBeGreaterThanOrEqual(800); expect(ROUND_PAUSE.normal).toBeGreaterThanOrEqual(2000);
    for (const s of ['normal', 'fast', 'turbo'] as const) { state.speed = s; expect(roundPauseMs()).toBe(ROUND_PAUSE[s]); }
    (state as { speed: string }).speed = 'unknown'; expect(roundPauseMs()).toBe(ROUND_PAUSE.normal);
  });
});

// ---- the bet bar: on a phone a game's stake field and main button stay within reach ---------------------------------------------------
import { dockBetBar, keyboardInset } from '../src/betbar.js';

describe('the bet bar', () => {
  const phone = (small: boolean): { fire: () => void; set: (v: boolean) => void } => {
    const listeners = new Set<() => void>(); let now = small;
    vi.stubGlobal('matchMedia', (q: string) => ({ get matches() { return q.includes('max-width') ? now : false; }, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) }));
    return { fire: () => listeners.forEach(f => f()), set: v => { now = v; } };
  };
  const page = (): HTMLElement => {
    document.body.innerHTML = `<main id="view"><div class="panel controls"><div class="field" id="stake"><label for="amt">Bet amount</label><input id="amt" value="1"></div><p id="between">Risk</p><button id="go">Place bet</button></div><section id="stage">stage</section></main>`;
    return document.getElementById('view')!;
  };
  afterEach(() => { document.body.innerHTML = ''; document.body.className = ''; });

  it('on a phone moves the same elements (not copies) into one bar at the end of the page area, in the order given', () => {
    phone(true);
    const view = page(), stake = view.querySelector('#stake')!, go = view.querySelector('#go') as HTMLButtonElement;
    let clicks = 0; go.onclick = () => { clicks++; };
    dockBetBar(view, [stake, go]);
    const bar = view.lastElementChild!;
    expect(bar.classList.contains('betbar')).toBe(true);
    expect(bar.getAttribute('role')).toBe('group'); expect(bar.getAttribute('aria-label')).toBeTruthy();
    expect([...bar.children]).toEqual([stake, go]);                                  // the very same nodes
    expect(document.querySelectorAll('#amt')).toHaveLength(1);                       // one stake field: nothing that could disagree
    go.click(); expect(clicks).toBe(1);                                              // what was wired before still works
    expect(view.querySelector('.controls #between')).not.toBeNull();                 // everything else stays where it was
    expect(document.body.classList.contains('has-betbar')).toBe(true);
  });
  it('on a wide screen leaves the page exactly as it is', () => {
    phone(false);
    const view = page(), before = view.innerHTML;
    dockBetBar(view, [view.querySelector('#stake'), view.querySelector('#go')]);
    expect(view.innerHTML).toBe(before);
    expect(document.body.classList.contains('has-betbar')).toBe(false);
  });
  it('puts everything back in its own place when the screen gets wide, and docks again when it gets narrow', () => {
    const mq = phone(true);
    const view = page(), order = (): string[] => [...view.querySelectorAll('.controls > *')].map(e => e.id);
    dockBetBar(view, [view.querySelector('#stake'), view.querySelector('#go')]);
    expect(order()).toEqual(['between']);
    mq.set(false); mq.fire();
    expect(order()).toEqual(['stake', 'between', 'go']);
    expect(view.querySelector('.betbar')).toBeNull();
    expect(document.body.classList.contains('has-betbar')).toBe(false);
    mq.set(true); mq.fire();
    expect(order()).toEqual(['between']);
    expect([...view.querySelector('.betbar')!.children].map(e => e.id)).toEqual(['stake', 'go']);
  });
  it('leaving the page removes the bar, the body mark and its listeners', () => {
    const mq = phone(true);
    const view = page();
    const undock = dockBetBar(view, [view.querySelector('#stake'), view.querySelector('#go')]);
    undock();
    expect(document.querySelector('.betbar')).toBeNull();
    expect(document.body.classList.contains('has-betbar')).toBe(false);
    mq.set(false); mq.fire(); mq.set(true); mq.fire();                                // nothing listens any more
    expect(document.querySelector('.betbar')).toBeNull();
  });
  it('ignores parts a page does not have, and does nothing when there is nothing to dock', () => {
    phone(true);
    const view = page();
    dockBetBar(view, [null, undefined]);
    expect(view.querySelector('.betbar')).toBeNull();
    dockBetBar(view, [null, view.querySelector('#go')]);
    expect([...view.querySelector('.betbar')!.children].map(e => e.id)).toEqual(['go']);
  });
  it('rises above the on-screen keyboard: the part of the screen the keyboard covers is what lifts the bar', () => {
    expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);                 // no keyboard
    expect(keyboardInset(844, { height: 508, offsetTop: 0 })).toBe(336);               // a 336 px keyboard
    expect(keyboardInset(844, { height: 508, offsetTop: 120 })).toBe(216);             // the page was panned up by 120 px
    expect(keyboardInset(844, { height: 800, offsetTop: 0 })).toBe(0);                 // a browser bar sliding in is not a keyboard
    expect(keyboardInset(844, null)).toBe(0);
  });
});
