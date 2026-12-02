// Made-up activity and the Triple Green pot exist only in browser-only play. Once live play is on, the drops strip and the bets table
// show only real players (the made-up entries are removed at once), and the pot, which the database neither keeps nor pays, is hidden.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ live: false, wallet: false, rounds: false }));
vi.mock('../src/live.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/live.js')>()), isLive: () => srv.live, roundsOn: () => srv.rounds }));
vi.mock('../src/wallet.js', async importOriginal => ({ ...(await importOriginal<typeof import('../src/wallet.js')>()), serverWallet: () => srv.wallet }));

import { bets, drops, pushBet, startFeed } from '../src/feed.js';
import { emit, on } from '../src/state.js';
import { potOn } from '../src/views/double.js';

beforeEach(() => { vi.useFakeTimers(); Object.assign(srv, { live: false, wallet: false, rounds: false }); });
afterEach(() => { vi.useRealTimers(); });

describe('made-up activity', () => {
  it('fills the strip without a database, and is removed as soon as live play switches on; real bets stay', async () => {
    startFeed();
    expect(drops.length).toBeGreaterThan(0); expect(drops.every(d => d.sim)).toBe(true);
    pushBet({ user: 'Nova', game: 'Crash', amount: 2, multi: 2, payout: 4, mine: false });          // a real player's bet
    let resets = 0; const off = on('feed-reset', () => { resets++; });
    srv.live = true; emit('live', true);
    expect(drops).toHaveLength(0);
    expect(bets.map(b => b.user)).toEqual(['Nova']);
    expect(resets).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);                                                      // and nothing new is made up while live
    expect(drops).toHaveLength(0); expect(bets).toHaveLength(1);
    off();
  });
});

describe('the Triple Green pot', () => {
  it('shows only in browser-only play', () => {
    expect(potOn()).toBe(true);
    srv.wallet = true; expect(potOn()).toBe(false);                                                 // a cloud account: the server would not pay it
    srv.wallet = false; srv.rounds = true; expect(potOn()).toBe(false);                             // shared rounds: every browser would show its own pot
  });
});
