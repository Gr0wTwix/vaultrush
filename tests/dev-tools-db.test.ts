// @vitest-environment node
// Migration 0031: developer and test tools: view as player (read-only), feature flags, the seed calculator, the game simulator, time travel
// in test projects only, and the migration list as a table.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 180_000 });

const OWNER = '11111111-1111-1111-1111-111111111111';
const ADM = '22222222-2222-2222-2222-222222222222';
const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';
const PW = 'Correct-Horse-Battery-9';
const BEFORE = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system'];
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
  insert into auth.users (id, email) values ${[OWNER, ADM, P1, P2].map((id, i) => `('${id}', 'u${i}@example.com')`).join(', ')};
`;
async function as<T>(uid: string | null, aal: 'aal1' | 'aal2', fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal })}', false), set_config('request.headers', '{}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = [], aal: 'aal1' | 'aal2' = 'aal2'): Promise<any> =>
  as(uid, aal, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
const play = (uid: string | null, fn: string, args: unknown[] = []): Promise<any> => rpc(uid, fn, args, 'aal1');
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const fails = async (p: Promise<unknown>, msg: string) => { await expect(p).rejects.toThrow(msg); };
const unlock = async (uid: string): Promise<void> => {
  if (!(await rpc(uid, 'admin_status')).password_set) expect((await rpc(uid, 'admin_set_password', [PW])).ok).toBe(true);
  expect((await rpc(uid, 'admin_unlock', [PW])).ok).toBe(true);
};
const audit = (action: string) => sql(`select target_id, before, after, reason from public.admin_audit_log where action = $1 order by id`, [action]);

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of BEFORE) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  // the live database ran an earlier 0030 whose list was written inside the function, with no table: start 0031 from there
  await db.exec(`drop table public.system_migration_probes cascade;
    create or replace function public.system_migrations() returns jsonb language sql stable as $$ select '[{"name": "0001_core", "ok": true}]'::jsonb $$;`);
  await db.exec(readFileSync(new URL('../supabase/migrations/0031_dev_tools.sql', import.meta.url), 'utf8'));
  for (const [id, n] of [[OWNER, 'Mirage'], [ADM, 'Kai'], [P1, 'Nova'], [P2, 'Orion']] as const) await play(id, 'complete_signup', [n, '2026-11-21', true]);
  await sql(`insert into public.admin_roles (user_id, role, granted_by) values ($1, 'owner', $1), ($2, 'admin', $1)`, [OWNER, ADM]);
  for (const id of [OWNER, ADM]) await unlock(id);
  for (const id of [P1, P2]) await sql(`select public.wallet_credit($1, 500, 'bonus')`, [id]);
}, 300_000);
afterAll(async () => { await db.close(); });

describe('the migration list', () => {
  it('comes from a table after 0031, even on a database that ran the earlier 0030', async () => {
    const m = (await rpc(OWNER, 'admin_system')).migrations;
    expect(m).toHaveLength(BEFORE.length + 1);
    expect(m.at(-1)).toEqual({ name: '0031_dev_tools', ok: true });
    expect(m.every((x: any) => x.ok)).toBe(true);
  });
});

describe('who may use the tools', () => {
  it('only staff holding dev.tools (not an Admin by default), and never a player or a visitor', async () => {
    for (const [fn, args] of [['admin_dev_info', []], ['admin_flags', []], ['admin_view_as', [P1]], ['admin_dev_simulate', ['crash', 10, '{}']]] as const) {
      await fails(rpc(ADM, fn, [...args]), 'admin_denied');
      await fails(play(P1, fn, [...args]), 'admin_');
    }
    await fails(play(null, 'admin_dev_info'), 'permission denied');
    expect((await rpc(OWNER, 'admin_dev_info')).environment).toBe('production');
  });
});

describe('feature flags', () => {
  it('are off for everyone until switched on, then follow the audience: staff, named players, everyone', async () => {
    expect(await play(null, 'my_flags')).toEqual([]);
    await rpc(OWNER, 'admin_flag_save', ['new_lobby', 'The new lobby', 'nobody', [], 'start']);
    expect(await play(P1, 'my_flags')).toEqual([]);
    await rpc(OWNER, 'admin_flag_save', ['new_lobby', 'The new lobby', 'staff', [], 'staff first']);
    expect(await play(ADM, 'my_flags')).toEqual(['new_lobby']);
    expect(await play(P1, 'my_flags')).toEqual([]);
    const listed = await rpc(OWNER, 'admin_flag_save', ['new_lobby', 'The new lobby', 'listed', ['nova'], 'one tester']);
    expect(listed[0]).toMatchObject({ key: 'new_lobby', audience: 'listed', players: [{ id: P1, name: 'Nova' }], updated_by: 'Mirage' });
    expect(await play(P1, 'my_flags')).toEqual(['new_lobby']);
    expect(await play(P2, 'my_flags')).toEqual([]);
    await rpc(OWNER, 'admin_flag_save', ['new_lobby', 'The new lobby', 'everyone', [], 'launch']);
    expect(await play(null, 'my_flags')).toEqual(['new_lobby']);
  });
  it('checks names, keys and reasons; deleting is audited', async () => {
    await fails(rpc(OWNER, 'admin_flag_save', ['x', '', 'everyone', [], 'bad key']), 'invalid_flag');
    await fails(rpc(OWNER, 'admin_flag_save', ['ok_key', '', 'friends', [], 'bad audience']), 'invalid_flag');
    await fails(rpc(OWNER, 'admin_flag_save', ['ok_key', '', 'listed', ['nobody_here'], 'who']), 'player_not_found');
    await fails(rpc(OWNER, 'admin_flag_save', ['ok_key', '', 'everyone', [], '']), 'reason_required');
    expect(await rpc(OWNER, 'admin_flag_delete', ['new_lobby', 'shipped'])).toEqual([]);
    await fails(rpc(OWNER, 'admin_flag_delete', ['new_lobby', 'again']), 'flag_not_found');
    expect((await audit('dev.flag')).map(a => a.after.audience)).toEqual(['nobody', 'staff', 'listed', 'everyone']);
    expect((await audit('dev.flag_delete'))[0]).toMatchObject({ target_id: 'new_lobby', reason: 'shipped' });
    await fails(as(P1, 'aal1', () => db.query(`select * from public.feature_flags`)), 'permission denied');
  });
});

describe('view as player', () => {
  it('shows what the account holds without its unrevealed seeds, and every look is audited', async () => {
    await play(P1, 'open_cases', ['starter', 2, 'v1']);
    const v = await rpc(OWNER, 'admin_view_as', [P1]);
    expect(v.player).toMatchObject({ id: P1, name: 'Nova', closed: false, terms_version: '2026-11-21', must_accept: false });
    expect(v.wallet.balance).toBeLessThan(500);
    expect(v.items.count).toBe(2);
    expect(v.bets).toHaveLength(2);
    expect(v.seeds.map((s: any) => s.status)).toEqual(['active', 'next']);
    const secrets = (await sql(`select server_seed from public.seed_pairs where user_id = $1`, [P1])).map(r => r.server_seed);
    for (const s of secrets) expect(JSON.stringify(v)).not.toContain(s);
    expect(v.open_games).toEqual({ battles: 0, coinflips: 0, mines: 0 });
    await fails(rpc(OWNER, 'admin_view_as', ['99999999-9999-4999-8999-999999999999']), 'player_not_found');
    expect((await audit('dev.view_as')).map(a => a.target_id)).toEqual([P1]);
  });
});

describe('seed calculator', () => {
  it('gives exactly what the games recorded: Crash, Coinflip, Cases and Plinko', async () => {
    // Crash: finish a real round, then recompute it from its seed
    const r = (await sql(`select (public.advance_round_internal('crash')).id as id`))[0];
    await sql(`update public.game_rounds set created_at = now() - interval '2 hours', betting_ends_at = now() - interval '2 hours' where id = $1`, [r.id]);
    await sql(`select public.advance_round_internal('crash')`); await sql(`select public.advance_round_internal('crash')`);
    const round = (await sql(`select g.result, s.server_seed from public.game_rounds g join public.game_round_secrets s on s.round_id = g.id where g.id = $1`, [r.id]))[0];
    expect((await rpc(OWNER, 'admin_dev_calc', ['crash', round.server_seed, r.id, null, null, '{}'])).point).toBe(Number(round.result.point));
    // Coinflip against a bot
    const f = await play(P2, 'create_live_coinflip', ['bolt', 5]);
    await play(P2, 'call_live_coinflip_bot', [f.id, 'frostbyte']);
    const flip = (await sql(`select c.result, s.server_seed from public.live_coinflips c join public.live_coinflip_secrets s on s.flip_id = c.id where c.id = $1`, [f.id]))[0];
    expect((await rpc(OWNER, 'admin_dev_calc', ['coinflip', flip.server_seed, f.id, null, null, '{}'])).side).toBe(flip.result);
    // Cases and Plinko from Nova's seed pair, once revealed
    await play(P1, 'plinko_drop', [12, 'normal', 1]);
    await play(P1, 'rotate_seed');
    const bets = await sql(`select b.game, b.nonce, b.client_seed, b.params, b.result, s.server_seed from public.bets b join public.seed_pairs s on s.id = b.seed_id where b.user_id = $1 order by b.id`, [P1]);
    const caseBet = bets.find(b => b.game === 'cases');
    const c = await rpc(OWNER, 'admin_dev_calc', ['cases', caseBet.server_seed, null, caseBet.client_seed, caseBet.nonce, JSON.stringify({ case: 'starter' })]);
    expect({ ticket: c.ticket, item: c.item }).toEqual({ ticket: caseBet.result.ticket, item: caseBet.result.item });
    const pl = bets.find(b => b.game === 'plinko');
    const p = await rpc(OWNER, 'admin_dev_calc', ['plinko', pl.server_seed, null, pl.client_seed, pl.nonce, JSON.stringify({ rows: 12, risk: 'normal' })]);
    expect(p.bucket).toBe(pl.result.bucket);
  });
  it('refuses incomplete input', async () => {
    await fails(rpc(OWNER, 'admin_dev_calc', ['crash', 'abc', null, null, null, '{}']), 'invalid_seed');
    await fails(rpc(OWNER, 'admin_dev_calc', ['cases', 'abc', null, null, null, '{}']), 'invalid_seed');
    await fails(rpc(OWNER, 'admin_dev_calc', ['poker', 'abc', 1, null, null, '{}']), 'invalid_game');
    await fails(rpc(OWNER, 'admin_dev_calc', ['cases', 'abc', null, 'c', 0, JSON.stringify({ case: 'nope' })]), 'case_not_found');
  });
});

describe('game simulator', () => {
  const close = (s: any) => { expect(Math.abs(s.return - s.expected)).toBeLessThan(5 * s.std_error + 0.02); };
  it('lands near the maths for Crash, Double, Plinko and a case', async () => {
    const crash = await rpc(OWNER, 'admin_dev_simulate', ['crash', 3000, JSON.stringify({ target: 2 })]);
    expect(crash).toMatchObject({ game: 'crash', n: 3000, expected: 0.97 });
    close(crash);
    expect(crash.hit_rate).toBeGreaterThan(0.43); expect(crash.hit_rate).toBeLessThan(0.54);       // 0.97 / 2 = 48.5%
    const dbl = await rpc(OWNER, 'admin_dev_simulate', ['double', 3000, JSON.stringify({ lane: 'gray' })]);
    expect(dbl.expected).toBeCloseTo(14 / 15, 4); close(dbl);
    const pl = await rpc(OWNER, 'admin_dev_simulate', ['plinko', 1500, JSON.stringify({ rows: 12, risk: 'normal' })]);
    close(pl);
    const cs = await rpc(OWNER, 'admin_dev_simulate', ['cases', 1500, JSON.stringify({ case: 'starter' })]);
    expect(cs.expected).toBeGreaterThan(0.85); close(cs);
  });
  it('keeps the size sensible and checks its settings', async () => {
    expect((await rpc(OWNER, 'admin_dev_simulate', ['crash', 1, '{}'])).n).toBe(10);
    await fails(rpc(OWNER, 'admin_dev_simulate', ['crash', 10, JSON.stringify({ target: 1 })]), 'invalid_target');
    await fails(rpc(OWNER, 'admin_dev_simulate', ['double', 10, JSON.stringify({ lane: 'red' })]), 'invalid_game');
    await fails(rpc(OWNER, 'admin_dev_simulate', ['cases', 10, JSON.stringify({ case: 'nope' })]), 'case_not_found');
  });
});

describe('time travel', () => {
  it('is off in production; in a test project it moves the current round forward and is audited', async () => {
    await sql(`select public.advance_round_internal('double')`);
    await fails(rpc(OWNER, 'admin_dev_round_skip', ['double', 30]), 'production_only_off');
    await sql(`update public.dev_settings set environment = 'test'`);
    const r = await rpc(OWNER, 'admin_dev_round_skip', ['double', 600]);
    expect(['running', 'finished', 'betting']).toContain(r.status);
    expect((await audit('dev.round_skip'))[0].after).toEqual({ game: 'double', seconds: 600 });
    await fails(rpc(OWNER, 'admin_dev_round_skip', ['double', 0]), 'invalid_game');
    await fails(as(OWNER, 'aal2', () => db.query(`update public.dev_settings set environment = 'production'`)), 'permission denied');
    await sql(`update public.dev_settings set environment = 'production'`);
  });
});

describe('re-running', () => {
  it('changes nothing', async () => {
    const n = (await sql(`select count(*)::int as n from public.system_migration_probes`))[0].n;
    await db.exec(readFileSync(new URL('../supabase/migrations/0031_dev_tools.sql', import.meta.url), 'utf8'));
    expect((await sql(`select count(*)::int as n from public.system_migration_probes`))[0].n).toBe(n);
    expect((await sql(`select environment from public.dev_settings`))[0].environment).toBe('production');
  });
});
