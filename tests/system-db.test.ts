// @vitest-environment node
// Migration 0030: system health (which migrations are here, sizes, rounds, alerts), the stored health check, and anonymous error reports.
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

const OWNER = '11111111-1111-1111-1111-111111111111';
const RO = '22222222-2222-2222-2222-222222222222';
const MOD = '33333333-3333-3333-3333-333333333333';
const P1 = '55555555-5555-4555-8555-555555555555';
const PW = 'Correct-Horse-Battery-9';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system', '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals', '0035_social', '0036_battle_speed', '0037_vaultrush_spins', '0038_money_rule_fixes', '0039_private_rows', '0040_weekly_race'];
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
  insert into auth.users (id, email) values ${[OWNER, RO, MOD, P1].map((id, i) => `('${id}', 'u${i}@example.com')`).join(', ')};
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
const errors = () => sql(`select message, source, route, browser, signed_in from public.error_events order by id`);
const level = (r: any, key: string) => r.results.find((x: any) => x.key === key);

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[OWNER, 'Mirage'], [RO, 'Reader'], [MOD, 'Vexx'], [P1, 'Nova']] as const) await play(id, 'complete_signup', [n, '2026-11-21', true]);
  await sql(`insert into public.admin_roles (user_id, role, granted_by) values ($1, 'owner', $1), ($2, 'readonly', $1), ($3, 'moderator', $1)`, [OWNER, RO, MOD]);
  for (const id of [OWNER, RO, MOD]) await unlock(id);
  await sql(`select public.wallet_credit($1, 500, 'bonus')`, [P1]);
  for (let i = 0; i < 3; i++) await play(P1, 'plinko_drop', [12, 'normal', 5]);
}, 300_000);
afterAll(async () => { await db.close(); });

describe('the list of migrations', () => {
  it('names every migration file in the repository, in order (each migration adds its own row)', async () => {
    const files = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).map(f => f.replace(/\.sql$/, ''));
    const listed = (await sql(`select name from public.system_migration_probes order by n`)).map(r => r.name);
    expect(listed).toEqual([...files].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
  });
});

describe('error reports', () => {
  it('anyone can send one; e-mail addresses, ids and long numbers are removed; only known shapes are kept', async () => {
    await play(null, 'report_error', ['TypeError: x of mail bob@example.com user 11111111-1111-1111-1111-111111111111 code 1234567', '/assets/index-AbC123.js:10:20', '#/crash', 'firefox']);
    await play(P1, 'report_error', ['Failed to fetch', 'https://evil.example/x.js', 'javascript:alert(1)', 'netscape']);
    await play(null, 'report_error', ['  ', null, null, null]);                                         // too short: dropped
    expect(await errors()).toEqual([
      { message: 'TypeError: x of mail <email> user <id> code <n>', source: '/assets/index-AbC123.js:10:20', route: '#/crash', browser: 'firefox', signed_in: false },
      { message: 'Failed to fetch', source: 'other', route: null, browser: 'other', signed_in: true },
    ]);
  });

  it('stores at most 60 a minute and forgets them after 30 days', async () => {
    for (let i = 0; i < 70; i++) await play(null, 'report_error', [`flood ${i}`, null, null, 'chrome']);
    expect((await sql(`select count(*)::int as n from public.error_events`))[0].n).toBe(60);
    await sql(`update public.error_events set at = now() - interval '31 days' where message like 'flood%'`);
    await play(null, 'report_error', ['after a month', null, null, 'chrome']);
    expect((await sql(`select count(*)::int as n from public.error_events`))[0].n).toBe(3);
  });

  it('nobody reads them directly, and the helpers are not callable', async () => {
    for (const t of ['error_events', 'system_checks']) await fails(as(P1, 'aal1', () => db.query(`select * from public.${t}`)), 'permission denied');
    await fails(play(P1, 'system_health'), 'permission denied');
    await fails(play(null, 'admin_system'), 'permission denied');
  });
});

