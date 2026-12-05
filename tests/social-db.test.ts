// @vitest-environment node
// Migrations 0035 and 0036: a battle's fixed speed, player cards (signed-in players only, can be hidden), rare drops announced in the chat by the database, and battles shared to
// the chat. Run against the real migrations in PGlite.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const P1 = '77777777-7777-4777-8777-777777777777';
const P2 = '88888888-8888-4888-8888-888888888888';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0016_ops_events', '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal', '0030_system',
  '0031_dev_tools', '0032_health_rounds', '0033_public_live', '0034_boot_and_signals', '0035_social', '0036_battle_speed', '0037_vaultrush_spins'];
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
const sql = async (t: string, p: unknown[] = []) => (await db.query(t, p)).rows as any[];
const fails = async (p: Promise<unknown>, msg: string) => { await expect(p).rejects.toThrow(msg); };
/** Let the chat's 2-second and slow-mode limits pass, as if time went by. */
const later = () => sql(`update public.chat_messages set created_at = created_at - interval '5 minutes'`);
/** A case bet as open_cases() records it, for the given player (the trigger sees auth.uid() as that player). */
async function caseBet(uid: string, caseId: string, ticket: number, item: string, value: number): Promise<void> {
  await sql(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
  await sql(`insert into public.bets (user_id, game, amount, payout, params, result) values ($1, 'cases', 1, $2, jsonb_build_object('case', $3::text),
             jsonb_build_object('ticket', $4::int, 'item', $5::text, 'value', $2::numeric))`, [uid, value, caseId, ticket, item]);
  await sql(`select set_config('request.jwt.claim.sub', '', false)`);
}
const drops = () => sql(`select display_name, body, meta from public.chat_messages where kind = 'drop' order by id`);

let rare: { case_id: string; ticket: number; item: string; value: number; chance: number };
let common: { case_id: string; ticket: number; item: string; value: number };
let battleId = '';
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[P1, 'Nova'], [P2, 'Quill']] as const) await rpc(id, 'complete_signup', [n, '2026-11-21', true]);
  rare = (await sql(`select e.case_id, e.ticket_from as ticket, e.item_id as item, i.value::float as value, (e.ticket_to - e.ticket_from + 1) / 100000.0 as chance
                     from public.catalog_case_entries e join public.catalog_items i on i.id = e.item_id
                     where e.ticket_to - e.ticket_from + 1 <= 1000 and i.value > 75 order by e.ticket_to - e.ticket_from limit 1`))[0];
  common = (await sql(`select e.case_id, e.ticket_from as ticket, e.item_id as item, i.value::float as value from public.catalog_case_entries e
                       join public.catalog_items i on i.id = e.item_id where e.ticket_to - e.ticket_from + 1 > 1000 order by i.value desc limit 1`))[0];
  battleId = (await sql(`insert into public.live_battles (creator, case_ids, format, mode, seats, player_ids, server_hash, client_seed)
             values ($1::uuid, '{starter}', '1v1', 'normal', jsonb_build_array(jsonb_build_object('uid', $2::text, 'name', 'Nova', 'bot', false), null), array[$1::uuid], repeat('b', 64), 'cs')
             returning id`, [P1, P1]))[0].id;
});
afterAll(async () => { await db?.close(); });

describe('privacy settings', () => {
  it('start off, can be set by the player, and nobody else can read or set them', async () => {
    expect(await rpc(P1, 'my_privacy')).toEqual({ card_hidden: false, anonymous: false });
    expect(await rpc(P1, 'set_privacy', [true, null])).toEqual({ card_hidden: true, anonymous: false });
    expect(await rpc(P1, 'set_privacy', [false, null])).toEqual({ card_hidden: false, anonymous: false });
    await fails(rpc(null, 'set_privacy', [true, true]), 'permission denied');
    await fails(as(P2, () => db.query(`select card_hidden from public.profiles where id = $1`, [P1])).then(r => { if (!r.rows.length) throw new Error('not readable'); }), 'not readable');
  });
});

