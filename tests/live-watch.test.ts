// A visitor who is not signed in watches the real site (0033): the live probe is made without an account, every read goes through the public_* functions
// (no account ids), changes arrive by asking again every few seconds, the visitor listens on the shared channel without being counted as online, and
// signing in or out switches between watching and playing without a simulated room in between.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => {
  const s = {
    visitorsAllowed: true, calls: [] as { fn: string; args: any }[], flips: [] as any[], chat: [] as any[], current: { rounds: [] as number[], bets: [] as any[] },
    channels: [] as { name: string; key: string; private: boolean; tracked: number; removed: boolean; fire: (event: string) => void; change: (payload: any) => void }[],
    signalsAllowed: false,                                               // like a database without 0034: the signal channel is refused
    tables: null as Record<string, any[]> | null, reads: [] as string[], // what a signed-in player's own table reads return (row-level security already applied)
  };
  const answer = (fn: string, args: any): any => {
    s.calls.push({ fn, args });
    if (fn === 'live_ready' || fn === 'rounds_ready') { if (!s.visitorsAllowed && !args?.__player) throw new Error('permission denied'); return true; }
    if (fn === 'public_lobbies') return { battles: [], flips: s.flips.map(f => ({ ...f })) };
    if (fn === 'public_chat') return s.chat.map(m => ({ ...m }));
    if (fn === 'public_live_battle') return { id: args.p_id, creator: null, seats: [], player_ids: [] };
    if (fn === 'public_round_bets') return [{ id: 1, round_id: args.p_round, user_id: null, display_name: 'Nova', lane: 'green', amount: '2', riding: '2', locked: '0', cashouts: [], done: false }];
    if (fn === 'public_current_bets') return { rounds: [...s.current.rounds], bets: s.current.bets.map(b => ({ ...b })) };
    if (fn === 'watch_round') return { round: { id: 9, game: args.p_game, status: 'betting' }, now: new Date().toISOString() };
    if (fn === 'claim_status') return { welcome: null, daily_case: null };
    throw new Error(`unexpected call ${fn}`);
  };
  const client = {
    channel: (name: string, opts?: any) => {
      const syncs: (() => void)[] = [], casts: Record<string, () => void> = {}, rows: ((p: any) => void)[] = [];
      const rec = { name, key: opts?.config?.presence?.key ?? '', private: !!opts?.config?.private, tracked: 0, removed: false, fire: (event: string) => casts[event]?.(), change: (p: any) => rows.forEach(h => h(p)) };
      s.channels.push(rec);
      const ch: any = {
        on: (type: string, f: any, h: any) => { if (type === 'presence' && f?.event === 'sync') syncs.push(h); if (type === 'broadcast') casts[f.event] = h; if (type === 'postgres_changes') rows.push(h); return ch; },
        subscribe: (cb?: (st: string) => void) => { cb?.(name === 'public-signals' && !s.signalsAllowed ? 'CHANNEL_ERROR' : 'SUBSCRIBED'); syncs.forEach(h => h()); return ch; },
        track: async () => { rec.tracked++; }, presenceState: () => ({}), send: async () => {},
      };
      ch.rec = rec;
      return ch;
    },
    removeChannel: async (ch: any) => { if (ch?.rec) ch.rec.removed = true; },
    from: (table: string) => {
      if (!s.tables) throw new Error('a visitor must not read tables with account ids');
      s.reads.push(table);
      const q: any = { select: () => q, eq: () => q, gt: () => q, order: () => q, limit: () => q, then: (ok: (v: any) => void) => ok({ data: (s.tables![table] ?? []).map(r => ({ ...r })), error: null }) };
      return q;
    },
  };
  return { s, answer, client };
});

vi.mock('../src/backend.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/backend.js')>()),
  backendEnabled: () => true,
  call: async (fn: string, args: any) => srv.answer(fn, args),
  getClient: async () => srv.client,
}));

import { getLiveBattle, initLive, isLive, isWatching, liveMe, myLiveFlips, onOnline, openLiveFlips, pollChanges, recentChat, stopLive, watchChat, watchFlips } from '../src/live.js';
import { advanceRound, roundBets, watchRoundBets } from '../src/rounds.js';
import { on } from '../src/state.js';

