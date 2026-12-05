// Battle spectating from the lobby (0035 work): besides the open battles, the lobby lists the battles that are running (Watch) and the ones that
// just finished (Replay, with the winner), so anyone can find a battle to watch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ rows: [] as any[] }));
vi.mock('../src/live.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/live.js')>()),
  isLive: () => true,
  liveMe: () => '',
  openLiveBattles: async () => [],
  watchableLiveBattles: async () => srv.rows.map(r => ({ ...r })),
  watchBattles: async () => () => {},
}));

import { renderList } from '../src/views/battles.js';
import { CASES } from '../src/data.js';

const seat = (name: string, bot = false) => ({ uid: null, name, bot });
const battle = (o: any) => ({ id: '11111111-1111-4111-8111-111111111111', creator: null, case_ids: [CASES[0]!.id, CASES[1]!.id], format: '1v1', mode: 'normal',
  seats: [seat('Nova'), seat('Quill')], player_ids: [], status: 'running', server_hash: 'h', client_seed: 'cs', created_at: '', started_at: new Date(Date.now() - 20_000).toISOString(), outcome: null, ...o });
let el: HTMLElement, stop: (() => void) | void;
beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = '<div id="toasts"></div>'; el = document.createElement('main'); document.body.append(el); });
afterEach(() => { if (typeof stop === 'function') stop(); vi.useRealTimers(); });

describe('the lobby', () => {
  it('lists running battles to watch and finished ones to replay, with the winner', async () => {
    srv.rows = [battle({}), battle({ id: '22222222-2222-4222-8222-222222222222', outcome: { winners: [1], totals: [1, 2], pot: 12.5 } })];
    stop = renderList(el);
    await vi.advanceTimersByTimeAsync(50);
    const rows = [...el.querySelectorAll('#watchList .bt2-lobby')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toMatch(/Running · started 20 s ago/);
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('/battle/11111111-1111-4111-8111-111111111111');
    expect(rows[0]!.querySelector('a')!.textContent).toBe('Watch');
    expect(rows[1]!.textContent).toMatch(/Finished · Quill won/);
    expect(rows[1]!.querySelector('a')!.textContent).toBe('Replay');
  });
  it('says so when nothing has run lately', async () => {
    srv.rows = [];
    stop = renderList(el);
    await vi.advanceTimersByTimeAsync(50);
    expect(el.querySelector('#watchList')!.textContent).toMatch(/No battle has run in the last 30 minutes/);
  });
});
