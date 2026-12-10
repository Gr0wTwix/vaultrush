// @vitest-environment node
// Migration 0038: five ways the money functions could be got around, each tried here against the real migrations in PGlite.
//   1. Rotating the secret seed during an open Mines game showed where its mines are.
//   2. A Crash bet with an automatic cash-out could still be cashed out by hand at a higher multiplier (the automatic one was free insurance).
//   3. A refunded stake (cancelled Mines game, coinflip, battle seat, Crash bet, expired lobby) kept its wagered total, level and rakeback.
//   4. An upgrade staked with items only skipped the betting gate, so self-exclusion and breaks did not stop it.
//   5. The older instant Crash bet (place_bet) had its own copy of the gate without the newer limits.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';
import { CRASH_GROWTH, floatsFor } from '../src/fair.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 });

const HOST = '99999999-9999-4999-8999-999999999999';
const TERMS = '2026-11-21';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system',
  '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals', '0035_social', '0036_battle_speed', '0037_vaultrush_spins', '0038_money_rule_fixes'];
let db: PGlite;

const PRELUDE = `
  create schema extensions; create schema auth;
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, banned_until timestamptz);
  create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create publication supabase_realtime;
  insert into auth.users (id, email) values ('${HOST}', 'host@example.com');
`;
async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal: 'aal1' })}', false), set_config('request.headers', '{}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = []): Promise<any> =>
  as(uid, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const fails = async (p: Promise<unknown>, msg: string) => { await expect(p).rejects.toThrow(msg); };
const bal = async (uid: string): Promise<number> => Number((await sql(`select balance from public.wallets where user_id = $1`, [uid]))[0].balance);
const fund = (uid: string, n: number) => sql(`update public.wallets set balance = $2 where user_id = $1`, [uid, n]);

let players = 0;
/** A new player with their own wallet, so no test sees what another one left behind. */
async function player(balance: number): Promise<string> {
  const id = randomUUID();
  await sql(`insert into auth.users (id, email) values ($1, $2)`, [id, `p${++players}@example.com`]);
  await rpc(id, 'complete_signup', [`Player ${players}`, TERMS, true]);
  await fund(id, balance);
  return id;
}
/** What a stake earns besides the game itself: the wagered total (which the level comes from) and the three rakeback pools. */
const earned = async (uid: string): Promise<{ wagered: number; instant: number; daily: number; weekly: number }> => {
  const w = (await sql(`select wagered from public.wallets where user_id = $1`, [uid]))[0];
  const r = (await sql(`select rb_instant, rb_daily, rb_weekly from public.player_rewards where user_id = $1`, [uid]))[0] ?? {};
  return { wagered: Number(w.wagered), instant: Number(r.rb_instant ?? 0), daily: Number(r.rb_daily ?? 0), weekly: Number(r.rb_weekly ?? 0) };
};
const level = async (uid: string): Promise<number> => Number((await sql(`select public.player_level($1) as l`, [uid]))[0].l);

// ---- shared Crash rounds, moved through time by hand ----
const advance = async (game: string): Promise<any> => (await rpc(HOST, 'advance_round', [game])).round;
const freshRound = async (game: string): Promise<any> => { await sql(`update public.game_rounds set status = 'finished', finished_at = now() - interval '1 day' where game = $1`, [game]); return advance(game); };
const crashOf = async (id: number): Promise<number> => {
  const seed = (await sql(`select server_seed from public.game_round_secrets where round_id = $1`, [id]))[0].server_seed as string;
  const f = (await floatsFor(seed, String(id), 0, 1))[0]!;
  return Math.min(10000, Math.max(1, Math.floor((100 * 0.97) / (1 - f)) / 100));
};
const crashRound = async (ok: (cp: number) => boolean): Promise<{ r: any; cp: number }> => {
  for (let i = 0; i < 200; i++) { const r = await freshRound('crash'); const cp = await crashOf(r.id); if (ok(cp)) return { r, cp }; }
  throw new Error('no suitable round');
};
const startedAgo = (id: number, secs: number) => sql(`update public.game_rounds set betting_ends_at = now() - make_interval(secs => $2) where id = $1`, [id, secs]);
const crashSecs = (mult: number): number => Math.log(mult) / CRASH_GROWTH / 1000;

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  await rpc(HOST, 'complete_signup', ['Host', TERMS, true]);
});
afterAll(async () => { await db?.close(); });