const flip = (o: any = {}) => ({ id: 1, creator: 'creator', creator_name: 'Nova', side: 'bolt', amount: 1, joiner: null, joiner_name: null, status: 'waiting', result: null, winner: null, server_hash: 'h', created_at: '', finished_at: null, ...o });
const fns = (): string[] => srv.s.calls.map(c => c.fn);
let lives: boolean[] = [], off: () => void = () => {}, run = 0;

beforeEach(async () => {
  vi.useFakeTimers();
  await initLive(`player-${++run}`);                                       // every test starts from a signed-in player, so its own probes are fresh
  await vi.advanceTimersByTimeAsync(10);
  Object.assign(srv.s, { visitorsAllowed: true, signalsAllowed: false, calls: [], flips: [], chat: [], current: { rounds: [], bets: [] }, channels: [], tables: null, reads: [] });
  lives = []; off = on('live', (v: boolean) => lives.push(v));
});
afterEach(() => { off(); vi.useRealTimers(); });

describe('a visitor', () => {
  it('watches when the database allows it: live is on, nobody is "me", and every read is a public one', async () => {
    await initLive('');
    expect(isLive()).toBe(true); expect(isWatching()).toBe(true); expect(liveMe()).toBe('');
    expect(fns()).toEqual(['live_ready', 'rounds_ready']);                   // no claims, no catch-up of "my" games
    srv.s.flips = [flip(), flip({ id: 2, status: 'done', result: 'star', winner: 'creator' })];
    expect((await openLiveFlips()).map(f => f.id)).toEqual([1]);
    expect(await myLiveFlips()).toEqual([]);
    srv.s.chat = [{ id: 5, display_name: 'Quill', body: 'gl', created_at: '' }];
    expect(await recentChat()).toEqual(srv.s.chat);
    expect(await getLiveBattle('b1')).toMatchObject({ id: 'b1', creator: null });
    expect(fns()).toEqual(expect.arrayContaining(['public_lobbies', 'public_chat', 'public_live_battle']));
  });

  it('listens on the shared channel without being counted as online', async () => {
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    const shared = srv.s.channels.filter(c => c.name === 'vaultrush-live');
    expect(shared).toHaveLength(1);
    expect(shared[0]!.key).toMatch(/^visitor-/);
    expect(shared[0]!.tracked).toBe(0);
    expect(srv.s.channels.filter(c => c.name === 'public-signals')).toMatchObject([{ private: true }]);   // and the change signals (0034), on the private topic
  });

  it('gets the online count even when it arrived before anyone listened (an empty room sends it only once)', async () => {
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    const seen: number[] = [];
    const stop = onOnline(n => seen.push(n));
    expect(seen).toEqual([0]);
    stop();
  });

  it('a database without 0033 refuses the probe and the site stays simulated', async () => {
    srv.s.visitorsAllowed = false;
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    expect(isLive()).toBe(false);
    expect(srv.s.channels).toHaveLength(0);
  });

  it('rounds: moved on with watch_round, bets read without account ids', async () => {
    await initLive('');
    expect((await advanceRound('double')).id).toBe(9);
    expect(fns()).toContain('watch_round'); expect(fns()).not.toContain('advance_round');
    const bets = await roundBets(9);
    expect(bets[0]).toMatchObject({ user_id: null, amount: 2, display_name: 'Nova' });
  });
});

