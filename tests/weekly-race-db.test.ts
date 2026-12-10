// @vitest-environment node
// Migration 0040: the weekly race board, against the real migrations in PGlite.
//   * The week runs from Monday 00:00 UTC to the next Monday 00:00 UTC (the daily race uses the UTC day the same way).
//   * What counts is the same as in the daily race: the stake of every finished game (the rows of `bets`), all games. A stake that is taken back
//     never becomes a bet, so staking and cancelling cannot climb the board.
//   * Ties: the higher total first; equal totals in a fixed order (the same rule as the daily prize and the staff races).
//   * Players are shown by their public name, "Anonymous" in Anonymous mode; no account id leaves the database. The caller's own row is marked.
//   * No prizes yet: the prize list is empty until the owner decides amounts.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 });

const TERMS = '2026-11-21';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system',
  '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals', '0035_social', '0036_battle_speed', '0037_vaultrush_spins', '0038_money_rule_fixes', '0039_private_rows', '0040_weekly_race'];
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
`;
async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal: 'aal1' })}', false), set_config('request.headers', '{}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = []): Promise<any> =>
  as(uid, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];

const ids: Record<string, string> = {};
async function player(name: string, balance = 1000): Promise<string> {
  const id = randomUUID(); ids[name] = id;
  await sql(`insert into auth.users (id, email) values ($1, $2)`, [id, `${name.toLowerCase()}@example.com`]);
  await rpc(id, 'complete_signup', [name, TERMS, true]);
  await sql(`update public.wallets set balance = $2 where user_id = $1`, [id, balance]);
  return id;
}
/** A finished game of that player, as the games record it: `amount` staked, at the given moment. */
const bet = (uid: string, amount: number, at: string, game = 'plinko') =>
  sql(`insert into public.bets (user_id, game, amount, payout, params, result, created_at) values ($1, $2, $3, 0, '{}', '{}', ${at})`, [uid, game, amount]);
const WEEK = `(date_trunc('week', now() at time zone 'utc') at time zone 'utc')`;      // Monday 00:00 UTC of this week
const board = async (uid: string | null) => rpc(uid, 'weekly_race');

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const n of ['Nova', 'Quill', 'Mirage', 'Ghost', 'Tied']) await player(n);
  await rpc(ids['Ghost']!, 'set_privacy', [null, true]);                                 // Anonymous mode
  // this week: Nova 300 in two games, Quill 120, Ghost (anonymous) 200, Tied 120 (the same total as Quill)
  await bet(ids['Nova']!, 100, `${WEEK} + interval '1 second'`, 'cases');
  await bet(ids['Nova']!, 200, `${WEEK} + interval '2 hours'`, 'crash');
  await bet(ids['Quill']!, 120, `${WEEK} + interval '3 hours'`);
  await bet(ids['Ghost']!, 200, `${WEEK} + interval '4 hours'`);
  await bet(ids['Tied']!, 120, `${WEEK} + interval '5 hours'`);
  // last week: Mirage 900, Quill 50; and just outside both edges of this week
  await bet(ids['Mirage']!, 900, `${WEEK} - interval '3 days'`);
  await bet(ids['Quill']!, 50, `${WEEK} - interval '1 second'`);
  await bet(ids['Mirage']!, 7, `${WEEK} - interval '8 days'`);                            // two weeks ago: on no board
});
afterAll(async () => { await db?.close(); });

describe('the week', () => {
  it('runs from Monday 00:00 UTC for seven days, and the answer says so', async () => {
    const r = await board(null);
    const start = new Date(r.starts_at), end = new Date(r.ends_at);
    expect(start.getUTCDay()).toBe(1);
    expect([start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds()]).toEqual([0, 0, 0]);
    expect(end.getTime() - start.getTime()).toBe(7 * 86_400_000);
    const now = new Date(r.now).getTime();
    expect(now).toBeGreaterThanOrEqual(start.getTime()); expect(now).toBeLessThan(end.getTime());
  });
  it('a game in the last second of last week counts for last week, one in the first second of this week for this week', async () => {
    const r = await board(null);
    expect(r.top.find((t: any) => t.name === 'Quill').wagered).toBe(120);                 // not 170: the 50 belongs to last week
    expect(r.last.map((t: any) => [t.rank, t.name, t.wagered])).toEqual([[1, 'Mirage', 900], [2, 'Quill', 50]]);
  });
});

describe('the board', () => {
  it('adds up the stakes of every finished game, highest first, with a fixed order for equal totals', async () => {
    const r = await board(null);
    expect(r.top.map((t: any) => [t.rank, t.wagered])).toEqual([[1, 300], [2, 200], [3, 120], [4, 120]]);
    expect(r.top[0].name).toBe('Nova');
    const tie = r.top.slice(2).map((t: any) => t.name);
    expect([...tie].sort()).toEqual(['Quill', 'Tied']);
    expect((await board(null)).top.slice(2).map((t: any) => t.name)).toEqual(tie);        // the same order every time
    expect(r.players).toBe(4);
  });
  it('shows a player in Anonymous mode as "Anonymous", and never an account id', async () => {
    const r = await board(ids['Nova']!);
    expect(r.top[1]).toMatchObject({ rank: 2, name: 'Anonymous', wagered: 200 });
    const text = JSON.stringify(r);
    for (const id of Object.values(ids)) expect(text).not.toContain(id);
    expect(text).not.toContain('Ghost');
    for (const t of [...r.top, ...r.last]) expect(Object.keys(t).sort()).toEqual(t.me === undefined ? ['name', 'rank', 'wagered'] : ['me', 'name', 'rank', 'wagered']);
  });
  it('marks the caller\'s own row and gives their place, also in Anonymous mode; a visitor gets neither', async () => {
    const nova = await board(ids['Nova']!);
    expect(nova.top.filter((t: any) => t.me).map((t: any) => t.name)).toEqual(['Nova']);
    expect(nova.me).toEqual({ rank: 1, wagered: 300 });
    const ghost = await board(ids['Ghost']!);
    expect(ghost.top.filter((t: any) => t.me).map((t: any) => t.name)).toEqual(['Anonymous']);
    expect(ghost.me).toEqual({ rank: 2, wagered: 200 });
    const mirage = await board(ids['Mirage']!);                                           // played last week only
    expect(mirage.me).toBeNull(); expect(mirage.top.some((t: any) => t.me)).toBe(false);
    const visitor = await board(null);
    expect(visitor.me).toBeNull(); expect(visitor.top.some((t: any) => t.me)).toBe(false);
  });
  it('lists at most 50 players, but still tells a player further down their own place', async () => {
    const extra: string[] = [];
    for (let i = 0; i < 52; i++) { const id = await player(`Crowd ${i}`); extra.push(id); await bet(id, 500 + i, `${WEEK} + interval '6 hours'`); }
    try {
      const r = await board(ids['Tied']!);
      expect(r.top).toHaveLength(50);
      expect(r.players).toBe(56);
      expect(r.top.some((t: any) => t.me)).toBe(false);
      expect(r.me.rank).toBeGreaterThan(50); expect(r.me.wagered).toBe(120);
    } finally { await sql(`delete from public.bets where user_id = any($1::uuid[])`, [`{${extra.join(',')}}`]); }
  });
  it('has no prizes yet: the list is empty until amounts are decided', async () => {
    expect((await board(null)).prizes).toEqual([]);
    expect(await sql(`select 1 from public.ledger where kind = 'race' and created_at > now() - interval '1 minute'`)).toHaveLength(0);
  });
  it('an empty week answers with an empty board, not an error', async () => {
    await db.exec(`create temp table held as select * from public.bets; delete from public.bets;`);
    try {
      const r = await board(ids['Nova']!);
      expect(r.top).toEqual([]); expect(r.last).toEqual([]); expect(r.me).toBeNull(); expect(r.players).toBe(0);
    } finally { await db.exec(`insert into public.bets overriding system value select * from held; drop table held;`); }
  });
});

describe('a stake that is taken back does not count', () => {
  it('staking and cancelling in a loop leaves a player off the board (a refunded stake never becomes a finished game)', async () => {
    const p = await player('Looper', 5000);
    for (let i = 0; i < 5; i++) {
      const f = await rpc(p, 'create_live_coinflip', ['bolt', 1000]);
      await rpc(p, 'cancel_live_coinflip', [f.id]);
      const g = await rpc(p, 'mines_start', [1000, 25, 3]);
      await rpc(p, 'mines_cancel', [g.game]);
    }
    const r = await board(p);
    expect(r.me).toBeNull();
    expect(r.top.some((t: any) => t.name === 'Looper')).toBe(false);
    expect(Number((await sql(`select balance from public.wallets where user_id = $1`, [p]))[0].balance)).toBe(5000);
  });
  it('a game that is played does count, with its stake', async () => {
    const p = await player('Player', 5000);
    const g = await rpc(p, 'mines_start', [250, 25, 3]);
    const bombs = (await sql(`select bombs from public.mines_secrets where game_id = $1`, [g.game]))[0].bombs as number[];
    await rpc(p, 'mines_pick', [g.game, bombs[0]]);                                        // hits a mine: the game is over
    expect((await board(p)).me).toMatchObject({ wagered: 250 });
  });
});

describe('who may call what', () => {
  it('visitors and players may read the board; the function that works with account ids is closed to both', async () => {
    const priv = async (fn: string) => (await sql(`select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as player
                                                    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn]))[0];
    expect(await priv('weekly_race')).toEqual({ anon: true, player: true });
    expect(await priv('weekly_race_board')).toEqual({ anon: false, player: false });
    await expect(as(ids['Nova']!, () => db.query(`select * from public.weekly_race_board(now() - interval '7 days', 10)`))).rejects.toThrow('permission denied');
  });
  it('every function of the file has a fixed, empty search path', async () => {
    const rows = await sql(`select proname, proconfig::text as cfg from pg_proc where pronamespace = 'public'::regnamespace and proname in ('weekly_race', 'weekly_race_board', 'week_start')`);
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(String(r.cfg).replace(/\\/g, ''), r.proname).toContain('search_path=""');
  });
});

describe('0040 itself', () => {
  it('can be run a second time without changing anything, and is on the list the System page checks', async () => {
    const snap = async () => sql(`select proname, md5(pg_get_functiondef(oid)) as h, proacl::text as acl from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f' order by proname, oid`);
    const a = await snap();
    await db.exec(readFileSync(new URL('../supabase/migrations/0040_weekly_race.sql', import.meta.url), 'utf8'));
    expect(await snap()).toEqual(a);
    const m = await sql(`select (x ->> 'ok')::boolean as ok from jsonb_array_elements(public.system_migrations()) x where x ->> 'name' = '0040_weekly_race'`);
    expect(m).toEqual([{ ok: true }]);
  });
});
