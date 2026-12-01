// @vitest-environment node
// Migration 0029: the legal pages editor, terms versions (with optional re-acceptance) and the privacy request queue.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { realItemMigrations } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

const OWNER = '11111111-1111-1111-1111-111111111111';
const MOD = '33333333-3333-3333-3333-333333333333';
const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';
const P3 = '77777777-7777-4777-8777-777777777777';
const PW = 'Correct-Horse-Battery-9';
const MIGRATIONS = ['0001_core', '0002_live', '0003_live_erasure', '0004_claims_bots_caps', '0005_rounds', '0006_admin', '0007_site_controls', '0008_wallet', '0009_catalogue',
  '0010_solo_games', '0011_live_wallet', '0012_rewards', '0013_crash_pace', ...realItemMigrations(), '0017_bet_caps', '0018_server_limits', '0019_admin_wallet', '0020_rate_limits',
  '0021_admin_control', '0022_catalogue_editor', '0023_rewards_admin', '0024_events', '0025_game_settings', '0026_compliance', '0027_fairness_economy', '0028_risk_analytics', '0029_legal'];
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
  insert into auth.users (id, email) values ${[OWNER, MOD, P1, P2, P3].map((id, i) => `('${id}', 'u${i}@example.com')`).join(', ')};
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
const SECTIONS = [['1. Who we are', ['A paragraph.', ['First point', 'Second point']]], ['2. Contact', ['Write to us.']]];
const audit = (action: string) => sql(`select target_id, before, after, reason from public.admin_audit_log where action = $1 order by id`, [action]);

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(PRELUDE);
  for (const m of MIGRATIONS) await db.exec(readFileSync(new URL(`../supabase/migrations/${m}.sql`, import.meta.url), 'utf8'));
  for (const [id, n] of [[OWNER, 'Mirage'], [MOD, 'Vexx'], [P1, 'Nova'], [P2, 'Orion']] as const) await play(id, 'complete_signup', [n, '2026-11-21', true]);
  await sql(`insert into public.admin_roles (user_id, role, granted_by) values ($1, 'owner', $1), ($2, 'moderator', $1)`, [OWNER, MOD]);
  for (const id of [OWNER, MOD]) await unlock(id);
}, 300_000);
afterAll(async () => { await db.close(); });

describe('terms version', () => {
  it('anyone can read the version in force and the published pages; nothing is published at first', async () => {
    expect(await play(null, 'legal_public')).toEqual({ terms_version: '2026-11-21', reaccept: false, docs: {} });
  });

  it('only legal.edit can publish a version; it needs a reason and a sane version name, and is audited', async () => {
    await fails(rpc(MOD, 'admin_terms_set', ['2026-12-01', true, 'new rules']), 'admin_denied');
    await fails(rpc(OWNER, 'admin_terms_set', ['2026-12-01', true, '']), 'reason_required');
    await fails(rpc(OWNER, 'admin_terms_set', ['bad version!', true, 'new rules']), 'invalid_version');
    expect(await rpc(OWNER, 'admin_terms_set', ['2026-12-01', true, 'new rules'])).toMatchObject({ version: '2026-12-01', reaccept: true, updated_by: 'Mirage' });
    expect((await audit('legal.terms'))[0]).toMatchObject({ before: { version: '2026-11-21', reaccept: false }, after: { version: '2026-12-01', reaccept: true }, reason: 'new rules' });
  });

  it('players who accepted an older version must accept the new one; an outdated version is refused', async () => {
    expect(await play(P1, 'my_terms')).toMatchObject({ current: '2026-12-01', mine: '2026-11-21', must_accept: true });
    await fails(play(P1, 'accept_terms', ['2026-11-21']), 'terms_outdated');
    expect(await play(P1, 'accept_terms', ['2026-12-01'])).toMatchObject({ mine: '2026-12-01', must_accept: false });
    await fails(play(null, 'accept_terms', ['2026-12-01']), 'permission denied');
  });

  it('until they accept, their stakes are refused; after accepting they can play', async () => {
    for (const id of [P1, P2]) await sql(`select public.wallet_credit($1, 100, 'bonus')`, [id]);
    await fails(play(P2, 'plinko_drop', [12, 'normal', 1]), 'terms_outdated');
    expect((await play(P1, 'plinko_drop', [12, 'normal', 1]))).toBeTruthy();
  });

  it('a new sign-up records the version in force, whatever the page sent', async () => {
    await play(P3, 'complete_signup', ['Lyra', '2026-11-21', true]);
    expect((await sql(`select terms_version from public.profiles where id = $1`, [P3]))[0].terms_version).toBe('2026-12-01');
    expect((await play(P3, 'my_terms')).must_accept).toBe(false);
  });

  it('without "accept again" nobody is asked, and staff see who accepted which version', async () => {
    await rpc(OWNER, 'admin_terms_set', ['2026-12-01', false, 'no need to ask']);
    expect((await play(P2, 'my_terms')).must_accept).toBe(false);
    const l = await rpc(OWNER, 'admin_legal');
    expect(l.accepted).toEqual(expect.arrayContaining([{ version: '2026-12-01', players: 2 }, { version: '2026-11-21', players: 3 }]));
  });
});