describe('changes for a visitor, by asking again', () => {
  it('a lobby that changes or appears is reported; the first answer only sets the starting point', async () => {
    await initLive('');
    srv.s.flips = [flip()];
    const seen: [string, number, string][] = [];
    const stop = await watchFlips((ev, r) => seen.push([ev, r.id, r.status]));
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([]);
    srv.s.flips = [flip({ status: 'done', joiner_name: 'Quill', result: 'star', winner: 'joiner' }), flip({ id: 3 })];
    await vi.advanceTimersByTimeAsync(2600);
    expect(seen).toEqual([['UPDATE', 1, 'done'], ['INSERT', 3, 'waiting']]);
    stop();
    srv.s.flips = [flip({ id: 4 })];
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toHaveLength(2);                                            // stopped: nothing more
  });

  it('a bet that disappears from a round that is still current was cancelled; bets of a finished round just move on', async () => {
    await initLive('');
    const bet = (id: number, round: number) => ({ id, round_id: round, user_id: null, display_name: 'Nova', lane: '', amount: 1, riding: 1, locked: 0, cashouts: [], done: false });
    srv.s.current = { rounds: [10], bets: [bet(1, 10), bet(2, 10)] };
    const seen: [string, number][] = [];
    const stop = await watchRoundBets((ev, b) => seen.push([ev, b.id]));
    await vi.advanceTimersByTimeAsync(10);
    srv.s.current = { rounds: [10], bets: [bet(1, 10)] };
    await vi.advanceTimersByTimeAsync(1600);
    expect(seen).toEqual([['DELETE', 2]]);
    srv.s.current = { rounds: [11], bets: [bet(3, 11)] };
    await vi.advanceTimersByTimeAsync(1600);
    expect(seen).toEqual([['DELETE', 2], ['INSERT', 3]]);                    // bet 1 belonged to round 10, which is no longer current: not "deleted"
    stop();
  });

  it('with change signals (0034) a lobby change shows at once, and the clock slows to a safety net', async () => {
    srv.s.signalsAllowed = true;
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    srv.s.flips = [flip()];
    const seen: [string, number][] = [];
    const stop = await watchFlips((ev, r) => seen.push([ev, r.id]));
    await vi.advanceTimersByTimeAsync(800);
    const asks = (): number => fns().filter(f => f === 'public_lobbies').length;
    const before = asks();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asks()).toBe(before);                                             // no 2.5-second asking while signals arrive
    srv.s.flips = [flip(), flip({ id: 3 })];
    srv.s.channels.find(c => c.name === 'public-signals')!.fire('lobbies');
    await vi.advanceTimersByTimeAsync(200);
    expect(seen).toEqual([['INSERT', 3]]);                                   // asked right after the signal
    srv.s.channels.find(c => c.name === 'public-signals')!.fire('chat');   // another kind: lobbies are not asked again
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks()).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(asks()).toBe(before + 2);                                         // the slow safety-net clock
    stop();
  });

  it('a burst of signals asks once, not once per signal', async () => {
    srv.s.signalsAllowed = true;
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    let n = 0;
    const stop = pollChanges(async () => { n++; return []; }, (r: any) => r.id, () => '', () => {}, 2500, undefined, 'chat');
    await vi.advanceTimersByTimeAsync(800);
    const start = n;
    const sig = srv.s.channels.find(c => c.name === 'public-signals')!;
    for (let i = 0; i < 10; i++) sig.fire('chat');
    await vi.advanceTimersByTimeAsync(400);
    expect(n).toBe(start + 1);
    stop();
  });

  it('nothing is asked while the tab is hidden', async () => {
    let n = 0;
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const stop = pollChanges(async () => { n++; return []; }, (r: any) => r.id, () => '', () => {}, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(n).toBe(0);
    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(n).toBe(1);
    stop(); hidden.mockRestore();
  });
});

