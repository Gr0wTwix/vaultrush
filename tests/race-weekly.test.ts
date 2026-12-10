// The weekly race on the page (the database side is tests/weekly-race-db.test.ts): the week's edges match the database's (Monday 00:00 UTC),
// the browser-only demo adds up its simulated players and says they are simulated, a site with a database shows what the database answers
// and nothing made up, and an empty week or a missing answer is said plainly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ backend: false, weekly: null as any, fail: false, calls: [] as string[] }));
vi.mock('../src/backend.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/backend.js')>()),
  backendEnabled: () => srv.backend,
  call: async (fn: string) => { srv.calls.push(fn); if (fn === 'weekly_race') { if (srv.fail) throw new Error('Could not find the function public.weekly_race'); return srv.weekly; } throw new Error(`unexpected ${fn}`); },
}));

import { DAY, resetAccount, setAuthed, state } from '../src/state.js';
import { demoWeek, msToWeekEnd, weekLabel, weekStart } from '../src/race.js';
import { render } from '../src/views/leaderboard.js';

const WED = Date.UTC(2026, 11, 9, 15, 30);          // Wednesday 9 December 2026, 15:30 UTC
let el: HTMLElement, stop: (() => void) | undefined;
const mount = async (): Promise<void> => { document.body.innerHTML = '<main id="view"></main>'; el = document.getElementById('view')!; stop = render(el) as () => void; await vi.advanceTimersByTimeAsync(20); };
const weekly = async (): Promise<void> => { (el.querySelector('[data-tab="weekly"]') as HTMLElement).click(); await vi.advanceTimersByTimeAsync(20); };
/** Each row as "place name wagered" (the name without the avatar's initial). */
const rows = (): string[] => [...el.querySelectorAll('#weekRows tr')].map(r => [...r.children].map(td => ((td.classList.contains('user-cell') ? td.querySelector(':scope > span:last-child') : td)!.textContent ?? '').replace(/\s+/g, ' ').trim()).join(' '));

beforeEach(() => { vi.useFakeTimers({ now: WED }); Object.assign(srv, { backend: false, weekly: null, fail: false, calls: [] }); resetAccount(); });
afterEach(() => { stop?.(); stop = undefined; document.body.innerHTML = ''; setAuthed(true); vi.useRealTimers(); });

describe('the week', () => {
  it('starts on Monday 00:00 UTC, whatever the day', () => {
    const monday = Date.UTC(2026, 11, 7);
    expect(weekStart(WED)).toBe(monday);
    expect(weekStart(monday)).toBe(monday);                                            // the first instant belongs to the new week
    expect(weekStart(monday - 1)).toBe(monday - 7 * DAY);                              // Sunday 23:59:59.999 to the old one
    expect(weekStart(Date.UTC(2026, 11, 13, 23, 59))).toBe(monday);                    // Sunday evening
    expect(weekStart(Date.UTC(2027, 0, 1, 12))).toBe(Date.UTC(2026, 11, 28));          // across the new year
  });
  it('knows how long is left and names its days', () => {
    expect(msToWeekEnd(WED)).toBe(Date.UTC(2026, 11, 14) - WED);
    expect(weekLabel(Date.UTC(2026, 11, 7))).toBe('Mon 7 Dec to Sun 13 Dec');
    expect(weekLabel(Date.UTC(2026, 11, 28))).toBe('Mon 28 Dec to Sun 3 Jan');
  });
});

describe('the demo board (a site without a database)', () => {
  it('adds up the simulated players\' days of this week and marks the board as simulated', () => {
    const b = demoWeek(WED);
    expect(b.simulated).toBe(true);
    expect(b.startsAt).toBe(Date.UTC(2026, 11, 7)); expect(b.endsAt).toBe(Date.UTC(2026, 11, 14));
    expect(b.top.length).toBeGreaterThan(5);
    expect(b.top.map(r => r.rank)).toEqual(b.top.map((_, i) => i + 1));
    for (let i = 1; i < b.top.length; i++) expect(b.top[i - 1]!.wagered).toBeGreaterThanOrEqual(b.top[i]!.wagered);
    expect(demoWeek(WED).top).toEqual(b.top);                                          // the same on every look
    expect(demoWeek(WED + DAY).top[0]!.wagered).toBeGreaterThan(b.top[0]!.wagered);    // and it grows through the week
    expect(b.prizes).toEqual([]);
  });
  it('counts what this browser staked this week, and nothing from last week', () => {
    setAuthed(true); state.name = 'Mirage';
    state.rg.days['2026-12-07'] = { staked: 40, wagered: 40, paid: 0 };
    state.rg.days['2026-12-09'] = { staked: 10.5, wagered: 10.5, paid: 0 };
    state.rg.days['2026-12-06'] = { staked: 999, wagered: 999, paid: 0 };              // Sunday of last week
    const b = demoWeek(WED);
    expect(b.me).toMatchObject({ wagered: 50.5 });
    expect(b.top.filter(r => r.me)).toHaveLength(1);
  });
});

