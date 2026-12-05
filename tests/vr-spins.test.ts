// VaultRush Spins (0037): a special drop (1% chance or less in its case) lands on the VaultRush tile first; the option travels with a live battle.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ calls: [] as [string, any][] }));
vi.mock('../src/backend.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/backend.js')>()),
  call: async (fn: string, args: any) => { srv.calls.push([fn, args]); return fn === 'create_live_battle' ? { id: 'b-1', speed: 'normal' } : true; },
}));

import { spinReel, vrTileHtml } from '../src/ui.js';
import { createLiveBattle } from '../src/live.js';
import { CASES } from '../src/data.js';
import { VR_CHANCE } from '../src/views/battles.js';

beforeEach(() => { vi.useFakeTimers(); srv.calls = []; document.body.innerHTML = ''; });
afterEach(() => { vi.useRealTimers(); });

describe('the VaultRush tile', () => {
  it('takes the winning place on the reel of a special pull, and the reel settles on it', async () => {
    const host = document.createElement('div'); document.body.append(host);
    const pool = CASES[0]!.entries, item = pool[0]!.item;
    const done = spinReel(host, pool, item, { axis: 'y', duration: 50, total: 20, winIndex: 15, sound: false, exact: true, special: true });
    const cells = host.querySelectorAll('.reel-cell');
    expect(cells[15]!.classList.contains('vr-cell')).toBe(true);
    expect(host.querySelectorAll('.vr-cell')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000); await done;
    expect(cells[15]!.classList.contains('reel-won')).toBe(true);
    expect(vrTileHtml()).toContain('/brand/mark.svg');
  });
  it('with the option on, the special items passing by show as VaultRush tiles, but a normal pull never lands on one', async () => {
    const host = document.createElement('div'); document.body.append(host);
    const all = CASES[0]!.entries, rare = { ...all[0]!, chance: 0.005, weight: 0.005 }, common = { ...all[all.length - 1]!, chance: 0.995, weight: 0.995 };
    const rnd = vi.spyOn(Math, 'random').mockReturnValue(0.001);   // every filler draws the rare item
    let done = spinReel(host, [rare, common], common.item, { axis: 'y', duration: 50, total: 20, winIndex: 15, sound: false, exact: true, vrChance: VR_CHANCE });
    expect(host.querySelectorAll('.vr-cell')).toHaveLength(19);
    expect(host.querySelectorAll('.reel-cell')[15]!.classList.contains('vr-cell')).toBe(false);
    await vi.advanceTimersByTimeAsync(2000); await done;
    done = spinReel(host, [rare, common], common.item, { axis: 'y', duration: 50, total: 20, winIndex: 15, sound: false, exact: true });
    expect(host.querySelectorAll('.vr-cell')).toHaveLength(0);                                        // option off: plain items
    await vi.advanceTimersByTimeAsync(2000); await done;
    rnd.mockRestore();
  });
  it('a special drop is one with a chance of 1% or less', () => {
    expect(VR_CHANCE).toBe(0.01);
    expect(CASES.some(c => c.entries.some(e => e.chance <= VR_CHANCE))).toBe(true);
  });
});

describe('the option travels with a live battle', () => {
  it('on is the default and needs no extra call; off is told to the database right after creating', async () => {
    await createLiveBattle(['starter'], '1v1', 'normal', 'normal', true);
    expect(srv.calls.map(c => c[0])).toEqual(['create_live_battle']);
    srv.calls = [];
    const r = await createLiveBattle(['starter'], '1v1', 'normal', 'fast', false);
    expect(srv.calls.map(c => c[0])).toEqual(['create_live_battle', 'set_battle_speed', 'set_battle_spins']);
    expect(srv.calls[2]![1]).toEqual({ p_id: 'b-1', p_on: false });
    expect(r.vr_spins).toBe(false);
  });
});
