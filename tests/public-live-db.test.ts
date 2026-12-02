// @vitest-environment node
// Migration 0033: a visitor who is not signed in watches the real rounds, bets, chat and lobbies, read-only, and never sees an account id.
// Migration 0034: one start-up call, and empty change signals so a visitor's page asks again only when something changed.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system',
  '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals'];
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
  insert into auth.users (id, email) values ('${P1}', 'p1@example.com'), ('${P2}', 'p2@example.com');
`;
async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false), set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, aal: 'aal1' })}', false), set_config('request.headers', '{}', false);`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
}
const rpc = (uid: string | null, fn: string, args: unknown[] = []): Promise<any> =>
  as(uid, async () => ((await db.query(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as v`, args)).rows[0] as { v: any }).v);
const visitor = (fn: string, args: unknown[] = []): Promise<any> => rpc(null, fn, args);
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const fails = async (p: Promise<unknown>, msg: string) => { await expect(p).rejects.toThrow(msg); };
/** No account id of either player anywhere in what a visitor got. */
const noIds = (v: unknown): void => { const s = JSON.stringify(v); expect(s).not.toContain(P1); expect(s).not.toContain(P2); };

let roundId = 0;
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[P1, 'Nova'], [P2, 'Quill']] as const) await rpc(id, 'complete_signup', [n, '2026-11-21', true]);
  roundId = (await sql(`insert into public.game_rounds (game, betting_ends_at, server_hash) values ('double', now() + interval '10 seconds', repeat('a', 64)) returning id`))[0].id;
  await sql(`insert into public.round_bets (round_id, user_id, display_name, lane, amount, riding) values ($1, $2, 'Nova', 'purple', 2, 2), ($1, $3, 'Quill', 'green', 1, 1)`, [roundId, P1, P2]);
  for (const [uid, body] of [[P1, 'hello all'], [P2, 'gl'], [P1, 'rude words']] as const) {
    await as(uid, () => db.query(`insert into public.chat_messages (body) values ($1)`, [body]));
    await sql(`update public.chat_messages set created_at = created_at - interval '5 minutes'`);          // past the chat's rate limit
  }
  await sql(`update public.chat_messages set removed_at = now(), removed_by = $1 where body = 'rude words'`, [P2]);
  await sql(`insert into public.live_battles (creator, case_ids, format, mode, seats, player_ids, server_hash, client_seed)
             values ($1::uuid, '{starter}', '1v1', 'normal', jsonb_build_array(jsonb_build_object('uid', $2::text, 'name', 'Nova', 'bot', false), null), array[$1::uuid], repeat('b', 64), 'cs')`, [P1, P1]);
  await sql(`insert into public.live_coinflips (creator, creator_name, side, amount, joiner, joiner_name, status, result, winner, server_hash)
             values ($1, 'Nova', 'bolt', 1, $2, 'Quill', 'done', 'star', $2, repeat('c', 64)), ($1, 'Nova', 'star', 2, null, null, 'waiting', null, null, repeat('d', 64))`, [P1, P2]);
}, 300_000);
afterAll(async () => { await db.close(); });

describe('what a visitor may call', () => {
  it('the live probes, the chat room state and the coin rain answer', async () => {
    expect(await visitor('live_ready')).toBe(true);
    expect(await visitor('rounds_ready')).toBe(true);
    expect(await visitor('chat_status')).toMatchObject({ locked: false });
    expect(await visitor('rain_now')).toMatchObject({ open: null });
  });

  it('the tables with account ids stay closed; only the round table and the revealed seeds are readable', async () => {
    for (const t of ['round_bets', 'chat_messages', 'live_battles', 'live_coinflips', 'game_round_secrets']) await fails(as(null, () => db.query(`select * from public.${t}`)), 'permission denied');
    expect((await as(null, () => db.query(`select id from public.game_rounds`))).rows.length).toBeGreaterThan(0);
    await as(null, () => db.query(`select * from public.game_round_seeds`));
    await as(null, () => db.query(`select * from public.live_battle_seeds`));
    await as(null, () => db.query(`select * from public.live_coinflip_seeds`));
  });

  it('cannot use the internal helpers or anything that changes a game', async () => {
    for (const f of ['public_bet_json', 'public_battle_json', 'public_flip_json']) {
      await fails(as(null, () => db.query(`select public.${f}(null)`)), 'permission denied');
      await fails(as(P1, () => db.query(`select public.${f}(null)`)), 'permission denied');
    }
    await fails(visitor('advance_round', ['double']), 'permission denied');
    await fails(visitor('double_place_bet', [roundId, 'gray', 1, false]), 'permission denied');
    await fails(as(null, () => db.query(`insert into public.chat_messages (body) values ('hi')`)), 'permission denied');
  });
});

describe('rounds', () => {
  it('a visitor moves a round on like a player does, and maintenance stops it', async () => {
    const r = await visitor('watch_round', ['crash']);
    expect(r.round).toMatchObject({ game: 'crash', status: 'betting' });
    expect(Date.parse(r.now)).toBeGreaterThan(0);
    await fails(visitor('watch_round', ['plinko']), 'invalid_game');
    await sql(`update public.site_controls set maintenance_on = true`);
    await fails(visitor('watch_round', ['crash']), 'maintenance');
    await sql(`update public.site_controls set maintenance_on = false`);
  });

  it('the bets of a round carry names, amounts and results, never an account id or a cash-out target', async () => {
    const bets = await visitor('public_round_bets', [roundId]);
    expect(bets.map((b: any) => [b.display_name, b.lane, Number(b.amount)])).toEqual([['Nova', 'purple', 2], ['Quill', 'green', 1]]);
    expect(bets.every((b: any) => b.user_id === null && b.auto_cashout === null)).toBe(true);
    noIds(bets);
  });

  it('the latest round of each game, with its bets', async () => {
    const cur = await visitor('public_current_bets');
    expect(cur.rounds).toContain(roundId);
    expect(cur.bets.filter((b: any) => b.round_id === roundId)).toHaveLength(2);
    noIds(cur);
  });
});

describe('chat', () => {
  it('the latest messages, oldest first, with a removed message kept in place but emptied', async () => {
    const m = await visitor('public_chat', [30]);
    expect(m.map((x: any) => [x.display_name, x.body, !!x.removed_at])).toEqual([['Nova', 'hello all', false], ['Quill', 'gl', false], ['Nova', '', true]]);
    noIds(m);
    expect(await visitor('public_chat', [1])).toHaveLength(1);
    expect(await visitor('public_chat', [999])).toHaveLength(3);                     // asked for too many: capped, not refused
  });
});

describe('lobbies', () => {
  it('battles and coinflips with names only; a coinflip winner is told as creator or joiner', async () => {
    const l = await visitor('public_lobbies');
    expect(l.battles).toHaveLength(1);
    expect(l.battles[0]).toMatchObject({ creator: null, player_ids: [], format: '1v1', status: 'waiting', seats: [{ uid: null, name: 'Nova', bot: false }, null] });
    const done = l.flips.find((f: any) => f.status === 'done'), open = l.flips.find((f: any) => f.status === 'waiting');
    expect(done).toMatchObject({ creator: 'creator', joiner: 'joiner', winner: 'joiner', creator_name: 'Nova', joiner_name: 'Quill', result: 'star' });
    expect(open).toMatchObject({ joiner: null, winner: null });
    noIds(l);
  });

  it('one battle by its link, the same way', async () => {
    const id = (await sql(`select id from public.live_battles limit 1`))[0].id;
    const b = await visitor('public_live_battle', [id]);
    expect(b).toMatchObject({ id, creator: null, seats: [{ name: 'Nova' }, null] });
    noIds(b);
    expect(await visitor('public_live_battle', ['00000000-0000-4000-8000-000000000000'])).toBeNull();
  });
});

describe('re-running', () => {
  it('changes nothing', async () => {
    await db.exec(readFileSync(new URL('../supabase/migrations/0033_public_live.sql', import.meta.url), 'utf8'));
    expect((await sql(`select count(*)::int as n from public.system_migration_probes where name = '0033_public_live'`))[0].n).toBe(1);
    expect(await visitor('live_ready')).toBe(true);
  });
});

describe('0034: one start-up call', () => {
  it('answers a visitor with exactly what the six separate calls answer', async () => {
    const boot = await visitor('boot_public');
    expect(Object.keys(boot).sort()).toEqual(['catalogue', 'flags', 'game_settings', 'legal', 'rewards', 'site']);
    expect(boot.catalogue).toEqual(await visitor('catalogue_public'));
    expect(boot.rewards).toEqual(await visitor('reward_settings_public'));
    expect(boot.game_settings).toEqual(await visitor('game_settings_public'));
    expect(boot.legal).toEqual(await visitor('legal_public'));
    expect(boot.site).toEqual(await visitor('site_status'));
    expect(boot.flags).toEqual(await visitor('my_flags'));
    noIds(boot);
  });
});

describe('0034: change signals', () => {
  it('without Realtime (as in the set-up above), changes go through and nothing is sent', async () => {
    await as(P2, () => db.query(`insert into public.chat_messages (body) values ('still works')`));
    await sql(`update public.chat_messages set created_at = created_at - interval '5 minutes'`);
    expect((await sql(`select count(*)::int as n from public.chat_messages where body = 'still works'`))[0].n).toBe(1);
  });
  it('with Realtime: one empty signal per changing statement, on the private topic; nobody can call the trigger function', async () => {
    await db.exec(`create schema if not exists realtime;
      create table realtime.sent (payload jsonb, event text, topic text, private boolean);
      create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as
        $f$ insert into realtime.sent values (payload, event, topic, private) $f$;`);
    await as(P1, () => db.query(`insert into public.chat_messages (body) values ('signal me')`));
    await sql(`update public.round_bets set riding = riding where round_id = $1`, [roundId]);          // one statement, two rows: one signal
    await sql(`update public.live_battles set mode = mode`);
    const sent = await sql(`select payload, event, topic, private from realtime.sent`);
    expect(sent).toEqual([
      { payload: {}, event: 'chat', topic: 'public-signals', private: true },
      { payload: {}, event: 'bets', topic: 'public-signals', private: true },
      { payload: {}, event: 'lobbies', topic: 'public-signals', private: true },
    ]);
    await fails(as(null, () => db.query('select public.public_signal()')), 'permission denied');
  });
  it('lets everyone listen on the topic and nobody send, where Realtime keeps its messages; running it again changes nothing', async () => {
    await db.exec(`create table realtime.messages (topic text, extension text, payload jsonb);
      alter table realtime.messages enable row level security;
      create function realtime.topic() returns text language sql stable as $f$ select 'public-signals'::text $f$;`);
    const run = () => db.exec(readFileSync(new URL('../supabase/migrations/0034_boot_and_signals.sql', import.meta.url), 'utf8'));
    await run(); await run();
    const pols = await sql(`select policyname, cmd, roles::text as roles from pg_policies where schemaname = 'realtime' and tablename = 'messages'`);
    expect(pols).toEqual([{ policyname: 'public_signals_listen', cmd: 'SELECT', roles: '{anon,authenticated}' }]);
    expect((await sql(`select count(*)::int as n from public.system_migration_probes where name = '0034_boot_and_signals'`))[0].n).toBe(1);
  });
});