describe('legal pages', () => {
  it('only legal.edit; a malformed text and an unknown page are refused', async () => {
    await fails(rpc(MOD, 'admin_legal_publish', ['privacy', 'Privacy Policy', 'Intro', JSON.stringify(SECTIONS), 'fix typo']), 'admin_denied');
    await fails(rpc(OWNER, 'admin_legal_publish', ['nope', 'Privacy Policy', 'Intro', JSON.stringify(SECTIONS), 'fix typo']), 'invalid_key');
    for (const bad of [[], [['Heading']], [['Heading', []]], [['Heading', [42]]], [['', ['x']]], [['H', [['']]]]]) {
      await fails(rpc(OWNER, 'admin_legal_publish', ['privacy', 'Privacy Policy', 'Intro', JSON.stringify(bad), 'fix typo']), 'invalid_legal');
    }
    await fails(rpc(OWNER, 'admin_legal_publish', ['privacy', 'P', 'Intro', JSON.stringify(SECTIONS), 'fix typo']), 'invalid_legal');
    await fails(rpc(OWNER, 'admin_legal_publish', ['privacy', 'Privacy Policy', 'Intro', JSON.stringify(SECTIONS), '']), 'reason_required');
  });

  it('publishes versions the game site shows, keeps the history, and can go back to the text in the code', async () => {
    expect(await rpc(OWNER, 'admin_legal_publish', ['privacy', 'Privacy Policy', 'Intro one', JSON.stringify(SECTIONS), 'first edit'])).toEqual({ key: 'privacy', version: 1, builtin: false });
    await rpc(OWNER, 'admin_legal_publish', ['privacy', 'Privacy Policy', 'Intro two', JSON.stringify(SECTIONS), 'second edit']);
    const pub = await play(null, 'legal_public');
    expect(pub.docs.privacy).toMatchObject({ version: 2, title: 'Privacy Policy', intro: 'Intro two', sections: SECTIONS });
    const l = await rpc(OWNER, 'admin_legal');
    expect(l.docs.privacy.map((d: any) => [d.version, d.note, d.by])).toEqual([[2, 'second edit', 'Mirage'], [1, 'first edit', 'Mirage']]);
    expect(await rpc(OWNER, 'admin_legal_doc', ['privacy', 1])).toMatchObject({ intro: 'Intro one', sections: SECTIONS });
    await fails(rpc(OWNER, 'admin_legal_doc', ['privacy', 9]), 'legal_not_found');
    expect(await rpc(OWNER, 'admin_legal_publish', ['privacy', null, null, null, 'back to the code'])).toEqual({ key: 'privacy', version: 3, builtin: true });
    expect((await play(null, 'legal_public')).docs).toEqual({});
    expect((await audit('legal.publish')).map(a => [a.target_id, a.after.version, a.after.builtin])).toEqual([['privacy', 1, false], ['privacy', 2, false], ['privacy', 3, true]]);
  });

  it('nobody reads the tables directly', async () => {
    for (const t of ['legal_docs', 'legal_settings', 'privacy_requests']) await fails(as(P1, 'aal1', () => db.query(`select * from public.${t}`)), 'permission denied');
  });
});