describe('the race page', () => {
  it('opens on the daily race and has a Daily / Weekly switch that says which one is shown', async () => {
    await mount();
    const tabs = [...el.querySelectorAll('.race-tabs button')] as HTMLElement[];
    expect(tabs.map(t => t.textContent)).toEqual(['Daily', 'Weekly']);
    expect(tabs.map(t => t.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(el.querySelector('#weekRows')).toBeNull();
    await weekly();
    expect([...el.querySelectorAll('.race-tabs button')].map(t => t.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(el.querySelector('#weekRows')).not.toBeNull();
    expect(document.activeElement?.getAttribute('data-tab')).toBe('weekly');           // the keyboard stays on the switch
  });
  it('in the demo: the week\'s dates, the time left, simulated players marked as simulated, and no prize promised', async () => {
    setAuthed(false);
    await mount(); await weekly();
    expect(el.querySelector('.race-week')!.textContent).toBe('Mon 7 Dec to Sun 13 Dec');
    expect(el.querySelector('#cd')!.textContent).toMatch(/Ends in\s*4d 08h (30m 00s|29m 59s)/);
    expect(el.querySelector('.race-demo')!.textContent).toMatch(/simulated/i);
    expect(rows().length).toBe(10);
    expect(el.textContent).toMatch(/no prize pool/i);
    expect(srv.calls).toEqual([]);                                                     // nothing is asked without a database
  });
  it('with a database: exactly what the database answers, the player\'s own row marked, nothing simulated', async () => {
    srv.backend = true;
    srv.weekly = { starts_at: '2026-12-07T00:00:00Z', ends_at: '2026-12-14T00:00:00Z', now: new Date(WED).toISOString(), prizes: [], players: 3,
      top: [{ rank: 1, name: '<b>Nova</b>', wagered: 300, me: false }, { rank: 2, name: 'Anonymous', wagered: 200, me: true }, { rank: 3, name: 'Quill', wagered: 120, me: false }],
      me: { rank: 2, wagered: 200 }, last: [{ rank: 1, name: 'Mirage', wagered: 900 }] };
    await mount(); await weekly();
    expect(srv.calls).toContain('weekly_race');
    expect(rows()).toEqual(['1 <b>Nova</b> 300.00', '2 Anonymous (you) 200.00', '3 Quill 120.00']);
    expect(el.querySelector('#weekRows b, #weekRows script')).toBeNull();              // a name is shown as text
    expect(el.querySelector('#weekRows tr.mine')!.textContent).toContain('Anonymous');
    expect(el.querySelector('.race-demo')!.textContent).not.toMatch(/simulated/i);
    expect(el.querySelector('.week-last')!.textContent).toContain('Mirage');
  });
  it('a player below the listed rows still sees their own place', async () => {
    srv.backend = true; setAuthed(true); state.name = 'Mirage';
    srv.weekly = { starts_at: '2026-12-07T00:00:00Z', ends_at: '2026-12-14T00:00:00Z', now: new Date(WED).toISOString(), prizes: [], players: 60,
      top: Array.from({ length: 50 }, (_, i) => ({ rank: i + 1, name: `P${i + 1}`, wagered: 1000 - i, me: false })), me: { rank: 57, wagered: 12.5 }, last: [] };
    await mount(); await weekly();
    expect(rows()).toHaveLength(11);
    expect(rows()[10]).toMatch(/^57 Mirage \(you\) 12\.50/);
  });
  it('an empty week says so; a visitor is asked to sign in', async () => {
    srv.backend = true; setAuthed(false);
    srv.weekly = { starts_at: '2026-12-07T00:00:00Z', ends_at: '2026-12-14T00:00:00Z', now: new Date(WED).toISOString(), prizes: [], players: 0, top: [], me: null, last: [] };
    await mount(); await weekly();
    expect(rows()).toEqual(['No wagers yet this week. The first finished game takes first place.']);
    expect(el.querySelector('.guest-card')).not.toBeNull();
    expect(el.querySelector('.week-last')).toBeNull();
  });
  it('when the database does not answer: says the weekly race is not available, and shows no made-up board', async () => {
    srv.backend = true; srv.fail = true;
    await mount(); await weekly();
    expect(el.textContent).toMatch(/weekly race is not available right now/i);
    expect(el.querySelector('#weekRows')).toBeNull();
    expect(el.textContent).not.toMatch(/simulated/i);
  });
});