describe('system page', () => {
  it('needs system.view; every migration is recognised; sizes, tables, rounds, alerts and grouped errors', async () => {
    await fails(rpc(MOD, 'admin_system'), 'admin_denied');
    const s = await rpc(RO, 'admin_system');
    expect(s.migrations).toHaveLength(MIGRATIONS.length);
    expect(s.migrations.every((m: any) => m.ok)).toBe(true);
    expect(s.db_bytes).toBeGreaterThan(0);
    expect(s.tables.map((t: any) => t.name)).toEqual(expect.arrayContaining(['wallets', 'ledger', 'catalog_items']));
    expect(s.alerts).toEqual({ enabled: false, events: expect.any(Array), webhook_set: false });
    expect(s.errors.day).toBe(3);
    expect(s.errors.top[0]).toMatchObject({ count: 1 });
    expect(s.can_manage).toBe(false);
  });

  it('a missing migration shows up', async () => {
    await sql(`alter table public.legal_docs rename to legal_docs_x`);
    const s = await rpc(OWNER, 'admin_system');
    expect(s.migrations.filter((m: any) => !m.ok).map((m: any) => m.name)).toEqual(['0029_legal']);
    await sql(`alter table public.legal_docs_x rename to legal_docs`);
  });
});

describe('health check', () => {
  it('needs system.manage; passes on honest data, is stored and audited', async () => {
    await fails(rpc(RO, 'admin_health_check'), 'admin_denied');
    const r = await rpc(OWNER, 'admin_health_check');
    expect(r.ok).toBe(true);
    expect(level(r, 'migrations').level).toBe('ok');
    expect(level(r, 'ledger').level).toBe('ok');
    expect(level(r, 'stuck').level).toBe('ok');
    expect(level(r, 'stuck').label).toBe('No lobby is stuck');
    expect(level(r, 'alerts')).toMatchObject({ level: 'warn', detail: 'Alerts are switched off.' });
    expect((await rpc(RO, 'admin_system')).checks[0]).toMatchObject({ id: r.id, ok: true, by: 'Mirage' });
    expect((await sql(`select count(*)::int as n from public.admin_audit_log where action = 'system.health_check'`))[0].n).toBe(1);
  });

  it('an idle Crash or Double round on a quiet site is not a fault (0032)', async () => {
    await sql(`insert into public.game_rounds (game, betting_ends_at, server_hash, created_at) values ('crash', now() - interval '1 hour', repeat('0', 64), now() - interval '1 hour')`);
    expect(level(await rpc(OWNER, 'admin_health_check'), 'stuck').level).toBe('ok');
  });

  it('catches a balance that does not match the ledger and a stuck lobby', async () => {
    await sql(`update public.wallets set balance = balance + 1 where user_id = $1`, [P1]);
    await sql(`insert into public.live_coinflips (creator, creator_name, side, amount, server_hash, created_at) values ($1, 'Nova', 'bolt', 1, repeat('0', 64), now() - interval '3 hours')`, [P1]);
    const r = await rpc(OWNER, 'admin_health_check');
    expect(r.ok).toBe(false);
    expect(level(r, 'ledger')).toMatchObject({ level: 'fail', detail: expect.stringContaining('Nova') });
    expect(level(r, 'stuck').level).toBe('warn');
  });

  it('clearing the error reports needs system.manage and a reason, and is audited', async () => {
    await fails(rpc(RO, 'admin_errors_clear', ['old noise']), 'admin_denied');
    await fails(rpc(OWNER, 'admin_errors_clear', ['']), 'reason_required');
    expect(await rpc(OWNER, 'admin_errors_clear', ['old noise'])).toEqual({ removed: 3 });
    expect((await sql(`select after, reason from public.admin_audit_log where action = 'system.errors_clear'`))[0]).toEqual({ after: { removed: 3 }, reason: 'old noise' });
  });
});

describe('re-running', () => {
  it('changes nothing', async () => {
    const n = (await sql(`select count(*)::int as n from public.system_checks`))[0].n;
    await db.exec(readFileSync(new URL('../supabase/migrations/0030_system.sql', import.meta.url), 'utf8'));
    expect((await sql(`select count(*)::int as n from public.system_checks`))[0].n).toBe(n);
    expect((await rpc(OWNER, 'admin_system')).migrations).toHaveLength(MIGRATIONS.length);         // running 0030 again after 0031 keeps the whole list
  });
});