// ============================ 1. the seed of an open Mines game ====================================================================
describe('rotating the seed while a Mines game is open', () => {
  it('is refused, so the seed that placed the mines stays secret until the game is over', async () => {
    const p = await player(100);
    const g = await rpc(p, 'mines_start', [1, 25, 3]);
    await fails(rpc(p, 'rotate_seed'), 'game_in_progress');
    expect(await sql(`select 1 from public.seed_pairs where user_id = $1 and status = 'revealed'`, [p])).toHaveLength(0);
    expect((await sql(`select status from public.mines_games where id = $1`, [g.game]))[0].status).toBe('active');
  });
  it('works again once the game is finished, and the revealed seed reproduces that game\'s mines', async () => {
    const p = await player(100);
    const g = await rpc(p, 'mines_start', [1, 25, 3]);
    const bombs = (await sql(`select bombs from public.mines_secrets where game_id = $1`, [g.game]))[0].bombs as number[];
    const safe = [...Array(25).keys()].find(t => !bombs.includes(t))!;
    await rpc(p, 'mines_pick', [g.game, safe]);
    await rpc(p, 'mines_cashout', [g.game]);
    const out = await rpc(p, 'rotate_seed');
    expect(out.server_seed).toMatch(/^[0-9a-f]{64}$/);
    const again = (await sql(`select public.mine_positions(public.fair_floats($1, $2, $3, 24), 3, 25) as b`, [out.server_seed, out.client_seed, g.nonce]))[0].b as number[];
    expect([...again].sort((a, b) => a - b)).toEqual([...bombs].sort((a, b) => a - b));
  });
  it('first settles a game left open for more than a day, then rotates', async () => {
    const p = await player(100);
    const g = await rpc(p, 'mines_start', [10, 25, 3]);
    await sql(`update public.mines_games set created_at = now() - interval '2 days' where id = $1`, [g.game]);
    const out = await rpc(p, 'rotate_seed');
    expect(out.server_seed).toMatch(/^[0-9a-f]{64}$/);
    expect((await sql(`select status from public.mines_games where id = $1`, [g.game]))[0].status).toBe('cancelled');
    expect(await bal(p)).toBe(100);
  });
});