describe('a signed-in player reads other players\' rows without account ids (0039)', () => {
  const pub = (o: any = {}) => ({ id: 1, round_id: 9, user_id: null, display_name: 'Nova', lane: '', amount: '2', auto_cashout: null, riding: '2', locked: '0', cashouts: [], done: false, ...o });
  const signIn = async (): Promise<void> => { srv.s.signalsAllowed = true; await initLive('me-uid'); await vi.advanceTimersByTimeAsync(10); srv.s.calls = []; };

  it('the chat comes from public_chat, never from the table', async () => {
    await signIn();
    srv.s.tables = {};
    srv.s.chat = [{ id: 5, display_name: 'Quill', body: 'gl', created_at: '' }];
    expect((await recentChat()).map(m => m.body)).toEqual(['gl']);
    expect(fns()).toContain('public_chat');
    expect(srv.s.reads).toEqual([]);
  });

  it('new and removed chat messages arrive by change signal, read through public_chat', async () => {
    await signIn();
    srv.s.chat = [{ id: 5, display_name: 'Quill', body: 'gl', created_at: '', removed_at: null }];
    const added: number[] = [], changed: number[] = [];
    const stop = await watchChat(m => added.push(m.id), m => changed.push(m.id));
    await vi.advanceTimersByTimeAsync(800);
    expect(srv.s.channels.filter(c => c.name.startsWith('live-chat'))).toHaveLength(0);          // no row feed of the table, which would carry account ids
    srv.s.chat = [...srv.s.chat, { id: 6, display_name: 'Nova', body: 'hi', created_at: '', removed_at: null }];
    srv.s.channels.filter(c => c.name === 'public-signals').at(-1)!.fire('chat');
    await vi.advanceTimersByTimeAsync(300);
    expect(added).toEqual([6]);
    srv.s.chat = srv.s.chat.map(m => (m.id === 6 ? { ...m, body: '', removed_at: 'now' } : m));
    srv.s.channels.filter(c => c.name === 'public-signals').at(-1)!.fire('chat');
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toEqual([6]);
    stop();
  });

  it('a round\'s bets: everyone else without ids, the player\'s own bet in full from the table', async () => {
    await signIn();
    srv.s.tables = { round_bets: [{ id: 2, round_id: 9, user_id: 'me-uid', display_name: 'Anonymous', lane: '', amount: '5', auto_cashout: '2.5', riding: '5', locked: '0', cashouts: [], done: false }] };
    const bets = await roundBets(9);
    expect(bets.map(b => b.id)).toEqual([1, 2]);
    expect(bets[0]).toMatchObject({ user_id: null, display_name: 'Nova' });
    expect(bets[1]).toMatchObject({ user_id: 'me-uid', auto_cashout: 2.5, amount: 5 });
  });

  it('following the bets: other players by signal without ids, and the id-free copy of the player\'s own bet never replaces the full one', async () => {
    await signIn();
    srv.s.tables = { round_bets: [] };
    srv.s.current = { rounds: [9], bets: [pub()] };
    const seen: [string, number, string | null][] = [];
    const stop = await watchRoundBets((ev, b) => seen.push([ev, b.id, b.user_id]));
    await vi.advanceTimersByTimeAsync(800);
    // my own bet arrives through Realtime (row-level security lets through only my rows), in full
    srv.s.channels.filter(c => c.name.startsWith('live-round_bets')).at(-1)!.change({ eventType: 'INSERT', new: { id: 2, round_id: 9, user_id: 'me-uid', display_name: 'Anonymous', lane: '', amount: '5', auto_cashout: '2.5', riding: '5', locked: '0', cashouts: [], done: false }, old: {} });
    // then the signal: the public list now holds a new bet of someone else and the id-free copy of mine
    srv.s.current = { rounds: [9], bets: [pub(), pub({ id: 2, display_name: 'Anonymous', amount: '5', riding: '5' }), pub({ id: 3, display_name: 'Quill' })] };
    srv.s.channels.filter(c => c.name === 'public-signals').at(-1)!.fire('bets');
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toEqual([['INSERT', 2, 'me-uid'], ['INSERT', 3, null]]);
    stop();
  });
});

describe('signing in and out', () => {
  it('a visitor who signs in joins again as themselves (counted as online), and pages redraw once the probe answers', async () => {
    await initLive('');
    await vi.advanceTimersByTimeAsync(10);
    lives = [];
    await initLive('me-uid');
    await vi.advanceTimersByTimeAsync(10);
    expect(isWatching()).toBe(false); expect(liveMe()).toBe('me-uid');
    expect(lives).toEqual([true]);                                           // live stays on, but the person changed: pages redraw
    const shared = srv.s.channels.filter(c => c.name === 'vaultrush-live');
    expect(shared[0]!.removed).toBe(true);
    expect(shared.at(-1)).toMatchObject({ key: 'me-uid', tracked: 1 });
    const sig = srv.s.channels.filter(c => c.name === 'public-signals');
    expect(sig[0]!.removed).toBe(true);                                      // the visitor's own is closed,
    expect(sig.at(-1)).toMatchObject({ private: true, removed: false });     // and the player listens to the same signals: other players' rows are read without ids too (0039)
  });

  it('signing out carries on as a visitor without switching live play off in between', async () => {
    await initLive('me-uid');
    await vi.advanceTimersByTimeAsync(10);
    lives = [];
    stopLive();
    expect(liveMe()).toBe('');
    await vi.advanceTimersByTimeAsync(10);
    expect(isWatching()).toBe(true);
    expect(lives).toEqual([true]);
  });
});
