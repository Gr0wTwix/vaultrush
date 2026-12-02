// @vitest-environment node
// Migration 0028: fingerprints (salted one-way hashes of the IP address and a device marker, kept 90 days), risk signals and analytics.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

const OWNER = '11111111-1111-1111-1111-111111111111';
const CMP = '22222222-2222-2222-2222-222222222222';
const MOD = '33333333-3333-3333-3333-333333333333';
const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';
const P3 = '77777777-7777-4777-8777-777777777777';
const P4 = '88888888-8888-4888-8888-888888888888';
const DEV_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const DEV_B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const PW = 'Correct-Horse-Battery-9';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics'];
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
  insert into auth.users (id, email) values ${[OWNER, CMP, MOD, P1, P2, P3, P4].map((id, i) => `('${id}', 'u${i}@example.com')`).join(', ')};
`;
let headers: Record<string, string> = {};
async function as<T>(uid: string | null, aal: 'aal1' | 'aal2', fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal })}', false), set_config('request.headers', '${JSON.stringify(headers)}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = [], aal: 'aal1' | 'aal2' = 'aal2'): Promise<any> =>
  as(uid, aal, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
const play = (uid: string, fn: string, args: unknown[] = []): Promise<any> => rpc(uid, fn, args, 'aal1');
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const fails = async (p: Promise<unknown>, msg: string) => { await expect(p).rejects.toThrow(msg); };
const unlock = async (uid: string): Promise<void> => {
  if (!(await rpc(uid, 'admin_status')).password_set) expect((await rpc(uid, 'admin_set_password', [PW])).ok).toBe(true);
  expect((await rpc(uid, 'admin_unlock', [PW])).ok).toBe(true);
};
const visit = (uid: string, device: string | null, ip?: Record<string, string>) => { headers = ip ?? {}; return play(uid, 'track_visit', [device]).finally(() => { headers = {}; }); };
const seen = (uid: string) => sql(`select kind, hash, visits from public.risk_seen where user_id = $1 order by kind, hash`, [uid]);

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[OWNER, 'Mirage'], [CMP, 'Ledger'], [MOD, 'Vexx'], [P1, 'Nova'], [P2, 'Orion'], [P3, 'M1rage_'], [P4, 'Adm1n_Help']] as const) await play(id, 'complete_signup', [n, '2026-11-21', true]);
  await sql(`insert into public.admin_roles (user_id, role, granted_by) values ($1, 'owner', $1), ($2, 'compliance', $1), ($3, 'moderator', $1)`, [OWNER, CMP, MOD]);
  for (const id of [OWNER, CMP, MOD]) await unlock(id);
  for (const id of [P1, P2, P3]) await sql(`select public.wallet_credit($1, 1000, 'bonus')`, [id]);
}, 300_000);
afterAll(async () => { await db.close(); });

describe('fingerprints', () => {
  it('only signed-in players; stores salted hashes of the address and the device marker, never the values themselves', async () => {
    await fails(rpc(null, 'track_visit', [DEV_A]), 'permission denied');
    expect(await visit(P1, DEV_A, { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })).toEqual({ ok: true });
    const rows = await seen(P1);
    expect(rows.map((r) => r.kind)).toEqual(['device', 'ip']);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.hash))).toBe(true);
    const dump = JSON.stringify(await sql(`select * from public.risk_seen`));
    for (const raw of ['203.0.113', '198.51.100', DEV_A]) expect(dump).not.toContain(raw);
    // not a plain hash that anyone could rebuild: the secret salt is in the key
    const plain = (await sql(`select encode(extensions.digest('ip:203.0.113.7', 'sha256'), 'hex') as h`))[0].h;
    expect(rows.find((r) => r.kind === 'ip')!.hash).not.toBe(plain);
  });

  it('players cannot read the salt or anyone\'s fingerprints, and cannot call the helpers', async () => {
    await fails(as(P1, 'aal1', () => db.query(`select * from public.risk_salt`)), 'permission denied');
    await fails(as(P1, 'aal1', () => db.query(`select * from public.risk_seen`)), 'permission denied');
    await fails(play(P1, 'risk_hash', ['ip', '1.2.3.4']), 'permission denied');
  });

  it('uses Cloudflare\'s address first, then the first forwarded one; cuts IPv6 to its /64; ignores a bad marker and junk addresses', async () => {
    await visit(P2, 'not-a-uuid', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' });
    expect((await seen(P2)).map((r) => r.kind)).toEqual(['ip']);
    expect((await seen(P2))[0].hash).toBe((await seen(P1)).find((r) => r.kind === 'ip')!.hash);       // same address as P1 → same hash
    await visit(P3, null, { 'cf-connecting-ip': '2001:db8:1:2:aaaa::1' });
    await visit(P3, null, { 'cf-connecting-ip': '2001:db8:1:2:bbbb::9' });                            // same /64 network
    expect(await seen(P3)).toHaveLength(1);
    await visit(P3, null, { 'cf-connecting-ip': 'garbage' });
    expect(await seen(P3)).toHaveLength(1);
  });

  it('counts visits at most once every 10 minutes, keeps 20 per kind, and drops what was last seen over 90 days ago', async () => {
    await visit(P1, DEV_A);
    expect((await seen(P1)).find((r) => r.kind === 'device')!.visits).toBe(1);
    await sql(`update public.risk_seen set last_seen = now() - interval '11 minutes' where user_id = $1`, [P1]);
    await visit(P1, DEV_A);
    expect((await seen(P1)).find((r) => r.kind === 'device')!.visits).toBe(2);
    for (let i = 1; i <= 22; i++) await visit(P4, null, { 'cf-connecting-ip': `192.0.2.${i}` });
    expect(await seen(P4)).toHaveLength(20);
    await sql(`update public.risk_seen set last_seen = now() - interval '91 days' where user_id = $1`, [P4]);
    await visit(P1, DEV_A);
    expect(await seen(P4)).toHaveLength(0);
  });

  it('a player\'s data download includes their fingerprints; deleting the account removes them at once', async () => {
    await visit(P4, DEV_B, { 'cf-connecting-ip': '192.0.2.50' });
    const mine = (await play(P4, 'export_my_data')).fingerprints;
    expect(mine.map((f: any) => f.kind).sort()).toEqual(['device', 'ip']);
    expect(Object.keys(mine[0]).sort()).toEqual(['first_seen', 'hash', 'kind', 'last_seen', 'visits']);
    await play(P4, 'delete_account');
    expect(await seen(P4)).toHaveLength(0);
    expect(await visit(P4, DEV_B)).toEqual({ ok: false });
    expect(await seen(P4)).toHaveLength(0);
  });
});

describe('risk signals', () => {
  beforeAll(async () => {
    await visit(P2, DEV_A);                                                                            // P2 on P1's device too
    for (let i = 0; i < 5; i++) {
      const f = await play(P1, 'create_live_coinflip', ['bolt', 5]);
      await play(P2, 'join_live_coinflip', [f.id]);
    }
    await play(P3, 'claim_faucet');
  });

  it('needs risk.view; lists farming, repeat coinflip pairs, staff look-alike names and how many fingerprints are shared (not who)', async () => {
    await fails(rpc(MOD, 'admin_risk_overview', [7]), 'admin_denied');
    const r = await rpc(CMP, 'admin_risk_overview', [7]);
    expect(r.days).toBe(7);
    expect(r.farming.map((x: any) => x.name)).toContain('M1rage_');
    const pair = r.pairs[0];
    expect(pair.games).toBe(5);
    expect([pair.a_name, pair.b_name].sort()).toEqual(['Nova', 'Orion']);
    expect(Math.abs(pair.net_to_a)).toBeLessThanOrEqual(25);
    expect(r.names).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'M1rage_', like: 'Mirage' })]));
    expect(r.names.map((x: any) => x.name)).not.toContain('Mirage');                                   // staff themselves are not flagged
    expect(r.shared).toEqual({ device: 1, ip: 1 });
    expect(r.can_see_shared).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/[0-9a-f]{64}/);
  });

  it('who shares a device or connection needs risk.manage, can be narrowed to one player, and every look is audited', async () => {
    await fails(rpc(CMP, 'admin_risk_shared', [null]), 'admin_denied');
    const all = await rpc(OWNER, 'admin_risk_shared', [null]);
    expect(all.map((g: any) => g.kind).sort()).toEqual(['device', 'ip']);
    expect(all[0].players.map((p: any) => p.name).sort()).toEqual(['Nova', 'Orion']);
    expect(all[0].label).toHaveLength(8);
    expect(await rpc(OWNER, 'admin_risk_shared', [P3])).toEqual([]);
    expect((await rpc(OWNER, 'admin_risk_shared', [P2]))).toHaveLength(2);
    const log = await sql(`select action, target_id from public.admin_audit_log where action = 'risk.view_shared' order by id`);
    expect(log.map((l) => l.target_id)).toEqual([null, P3, P2]);
  });

  it('unusual returns need enough bets to show', async () => {
    const r = await rpc(OWNER, 'admin_risk_overview', [7]);
    expect(r.returns).toEqual([]);                                                                     // nobody has 30 bets
    expect(r.rules).toMatchObject({ returns_min_bets: 30, returns_min: 1.5 });
  });
});

describe('analytics', () => {
  it('needs analytics.view; daily figures, totals, retention, games, battles and coinflips', async () => {
    await fails(rpc(MOD, 'admin_analytics', [30]), 'admin_denied');
    const a = await rpc(CMP, 'admin_analytics', [7]);
    expect(a.days).toBe(7);
    expect(a.daily).toHaveLength(7);
    const today = a.daily[6];
    expect(today.signups).toBe(7);
    expect(today.active).toBeGreaterThanOrEqual(3);
    expect(today.first_bets).toBe(2);                                                                  // Nova and Orion
    expect(a.totals).toMatchObject({ signups: 7, converted: 2 });
    expect(a.retention.map((r: any) => r.day)).toEqual([1, 7, 30]);
    expect(a.retention[0]).toMatchObject({ eligible: 0, share: null });                                 // nobody signed up a day ago yet
    expect(a.games).toEqual([expect.objectContaining({ game: 'coinflip', players: 2, bets: 10 })]);
    expect(a.coinflips).toMatchObject({ created: 5, vs_player: 5, vs_bot: 0 });
    expect(a.battles).toMatchObject({ created: 0 });
    expect(a.can_export).toBe(true);
  });

  it('retention counts players active again N or more days after signing up', async () => {
    await sql(`update public.profiles set created_at = now() - interval '8 days' where id = $1`, [P1]);
    await sql(`update public.profiles set created_at = now() - interval '8 days' where id = $1`, [P3]);
    const a = await rpc(OWNER, 'admin_analytics', [30]);
    expect(a.retention[0]).toMatchObject({ day: 1, eligible: 2, returned: 2, share: 1 });
    expect(a.retention[1]).toMatchObject({ day: 7, eligible: 2, returned: 2 });
    expect(a.retention[2]).toMatchObject({ day: 30, eligible: 0 });
  });

  it('the CSV export needs analytics.export and is audited', async () => {
    await sql(`delete from public.admin_role_permissions where role = 'compliance' and permission = 'analytics.export'`);
    expect((await rpc(CMP, 'admin_analytics', [7])).can_export).toBe(false);
    await fails(rpc(CMP, 'admin_analytics_export', [7]), 'admin_denied');
    const e = await rpc(OWNER, 'admin_analytics_export', [14]);
    expect(e.daily).toHaveLength(14);
    expect((await sql(`select count(*)::int as n from public.admin_audit_log where action = 'analytics.export'`))[0].n).toBe(1);
  });

  it('can be run a second time without changing anything (the salt stays)', async () => {
    const salt = (await sql(`select salt from public.risk_salt`))[0].salt;
    const rows = (await sql(`select count(*)::int as n from public.risk_seen`))[0].n;
    await db.exec(readFileSync(new URL('../supabase/migrations/0028_risk_analytics.sql', import.meta.url), 'utf8'));
    expect((await sql(`select salt from public.risk_salt`))[0].salt).toBe(salt);
    expect((await sql(`select count(*)::int as n from public.risk_seen`))[0].n).toBe(rows);
  });
});
