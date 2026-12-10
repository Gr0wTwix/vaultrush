// @vitest-environment node
// Migration 0039: what one signed-in player can read about another in the chat and in the shared Crash and Double rounds.
// Before it, every signed-in player could read these two tables whole: a bet placed as "Anonymous" still showed its account id (the same id as on
// that player's named chat messages and other bets), and a removed chat message still showed who removed it and its attached card.
// After it, a player reads only their own rows from the tables; everybody else's come from the id-free functions a visitor already uses (0033).
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 });

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const MOD = '33333333-3333-4333-8333-333333333333';
const TERMS = '2026-11-21';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system',
  '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals', '0035_social', '0036_battle_speed', '0037_vaultrush_spins', '0038_money_rule_fixes', '0039_private_rows'];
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
  insert into auth.users (id, email) values ('${P1}', 'p1@example.com'), ('${P2}', 'p2@example.com'), ('${MOD}', 'mod@example.com');
`;
async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal: 'aal1' })}', false), set_config('request.headers', '{}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = []): Promise<any> =>
  as(uid, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
/** A query run as that player (or as a visitor), through row-level security, the way the site's own reads arrive. */
const read = (uid: string | null, t: string, p: unknown[] = []): Promise<any[]> => as(uid, async () => (await db.query(t, p)).rows as any[]);
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const later = () => sql(`update public.chat_messages set created_at = created_at - interval '5 minutes'`);
const say = async (uid: string, body: string): Promise<number> => {
  await later();
  await as(uid, () => db.query(`insert into public.chat_messages (body) values ($1)`, [body]));
  return (await sql(`select max(id) as id from public.chat_messages where user_id = $1`, [uid]))[0].id as number;
};

let round: any, hello = 0, spam = 0, drop = 0;
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[P1, 'Nova'], [P2, 'Quill'], [MOD, 'Warden']] as const) await rpc(id, 'complete_signup', [n, TERMS, true]);
  await sql(`update public.wallets set balance = 1000`);
  // chat: a normal message from each player, one that a moderator removed, and a removed rare-drop card
  hello = await say(P1, 'hello from Nova');
  await say(P2, 'hello from Quill');
  spam = await say(P1, 'buy coins at my site');
  await sql(`update public.chat_messages set body = 'removed', removed_at = now(), removed_by = $2 where id = $1`, [spam, MOD]);        // what admin_chat_remove does
  await sql(`select set_config('request.jwt.claim.sub', $1, false)`, [P1]);
  drop = (await sql(`insert into public.chat_messages (body, kind, meta) values ('Rare drop: a knife', 'drop', '{"item": "knife-1", "value": 900}') returning id`))[0].id;
  await sql(`select set_config('request.jwt.claim.sub', '', false)`);
  await sql(`update public.chat_messages set body = 'removed', removed_at = now(), removed_by = $2 where id = $1`, [drop, MOD]);
  // a shared Crash round: Nova bets as "Anonymous" with an automatic cash-out, Quill bets under their name
  round = (await rpc(P1, 'advance_round', ['crash'])).round;
  await rpc(P1, 'crash_place_bet', [round.id, 10, 2.5, true]);
  await rpc(P2, 'crash_place_bet', [round.id, 5, null, false]);
});
afterAll(async () => { await db?.close(); });

describe('chat messages', () => {
  it('another player\'s rows cannot be read from the table: no account ids, no moderator ids, nothing of a removed message', async () => {
    const rows = await read(P2, `select id, user_id, meta from public.chat_messages order by id`);
    await expect(read(P2, `select removed_by from public.chat_messages`)).rejects.toThrow('permission denied');
    expect(rows.every(r => r.user_id === P2)).toBe(true);
    expect(rows.map(r => r.id)).not.toContain(hello);
    expect(rows.map(r => r.id)).not.toContain(spam);
    expect(rows.map(r => r.id)).not.toContain(drop);
    expect(await read(P2, `select 1 from public.chat_messages where user_id = $1`, [P1])).toHaveLength(0);
  });
  it('a player still reads their own messages from the table', async () => {
    const mine = await read(P1, `select id, user_id, display_name, body, created_at, is_staff, removed_at, kind, meta from public.chat_messages order by id`);
    expect(mine.map(r => r.id)).toEqual([hello, spam, drop]);
  });
  it('but not which moderator removed one of them: that column is closed to players', async () => {
    await expect(read(P1, `select removed_by from public.chat_messages where id = $1`, [spam])).rejects.toThrow('permission denied');
    await expect(read(P1, `select * from public.chat_messages where id = $1`, [spam])).rejects.toThrow('permission denied');
  });
  it('everyone reads the room through public_chat: names and text, no account ids, and a removed message is empty', async () => {
    for (const who of [P2, null]) {
      const list = await rpc(who, 'public_chat', [30]) as any[];
      const byId = (id: number) => list.find(m => m.id === id);
      expect(byId(hello)).toMatchObject({ display_name: 'Nova', body: 'hello from Nova' });
      expect(byId(spam)).toMatchObject({ body: '', meta: null }); expect(byId(spam).removed_at).not.toBeNull();
      expect(byId(drop)).toMatchObject({ body: '', meta: null });
      for (const m of list) { expect(m).not.toHaveProperty('user_id'); expect(m).not.toHaveProperty('removed_by'); }
      expect(JSON.stringify(list)).not.toContain(P1); expect(JSON.stringify(list)).not.toContain(MOD);
    }
  });
  it('writing still works, and only under your own name', async () => {
    const id = await say(P2, 'still here');
    expect((await sql(`select user_id, display_name from public.chat_messages where id = $1`, [id]))[0]).toEqual({ user_id: P2, display_name: 'Quill' });
    await later();
    await expect(as(P2, () => db.query(`insert into public.chat_messages (body, user_id, display_name) values ('as someone else', $1, 'Nova')`, [P1]))).rejects.toThrow('permission denied');
    expect(await sql(`select 1 from public.chat_messages where body = 'as someone else'`)).toHaveLength(0);
  });
  it('a visitor still cannot read the table at all', async () => {
    await expect(read(null, `select id from public.chat_messages`)).rejects.toThrow('permission denied');
  });
});

describe('round bets', () => {
  it('an anonymous bet cannot be matched to an account by another player', async () => {
    const rows = await read(P2, `select user_id, display_name, auto_cashout from public.round_bets where round_id = $1 order by id`, [round.id]);
    expect(rows).toEqual([{ user_id: P2, display_name: 'Quill', auto_cashout: null }]);
    expect(await read(P2, `select 1 from public.round_bets where user_id = $1`, [P1])).toHaveLength(0);
  });
  it('the player who placed it still reads it in full (the page needs the id and the automatic cash-out to follow its own bet)', async () => {
    const mine = await read(P1, `select user_id, display_name, auto_cashout::float as auto_cashout from public.round_bets where round_id = $1`, [round.id]);
    expect(mine).toEqual([{ user_id: P1, display_name: 'Anonymous', auto_cashout: 2.5 }]);
  });
  it('everyone sees every bet of the round through public_round_bets and public_current_bets, without ids or automatic cash-outs', async () => {
    for (const who of [P1, P2, null]) {
      const list = await rpc(who, 'public_round_bets', [round.id]) as any[];
      expect(list.map(b => b.display_name)).toEqual(['Anonymous', 'Quill']);
      expect(list.every(b => b.user_id === null && b.auto_cashout === null)).toBe(true);
      const cur = await rpc(who, 'public_current_bets');
      expect((cur.bets as any[]).filter(b => b.round_id === round.id)).toHaveLength(2);
      expect(JSON.stringify(cur)).not.toContain(P1);
    }
  });
  it('a visitor still cannot read the table at all', async () => {
    await expect(read(null, `select id from public.round_bets`)).rejects.toThrow('permission denied');
  });
  it('the games themselves are untouched: the bets settle and pay', async () => {
    await sql(`update public.game_rounds set betting_ends_at = now() - interval '10 minutes' where id = $1`, [round.id]);
    const r = (await rpc(P2, 'advance_round', ['crash'])).round;
    expect(r.status === 'finished' || r.id !== round.id).toBe(true);
    expect((await sql(`select count(*)::int as n from public.bets where game = 'crash'`))[0].n).toBe(2);
  });
});

describe('0039 itself', () => {
  it('can be run a second time without changing anything', async () => {
    const snap = async () => ({
      cols: await sql(`select column_name from information_schema.column_privileges where table_schema = 'public' and table_name = 'chat_messages' and grantee = 'authenticated' and privilege_type = 'SELECT' order by 1`),
      pol: await sql(`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname = 'public' order by 1, 2`),
      idx: await sql(`select indexname from pg_indexes where schemaname = 'public' and tablename in ('chat_messages', 'round_bets') order by 1`),
    });
    const a = await snap();
    await db.exec(readFileSync(new URL('../supabase/migrations/0039_private_rows.sql', import.meta.url), 'utf8'));
    expect(await snap()).toEqual(a);
  });
  it('leaves one index on a player\'s chat messages by time, not a second copy under the name 0020 gave it', async () => {
    const idx = await sql(`select indexname from pg_indexes where schemaname = 'public' and tablename = 'chat_messages' and indexdef like '%(user_id, created_at DESC)%'`);
    expect(idx).toEqual([{ indexname: 'chat_messages_user' }]);
  });
  it('leaves both tables in the realtime feed, so a player\'s own rows still arrive at once', async () => {
    const t = (await sql(`select tablename from pg_publication_tables where pubname = 'supabase_realtime'`)).map(r => r.tablename);
    expect(t).toEqual(expect.arrayContaining(['chat_messages', 'round_bets']));
  });
  it('is on the list the System page checks', async () => {
    const m = await sql(`select x ->> 'name' as name, (x ->> 'ok')::boolean as ok from jsonb_array_elements(public.system_migrations()) x where x ->> 'name' like '003%'`);
    expect(m).toEqual(expect.arrayContaining([{ name: '0038_money_rule_fixes', ok: true }, { name: '0039_private_rows', ok: true }]));
  });
});