// ============================ 2. Crash: the automatic cash-out binds ===============================================================
describe('a Crash bet with an automatic cash-out', () => {
  it('cannot be cashed out by hand above it: once the multiplier has passed the automatic one, the whole bet leaves at the automatic one', async () => {
    const p = await player(100);
    const { r } = await crashRound(cp => cp > 4);
    await rpc(p, 'crash_place_bet', [r.id, 10, 1.5, false]);
    await startedAgo(r.id, crashSecs(3));                                  // the multiplier is now about 3, twice the automatic cash-out
    const c = await rpc(p, 'crash_cashout', [r.id, 1]);
    expect(Number(c.mult)).toBe(1.5);
    expect(Number(c.got)).toBe(15);
    expect(c.done).toBe(true);
    expect(await bal(p)).toBe(105);
  });
  it('takes the whole bet out at the automatic multiplier even when only a share was asked for', async () => {
    const p = await player(100);
    const { r } = await crashRound(cp => cp > 4);
    await rpc(p, 'crash_place_bet', [r.id, 10, 1.5, false]);
    await startedAgo(r.id, crashSecs(3));
    const c = await rpc(p, 'crash_cashout', [r.id, 0.25]);
    expect(Number(c.take)).toBe(10); expect(Number(c.got)).toBe(15); expect(c.done).toBe(true); expect(Number(c.riding)).toBe(0);
  });
  it('is not paid a second time when the round ends', async () => {
    const p = await player(100);
    const { r, cp } = await crashRound(x => x > 4);
    await rpc(p, 'crash_place_bet', [r.id, 10, 2, false]);
    await startedAgo(r.id, crashSecs(3));
    await rpc(p, 'crash_cashout', [r.id, 1]);
    await startedAgo(r.id, crashSecs(cp) + 1); await advance('crash');
    expect(await bal(p)).toBe(110);
    const b = (await sql(`select amount, payout from public.bets where user_id = $1 and game = 'crash'`, [p]));
    expect(b).toHaveLength(1); expect(Number(b[0].payout)).toBe(20);
  });
  it('can still be cashed out by hand, in parts too, below the automatic multiplier', async () => {
    const p = await player(100);
    const { r } = await crashRound(cp => cp > 6);
    await rpc(p, 'crash_place_bet', [r.id, 10, 5, false]);
    await startedAgo(r.id, crashSecs(2));
    const half = await rpc(p, 'crash_cashout', [r.id, 0.5]);
    expect(Number(half.take)).toBe(5); expect(half.done).toBe(false);
    expect(Number(half.mult)).toBeGreaterThanOrEqual(2); expect(Number(half.mult)).toBeLessThan(2.2);
    await startedAgo(r.id, crashSecs(5.5));                                // past the automatic 5 now: the rest leaves at exactly 5
    const rest = await rpc(p, 'crash_cashout', [r.id, 0.5]);
    expect(Number(rest.mult)).toBe(5); expect(Number(rest.take)).toBe(5); expect(Number(rest.got)).toBe(25); expect(rest.done).toBe(true);
  });
  it('without an automatic cash-out a hand cash-out pays the live multiplier, as before', async () => {
    const p = await player(100);
    const { r } = await crashRound(cp => cp > 4);
    await rpc(p, 'crash_place_bet', [r.id, 10, null, false]);
    await startedAgo(r.id, crashSecs(3));
    const c = await rpc(p, 'crash_cashout', [r.id, 1]);
    expect(Number(c.mult)).toBeGreaterThanOrEqual(3); expect(Number(c.mult)).toBeLessThan(3.3);
  });
});