describe('player cards', () => {
  it('show level, join month, favourite game and biggest case drop to signed-in players', async () => {
    await sql(`update public.wallets set wagered = 40 where user_id = $1`, [P1]);                        // xp 400 = level 6
    await sql(`insert into public.bets (user_id, game, amount, payout) values ($1, 'crash', 1, 0), ($1, 'crash', 1, 2), ($1, 'plinko', 1, 0)`, [P1]);
    await caseBet(P1, common.case_id, common.ticket, common.item, common.value);
    const card = await rpc(P2, 'player_card', ['nova']);                                               // any case
    expect(card).toMatchObject({ name: 'Nova', hidden: false, xp: 400, favourite: 'crash', biggest: { item: common.item, value: common.value, case: common.case_id } });
    expect(card.joined).toMatch(/^\d{4}-\d{2}$/);
    expect(JSON.stringify(card)).not.toContain(P1);
  });
  it('a hidden card shows the name only; unknown names and bots have none; visitors cannot open cards', async () => {
    await rpc(P1, 'set_privacy', [true, null]);
    expect(await rpc(P2, 'player_card', ['Nova'])).toEqual({ name: 'Nova', hidden: true });
    await rpc(P1, 'set_privacy', [false, null]);
    expect(await rpc(P2, 'player_card', ['frostbyte'])).toBeNull();
    await fails(rpc(null, 'player_card', ['Nova']), 'permission denied');
  });
});