describe('privacy requests', () => {
  it('a player asks; a correction needs a note; one open request per kind; they can withdraw it', async () => {
    await fails(play(P1, 'request_privacy', ['nonsense', '']), 'invalid_request');
    await fails(play(P1, 'request_privacy', ['correction', '']), 'invalid_request');
    const mine = await play(P1, 'request_privacy', ['access', '']);
    expect(mine[0]).toMatchObject({ kind: 'access', status: 'pending', response: null });
    await fails(play(P1, 'request_privacy', ['access', 'again']), 'request_pending');
    const w = await play(P1, 'request_privacy', ['objection', 'no marketing please']);
    expect(w).toHaveLength(2);
    expect((await play(P1, 'withdraw_privacy_request', [w[0].id]))[0].status).toBe('withdrawn');
    await fails(play(P1, 'withdraw_privacy_request', [w[0].id]), 'request_closed');
    await fails(play(P2, 'withdraw_privacy_request', [mine[0].id]), 'request_closed');                // not theirs
  });

  it('staff with privacy.requests answer it; the answer needs text, the player sees it, and it is audited', async () => {
    await play(P2, 'request_privacy', ['erasure', 'please remove me']);
    await fails(rpc(MOD, 'admin_privacy_requests', ['pending']), 'admin_denied');
    const q = await rpc(OWNER, 'admin_privacy_requests', ['pending']);
    expect(q.counts).toMatchObject({ pending: 2, withdrawn: 1 });
    expect(q.rows.map((r: any) => [r.name, r.kind])).toEqual([['Nova', 'access'], ['Orion', 'erasure']]);    // oldest open first
    const id = q.rows[0].id;
    await fails(rpc(OWNER, 'admin_privacy_decide', [id, 'done', '']), 'reason_required');
    await fails(rpc(OWNER, 'admin_privacy_decide', [id, 'maybe', 'fine by us']), 'invalid_request');
    expect(await rpc(OWNER, 'admin_privacy_decide', [id, 'done', 'Use Account > Cloud Account > Download my data.'])).toEqual({ id, status: 'done' });
    await fails(rpc(OWNER, 'admin_privacy_decide', [id, 'declined', 'again']), 'request_closed');
    expect((await play(P1, 'my_privacy_requests')).find((r: any) => r.id === id)).toMatchObject({ status: 'done', response: 'Use Account > Cloud Account > Download my data.' });
    expect((await audit('privacy.decide'))[0]).toMatchObject({ target_id: P1, after: { status: 'done', request: id } });
    expect((await rpc(OWNER, 'admin_privacy_requests', [''])).rows).toHaveLength(3);
  });

  it('the player\'s data download includes their requests (without who handled them)', async () => {
    const d = await play(P1, 'export_my_data');
    expect(d.privacy_requests.map((r: any) => r.kind).sort()).toEqual(['access', 'objection']);
    expect(d.privacy_requests[0]).not.toHaveProperty('handled_by');
    expect(d).toHaveProperty('fingerprints');
  });
});

describe('re-running', () => {
  it('changes nothing', async () => {
    const before = await sql(`select (select count(*)::int from public.legal_docs) as d, (select count(*)::int from public.privacy_requests) as r, (select terms_version from public.legal_settings) as v`);
    await db.exec(readFileSync(new URL('../supabase/migrations/0029_legal.sql', import.meta.url), 'utf8'));
    expect(await sql(`select (select count(*)::int from public.legal_docs) as d, (select count(*)::int from public.privacy_requests) as r, (select terms_version from public.legal_settings) as v`)).toEqual(before);
    await play(P3, 'export_my_data');                                                                   // the patched function still works
  });
});