// ============================ 3. a refund takes back what the stake earned =========================================================
describe('a refunded stake', () => {
  const before = { wagered: 0, instant: 0, daily: 0, weekly: 0 };
  /** Stake, check that it counted, take it back, check that nothing is left of it. */
  async function roundTrip(p: string, stake: () => Promise<unknown>, refund: () => Promise<unknown>, amount: number): Promise<void> {
    const start = await bal(p);
    await stake();
    const mid = await earned(p);
    expect(mid.wagered, 'the stake counted while it was in play').toBe(amount);
    expect(mid.instant).toBeGreaterThan(0);
    await refund();
    expect(await bal(p), 'the coins are back').toBe(start);
    expect(await earned(p), 'wagered and rakeback are back where they were').toEqual(before);
    expect(await level(p)).toBe(0);
  }
  it('Mines: cancelling before the first tile', async () => {
    const p = await player(1000); let g: any;
    await roundTrip(p, async () => { g = await rpc(p, 'mines_start', [400, 25, 3]); }, () => rpc(p, 'mines_cancel', [g.game]), 400);
  });
  it('Mines: a game left untouched for a day and settled as cancelled', async () => {
    const p = await player(1000); let g: any;
    await roundTrip(p, async () => { g = await rpc(p, 'mines_start', [400, 25, 3]); },
      async () => { await sql(`update public.mines_games set created_at = now() - interval '2 days' where id = $1`, [g.game]); await rpc(p, 'mines_active'); }, 400);
  });
  it('Coinflip: the creator cancels the open flip', async () => {
    const p = await player(1000); let f: any;
    await roundTrip(p, async () => { f = await rpc(p, 'create_live_coinflip', ['bolt', 400]); }, () => rpc(p, 'cancel_live_coinflip', [f.id]), 400);
  });
  it('Coinflip and battle: a lobby nobody joined is closed after the waiting time', async () => {
    const p = await player(1000);
    const cost = Number((await sql(`select public.battle_cost('{starter}') as c`))[0].c);
    await roundTrip(p, async () => { await rpc(p, 'create_live_coinflip', ['bolt', 400]); await rpc(p, 'create_live_battle', ['{starter}', '1v1', 'normal']); },
      async () => {
        await sql(`update public.live_coinflips set created_at = now() - interval '1 day' where creator = $1`, [p]);
        await sql(`update public.live_battles set created_at = now() - interval '1 day' where creator = $1`, [p]);
        await rpc(p, 'wallet_me', [false]);
      }, 400 + cost);
  });
  it('Battle: the creator cancels, and everyone seated gets a clean refund', async () => {
    const p = await player(1000), q = await player(1000); let b: any;
    const cost = Number((await sql(`select public.battle_cost('{starter}') as c`))[0].c);
    await roundTrip(p, async () => { b = await rpc(p, 'create_live_battle', ['{starter}', '1v1v1', 'normal']); await rpc(q, 'join_live_battle', [b.id, null]); },
      () => rpc(p, 'leave_live_battle', [b.id]), cost);
    expect(await bal(q)).toBe(1000);
    expect(await earned(q)).toEqual(before);
  });
  it('Battle: a player who joined leaves again', async () => {
    const p = await player(1000), q = await player(1000);
    const cost = Number((await sql(`select public.battle_cost('{starter}') as c`))[0].c);
    const b = await rpc(p, 'create_live_battle', ['{starter}', '1v1v1', 'normal']);
    await roundTrip(q, () => rpc(q, 'join_live_battle', [b.id, null]), () => rpc(q, 'leave_live_battle', [b.id]), cost);
  });
  it('Crash: the bet is taken back before the round starts', async () => {
    const p = await player(1000);
    const { r } = await crashRound(() => true);
    await roundTrip(p, () => rpc(p, 'crash_place_bet', [r.id, 400, null, false]), () => rpc(p, 'crash_cancel_bet', [r.id]), 400);
  });
  it('cannot be turned into rakeback by claiming between the stake and the refund: the claimed part is owed and comes off later stakes', async () => {
    const p = await player(1000);
    let claimed = 0;
    for (let i = 0; i < 5; i++) {
      const f = await rpc(p, 'create_live_coinflip', ['bolt', 1000]);
      try { claimed += Number((await rpc(p, 'claim_rakeback', ['instant'])).amount); } catch { /* nothing to claim */ }
      await rpc(p, 'cancel_live_coinflip', [f.id]);
      await fund(p, 1000);                                                  // back to the same stake for the next try, whatever was claimed
    }
    const e = await earned(p);
    expect(e.wagered).toBe(0);
    expect(claimed + e.instant, 'what was claimed is owed by the pool, so five rounds of stake-claim-refund add up to nothing').toBeCloseTo(0, 2);
    await fails(rpc(p, 'claim_rakeback', ['instant']), 'nothing_to_claim');
  });
  it('still goes through if the reward settings row is missing (the coins come back; there is no rate to take rakeback back with)', async () => {
    const p = await player(1000);
    const f = await rpc(p, 'create_live_coinflip', ['bolt', 400]);
    const saved = (await sql(`select * from public.reward_settings where id = 1`))[0];
    await sql(`delete from public.reward_settings where id = 1`);
    try {
      await rpc(p, 'cancel_live_coinflip', [f.id]);
      expect(await bal(p)).toBe(1000);
      expect((await earned(p)).wagered).toBe(0);
    } finally { await sql(`insert into public.reward_settings select (jsonb_populate_record(null::public.reward_settings, $1::jsonb)).*`, [JSON.stringify(saved)]); }
  });
  it('a stake that is played still counts in full', async () => {
    const p = await player(1000);
    const g = await rpc(p, 'mines_start', [400, 25, 3]);
    const bombs = (await sql(`select bombs from public.mines_secrets where game_id = $1`, [g.game]))[0].bombs as number[];
    await rpc(p, 'mines_pick', [g.game, bombs[0]]);
    const e = await earned(p);
    expect(e.wagered).toBe(400); expect(e.instant).toBeGreaterThan(0); expect(await level(p)).toBe(20);
  });
});