describe('rare drops in the chat', () => {
  it('a chance of 1% or less worth more than 75 coins posts a card with item, chance, case and level; anything else does not', async () => {
    expect(rare).toBeTruthy();
    const before = (await drops()).length;
    await caseBet(P1, common.case_id, common.ticket, common.item, common.value);                     // common: no card
    await caseBet(P1, rare.case_id, rare.ticket, rare.item, 70);                                       // rare but not worth over 75: no card
    expect((await drops()).length).toBe(before);
    await caseBet(P1, rare.case_id, rare.ticket, rare.item, rare.value);
    const d = (await drops()).at(-1);
    expect(d.display_name).toBe('Nova');
    expect(d.body).toMatch(/^Rare drop: .+ \(\d/);
    expect(d.meta).toMatchObject({ item: rare.item, value: rare.value, case: rare.case_id, xp: 400 });
    expect(Number(d.meta.chance)).toBeCloseTo(rare.chance, 6);
  });
  it('is never stopped by the chat limits (locked chat, rate limit), so a case opening never fails because of it', async () => {
    await later();
    await as(P1, () => db.query(`insert into public.chat_messages (body) values ('hi')`));            // just chatted: the 2-second limit is on
    await sql(`update public.chat_settings set locked = true, slow_seconds = 60 where id = 1`);
    const before = (await drops()).length;
    await caseBet(P1, rare.case_id, rare.ticket, rare.item, rare.value);
    expect((await drops()).length).toBe(before + 1);
    await fails(as(P1, () => db.query(`insert into public.chat_messages (body) values ('typed')`)), 'chat_');   // typed messages are still stopped
    await sql(`update public.chat_settings set locked = false, slow_seconds = 0 where id = 1`);
  });
  it('anonymous mode shows "Anonymous", and a hidden card leaves the level out', async () => {
    await rpc(P1, 'set_privacy', [true, true]);
    await caseBet(P1, rare.case_id, rare.ticket, rare.item, rare.value);
    const d = (await drops()).at(-1);
    expect(d.display_name).toBe('Anonymous'); expect(d.meta.xp).toBeNull();
    await rpc(P1, 'set_privacy', [false, false]);
  });
  it('players cannot write a drop (or any other kind) themselves', async () => {
    await later();
    await fails(as(P2, () => db.query(`insert into public.chat_messages (body, kind) values ('fake', 'drop')`)), 'permission denied');
  });
});

describe('battles shared to the chat', () => {
  it('posts a card with the battle id only; the normal chat rules apply; unknown battles and visitors are refused', async () => {
    await later();
    const id = await rpc(P2, 'share_battle', [battleId]);
    const row = (await sql(`select display_name, kind, meta from public.chat_messages where id = $1`, [id]))[0];
    expect(row).toEqual({ display_name: 'Quill', kind: 'battle', meta: { battle: battleId } });
    await fails(rpc(P2, 'share_battle', [battleId]), 'chat_too_fast');                                // the rate limit counts it
    await later();
    await fails(rpc(P2, 'share_battle', ['00000000-0000-4000-8000-000000000000']), 'battle_not_found');
    await fails(rpc(null, 'share_battle', [battleId]), 'permission denied');
  });
});

describe('the chat for visitors', () => {
  it('carries the kind and the card details; a removed entry keeps neither text nor details', async () => {
    const chat = await rpc(null, 'public_chat', [50]);
    expect(chat.some((m: any) => m.kind === 'drop' && m.meta?.item === rare.item)).toBe(true);
    expect(chat.some((m: any) => m.kind === 'battle' && m.meta?.battle === battleId)).toBe(true);
    const id = chat.find((m: any) => m.kind === 'drop').id;
    await sql(`update public.chat_messages set removed_at = now() where id = $1`, [id]);
    const removed = (await rpc(null, 'public_chat', [50])).find((m: any) => m.id === id);
    expect(removed).toMatchObject({ body: '', meta: null });
    expect(JSON.stringify(chat)).not.toContain(P1);
  });
  it('running the file again changes nothing', async () => {
    await db.exec(readFileSync(new URL('../supabase/migrations/0035_social.sql', import.meta.url), 'utf8'));
    expect((await sql(`select count(*)::int as n from public.system_migration_probes where name = '0035_social'`))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from pg_trigger where tgname = 'bets_rare_drop'`))[0].n).toBe(1);
  });
});

describe('the speed of a battle (0036)', () => {
  it('is Normal until the creator sets it, only while nobody else has joined; visitors see it', async () => {
    expect((await sql('select speed from public.live_battles where id = $1', [battleId]))[0].speed).toBe('normal');
    await fails(rpc(P2, 'set_battle_speed', [battleId, 'turbo']), 'not_your_battle');
    await fails(rpc(P1, 'set_battle_speed', [battleId, 'warp']), 'invalid_speed');
    expect(await rpc(P1, 'set_battle_speed', [battleId, 'turbo'])).toBe('turbo');
    expect((await rpc(null, 'public_live_battle', [battleId])).speed).toBe('turbo');
    await sql('update public.live_battles set player_ids = array[$1::uuid, $2::uuid] where id = $3', [P1, P2, battleId]);
    await fails(rpc(P1, 'set_battle_speed', [battleId, 'fast']), 'battle_not_open');   // someone joined: the pace is fixed
    await fails(rpc(null, 'set_battle_speed', [battleId, 'fast']), 'permission denied');
  });
});

describe('the VaultRush Spins option (0037)', () => {
  it('is on by default; only the creator can change it, only before anyone joins; visitors see it', async () => {
    const id = (await sql(`insert into public.live_battles (creator, case_ids, format, mode, seats, player_ids, server_hash, client_seed)
      values ($1::uuid, '{starter}', '1v1', 'normal', jsonb_build_array(jsonb_build_object('uid', $2::text, 'name', 'Nova', 'bot', false), null), array[$1::uuid], repeat('c', 64), 'cs')
      returning id`, [P1, P1]))[0].id;
    expect((await rpc(null, 'public_live_battle', [id])).vr_spins).toBe(true);
    await fails(rpc(P2, 'set_battle_spins', [id, false]), 'not_your_battle');
    expect(await rpc(P1, 'set_battle_spins', [id, false])).toBe(false);
    expect((await rpc(null, 'public_live_battle', [id])).vr_spins).toBe(false);
    await sql('update public.live_battles set player_ids = array[$1::uuid, $2::uuid] where id = $3', [P1, P2, id]);
    await fails(rpc(P1, 'set_battle_spins', [id, true]), 'battle_not_open');
    await fails(rpc(null, 'set_battle_spins', [id, true]), 'permission denied');
  });
});