// ============================ 4. upgrades staked with items pass the gate too ======================================================
describe('an upgrade staked with items only', () => {
  let cheap: { id: string; value: number }, target: string;
  const give = async (uid: string): Promise<string> => (await sql(`select public.inventory_add($1, $2, 'test') as id`, [uid, cheap.id]))[0].id as string;
  const tryUpgrade = (uid: string, inv: string) => rpc(uid, 'upgrade_item', [`{${inv}}`, 0, target, false, null]);
  const owns = async (uid: string, inv: string): Promise<boolean> => (await sql(`select 1 from public.inventory where user_id = $1 and id = $2`, [uid, inv])).length === 1;
  beforeAll(async () => {
    cheap = (await sql(`select id, value::float as value from public.catalog_items where active and value between 20 and 40 order by value limit 1`))[0];
    target = (await sql(`select id from public.catalog_items where active and value > $1 order by value limit 1`, [cheap.value * 3]))[0].id;
  });
  it('is refused during self-exclusion, and the item stays in the inventory', async () => {
    const p = await player(0), inv = await give(p);
    await rpc(p, 'self_exclude', [24]);
    await fails(tryUpgrade(p, inv), 'self_excluded');
    expect(await owns(p, inv)).toBe(true);
  });
  it('is refused during a break', async () => {
    const p = await player(0), inv = await give(p);
    await sql(`update public.account_controls set cool_off_until = now() + interval '1 hour' where user_id = $1`, [p]);
    await fails(tryUpgrade(p, inv), 'cool_off');
    expect(await owns(p, inv)).toBe(true);
  });
  it('counts the item\'s value against the player\'s own maximum bet', async () => {
    const p = await player(0), inv = await give(p);
    await sql(`update public.account_controls set max_bet = 5 where user_id = $1`, [p]);
    await fails(tryUpgrade(p, inv), 'max_bet_exceeded');
    expect(await owns(p, inv)).toBe(true);
  });
  it('counts the item\'s value against a daily loss limit', async () => {
    const p = await player(0), inv = await give(p);
    await sql(`update public.account_controls set loss_daily = 5 where user_id = $1`, [p]);
    await fails(tryUpgrade(p, inv), 'daily_loss_limit');
  });
  it('still runs for a player with nothing in the way', async () => {
    const p = await player(0), inv = await give(p);
    const r = await tryUpgrade(p, inv);
    expect(typeof r.win).toBe('boolean'); expect(Number(r.stake)).toBe(cheap.value);
    expect(await owns(p, inv)).toBe(false);
  });
  it('with coins and an item, the gate sees the whole stake, not only the coins', async () => {
    const p = await player(100), inv = await give(p);
    await sql(`update public.account_controls set max_bet = $2 where user_id = $1`, [p, cheap.value]);                 // the item alone is allowed, the item plus coins is not
    await fails(rpc(p, 'upgrade_item', [`{${inv}}`, 1, target, false, null]), 'max_bet_exceeded');
    expect(await bal(p)).toBe(100);
  });
});

// ============================ 5. the older instant Crash bet uses the same gate ====================================================
describe('place_bet (the instant Crash bet)', () => {
  const instant = (uid: string, amount: number) => rpc(uid, 'place_bet', ['crash', amount, '{"target": 2}', null]);
  it('respects the daily wager limit', async () => {
    const p = await player(100);
    await sql(`update public.account_controls set wager_daily = 5 where user_id = $1`, [p]);
    await fails(instant(p, 10), 'wager_daily_limit');
    expect(await bal(p)).toBe(100);
  });
  it('respects the weekly and monthly loss limits', async () => {
    const p = await player(100);
    await sql(`update public.account_controls set loss_weekly = 5 where user_id = $1`, [p]);
    await fails(instant(p, 10), 'weekly_loss_limit');
    await sql(`update public.account_controls set loss_weekly = null, loss_monthly = 5 where user_id = $1`, [p]);
    await fails(instant(p, 10), 'monthly_loss_limit');
  });
  it('respects the per-game stake limits set on the admin site', async () => {
    const p = await player(100);
    await sql(`update public.game_limits set max_bet = 5 where game = 'crash'`);
    try { await fails(instant(p, 10), 'bet_above_max'); } finally { await sql(`update public.game_limits set max_bet = 50000 where game = 'crash'`); }
  });
  it('waits for the new Terms to be accepted when staff ask for that', async () => {
    const p = await player(100);
    const old = (await sql(`select terms_version, reaccept from public.legal_settings where id = 1`))[0];
    await sql(`update public.legal_settings set terms_version = 'next-terms', reaccept = true where id = 1`);
    try { await fails(instant(p, 10), 'terms_outdated'); } finally { await sql(`update public.legal_settings set terms_version = $1, reaccept = $2 where id = 1`, [old.terms_version, old.reaccept]); }
  });
  it('still refuses during self-exclusion and above the verification cap', async () => {
    const p = await player(60000);
    await fails(instant(p, 10001), 'tier_cap_exceeded');
    await rpc(p, 'self_exclude', [24]);
    await fails(instant(p, 10), 'self_excluded');
  });
  it('still plays, settles in one step and answers a repeated request with the first result', async () => {
    const p = await player(100);
    const key = randomUUID();
    const first = await rpc(p, 'place_bet', ['crash', 10, '{"target": 2}', key]);
    expect(Number(first.amount)).toBe(10);
    expect(await bal(p)).toBe(first.win ? 110 : 90);
    const again = await rpc(p, 'place_bet', ['crash', 10, '{"target": 2}', key]);
    expect(again.replayed).toBe(true); expect(again.bet_id).toBe(first.bet_id);
    expect(await bal(p)).toBe(first.win ? 110 : 90);
    const led = await sql(`select kind, amount::float as amount from public.ledger where user_id = $1 order by id`, [p]);
    expect(led.map(l => l.kind)).toEqual(first.win ? ['bet', 'win'] : ['bet']);
  });
});

describe('0038 itself', () => {
  it('can be run a second time without changing anything', async () => {
    const snap = async () => (await sql(`select proname, md5(pg_get_functiondef(oid)) as h from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f' order by proname, oid`));
    const a = await snap();
    await db.exec(readFileSync(new URL('../supabase/migrations/0038_money_rule_fixes.sql', import.meta.url), 'utf8'));
    expect(await snap()).toEqual(a);
    expect(await sql(`select 1 from public.system_migration_probes where name = '0038_money_rule_fixes'`)).toHaveLength(1);
  });
  it('leaves the internal money helpers closed to players and visitors', async () => {
    for (const fn of ['wallet_credit', 'wallet_debit', 'wallet_gate', 'rewards_accrue']) {
      const open = await sql(`select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1
                               and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`, [fn]);
      expect(open, fn).toHaveLength(0);
    }
    for (const fn of ['rotate_seed', 'crash_cashout', 'upgrade_item', 'place_bet']) {
      const ok = await sql(`select has_function_privilege('authenticated', p.oid, 'execute') as a, has_function_privilege('anon', p.oid, 'execute') as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn]);
      expect(ok, fn).toEqual([{ a: true, n: false }]);
    }
  });
});
