-- Vaultrush 0031: admin step G, part 3: developer and test tools. Run after 0030. Running it again changes nothing.
-- Everything here needs dev.tools (the Owner by default). Nothing lets staff act as a player or skip a game's rules in production.
--
--   * View as player: a read-only picture of what one player's account holds and sees (balance, limits, rewards, items, recent bets,
--     seed fingerprints, verification, terms, open games). Never their login, never an unrevealed seed. Each look is audited.
--   * Feature flags: switch a piece of the game site on for nobody, staff, named players or everyone (src/flags.ts reads them).
--   * Seed calculator: what a given seed gives in Crash, Double, Coinflip, Cases and Plinko, with the database's own formulas.
--   * Game simulator: many rounds with fresh random seeds, using the database's formulas, to compare the observed return with the maths.
--   * Environment: "production" (the default) or "test". Only the SQL editor can change it. Moving a live round forward in time works
--     only in a test project.
--   * The list of migrations the System page checks is a table (system_migration_probes; the current 0030 creates it, and a database that
--     ran the earlier 0030 gets it here). Every new migration adds its own row.

-- ============================ the migration list becomes a table ===============================================================
create table if not exists public.system_migration_probes (
  n      integer primary key,
  name   text not null unique,
  kind   text not null check (kind in ('table', 'fn', 'item', 'case', 'def')),
  target text not null
);
alter table public.system_migration_probes enable row level security;
revoke all on public.system_migration_probes from anon, authenticated;
insert into public.system_migration_probes (n, name, kind, target) values
  (1, '0001_core', 'table', 'public.wallets'), (2, '0002_live', 'table', 'public.live_battles'), (3, '0003_live_erasure', 'def', 'delete_account|live_coinflips'),
  (4, '0004_claims_bots_caps', 'table', 'public.free_claims'), (5, '0005_rounds', 'table', 'public.game_rounds'), (6, '0006_admin', 'table', 'public.admin_roles'),
  (7, '0007_site_controls', 'table', 'public.site_controls'), (8, '0008_wallet', 'fn', 'sell_items'), (9, '0009_catalogue', 'table', 'public.catalog_items'),
  (10, '0010_solo_games', 'fn', 'mines_active'), (11, '0011_live_wallet', 'fn', 'live_battle_settle'), (12, '0012_rewards', 'fn', 'claim_faucet'),
  (13, '0013_crash_pace', 'fn', 'crash_rate'),
  (14, '0014_real_items_1', 'item', 'skin-56ddbaec8869_0_so'), (15, '0014_real_items_2', 'item', 'skin-2da1ee3a50e4_4'), (16, '0014_real_items_3', 'item', 'skin-cf4c11689014_1'),
  (17, '0014_real_items_4', 'item', 'skin-562a47f22d9c_1'), (18, '0014_real_items_5', 'item', 'skin-c7022c5196b6_0_st'), (19, '0015_real_cases', 'case', 'millionaire'),
  (20, '0016_ops_events', 'table', 'public.ops_settings'), (21, '0017_bet_caps', 'def', 'wallet_gate|when 0 then 10000'), (22, '0018_server_limits', 'fn', 'my_limits'),
  (23, '0019_admin_wallet', 'fn', 'admin_wallet_adjust'), (24, '0020_rate_limits', 'table', 'public.promo_attempts'), (25, '0021_admin_control', 'fn', 'admin_round_verify'),
  (26, '0022_catalogue_editor', 'fn', 'admin_catalogue_restore'), (27, '0023_rewards_admin', 'fn', 'admin_announce_end'), (28, '0024_events', 'table', 'public.races'),
  (29, '0025_game_settings', 'fn', 'admin_game_settings_save'), (30, '0026_compliance', 'fn', 'admin_rg_apply'), (31, '0027_fairness_economy', 'fn', 'admin_economy'),
  (32, '0028_risk_analytics', 'table', 'public.risk_seen'), (33, '0029_legal', 'table', 'public.legal_docs'), (34, '0030_system', 'table', 'public.error_events'),
  (35, '0031_dev_tools', 'table', 'public.feature_flags')
on conflict (name) do nothing;

create or replace function public.system_migrations() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.system_migration_probes; ok boolean; res jsonb := '[]';
begin
  for r in select * from public.system_migration_probes order by n loop
    ok := case r.kind
      when 'table' then to_regclass(r.target) is not null
      when 'fn' then public.system_fn(r.target)
      when 'item' then to_regclass('public.catalog_items') is not null and exists (select 1 from public.catalog_items where id = r.target)
      when 'case' then to_regclass('public.catalog_cases') is not null and exists (select 1 from public.catalog_cases where id = r.target)
      when 'def' then exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
                        and proname = split_part(r.target, '|', 1) and position(split_part(r.target, '|', 2) in pg_get_functiondef(oid)) > 0)
    end;
    res := res || jsonb_build_object('name', r.name, 'ok', coalesce(ok, false));
  end loop;
  return res;
end $$;

-- ============================ environment ======================================================================================
create table if not exists public.dev_settings (
  id          integer primary key default 1 check (id = 1),
  environment text not null default 'production' check (environment in ('production', 'test'))
);
alter table public.dev_settings enable row level security;
revoke all on public.dev_settings from anon, authenticated;
insert into public.dev_settings (id) values (1) on conflict (id) do nothing;
create or replace function public.dev_is_test() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select environment = 'test' from public.dev_settings where id = 1), false)
$$;

-- ============================ feature flags ====================================================================================
create table if not exists public.feature_flags (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  description text not null default '' check (char_length(description) <= 300),
  audience    text not null default 'nobody' check (audience in ('nobody', 'staff', 'listed', 'everyone')),
  players     uuid[] not null default '{}',
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);
alter table public.feature_flags enable row level security;
revoke all on public.feature_flags from anon, authenticated;

-- The flags that are on for whoever is asking (signed out: only those on for everyone).
create or replace function public.my_flags() returns text[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(f.key order by f.key), '{}') from public.feature_flags f
   where f.audience = 'everyone'
      or (auth.uid() is not null and f.audience = 'staff' and public.admin_role_of(auth.uid()) is not null)
      or (auth.uid() is not null and f.audience = 'listed' and auth.uid() = any (f.players))
$$;

create or replace function public.admin_flags() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('key', f.key, 'description', f.description, 'audience', f.audience,
           'players', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name) order by p.display_name) from public.profiles p where p.id = any (f.players)), '[]'::jsonb),
           'updated_at', f.updated_at, 'updated_by', (select display_name from public.profiles where id = f.updated_by)) order by f.key) from public.feature_flags f), '[]'::jsonb);
end $$;

-- p_players: display names (any case) of the players a "listed" flag is on for.
create or replace function public.admin_flag_save(p_key text, p_description text, p_audience text, p_players text[], p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); r text := public.admin_need_reason(p_reason); k text := lower(trim(coalesce(p_key, ''))); ids uuid[] := '{}'; nm text; pid uuid; old jsonb;
begin
  if k !~ '^[a-z][a-z0-9_]{1,39}$' then raise exception 'invalid_flag'; end if;
  if p_audience is null or p_audience not in ('nobody', 'staff', 'listed', 'everyone') then raise exception 'invalid_flag'; end if;
  if char_length(coalesce(p_description, '')) > 300 or coalesce(array_length(p_players, 1), 0) > 200 then raise exception 'invalid_flag'; end if;
  foreach nm in array coalesce(p_players, '{}') loop
    select id into pid from public.profiles where lower(display_name) = lower(trim(nm)) and deleted_at is null;
    if pid is null then raise exception 'player_not_found'; end if;
    if not pid = any (ids) then ids := ids || pid; end if;
  end loop;
  select to_jsonb(f) - 'updated_at' - 'updated_by' into old from public.feature_flags f where f.key = k;
  insert into public.feature_flags (key, description, audience, players, updated_at, updated_by) values (k, trim(coalesce(p_description, '')), p_audience, ids, now(), uid)
  on conflict (key) do update set description = excluded.description, audience = excluded.audience, players = excluded.players, updated_at = now(), updated_by = uid;
  perform public.admin_log('dev.flag', 'flag', k, old, jsonb_build_object('audience', p_audience, 'players', coalesce(array_length(ids, 1), 0)), r);
  return public.admin_flags();
end $$;

create or replace function public.admin_flag_delete(p_key text, p_reason text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); r text := public.admin_need_reason(p_reason); old jsonb;
begin
  delete from public.feature_flags f where f.key = p_key returning to_jsonb(f) into old;
  if old is null then raise exception 'flag_not_found'; end if;
  perform public.admin_log('dev.flag_delete', 'flag', p_key, old - 'updated_at' - 'updated_by', null, r);
  return public.admin_flags();
end $$;

-- ============================ view as player ===================================================================================
create or replace function public.admin_view_as(p_user uuid) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); p public.profiles; res jsonb; s public.legal_settings;
begin
  select * into p from public.profiles where id = p_user;
  if not found then raise exception 'player_not_found'; end if;
  select * into s from public.legal_settings where id = 1;
  res := jsonb_build_object(
    'player', jsonb_build_object('id', p.id, 'name', p.display_name, 'joined', p.created_at, 'closed', p.deleted_at is not null, 'level', public.player_level(p.id),
                                 'terms_version', p.terms_version, 'terms_current', s.terms_version, 'must_accept', s.reaccept and p.terms_version is distinct from s.terms_version,
                                 'staff_role', public.admin_role_of(p.id)),
    'wallet', (select jsonb_build_object('balance', w.balance, 'wagered', w.wagered, 'won', w.won) from public.wallets w where w.user_id = p.id),
    'controls', (select to_jsonb(c) - 'user_id' from public.account_controls c where c.user_id = p.id),
    'pending_limits', coalesce((select jsonb_agg(jsonb_build_object('key', l.key, 'value', l.value, 'effective_at', l.effective_at) order by l.effective_at) from public.limit_changes l where l.user_id = p.id), '[]'::jsonb),
    'rewards', (select to_jsonb(r) - 'user_id' from public.player_rewards r where r.user_id = p.id),
    'items', jsonb_build_object('count', (select count(*) from public.inventory where user_id = p.id),
                                'value', (select coalesce(sum(i.value), 0) from public.inventory v join public.catalog_items i on i.id = v.item_id where v.user_id = p.id),
                                'best', coalesce((select jsonb_agg(jsonb_build_object('item', x.item_id, 'name', x.name, 'value', x.value) order by x.value desc)
                                                  from (select v.item_id, coalesce(i.weapon || ' | ' || i.skin, i.name) as name, i.value from public.inventory v join public.catalog_items i on i.id = v.item_id
                                                         where v.user_id = p.id order by i.value desc limit 10) x), '[]'::jsonb)),
    'bets', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'game', b.game, 'amount', b.amount, 'payout', b.payout, 'at', b.created_at) order by b.id desc)
                      from (select * from public.bets where user_id = p.id order by id desc limit 20) b), '[]'::jsonb),
    -- only fingerprints and nonces: an unrevealed seed is never shown, not even to staff
    'seeds', coalesce((select jsonb_agg(jsonb_build_object('status', sp.status, 'server_hash', sp.server_hash, 'client_seed', sp.client_seed, 'nonce', sp.nonce)
                       order by case sp.status when 'active' then 0 else 1 end) from public.seed_pairs sp where sp.user_id = p.id and sp.status in ('active', 'next')), '[]'::jsonb),
    'flags', coalesce((select jsonb_agg(jsonb_build_object('kind', f.kind, 'until', f.until)) from public.account_flags f where f.user_id = p.id and f.lifted_at is null and (f.until is null or f.until > now())), '[]'::jsonb),
    'open_games', jsonb_build_object(
      'battles', (select count(*) from public.live_battles where p.id = any (player_ids) and status = 'waiting'),
      'coinflips', (select count(*) from public.live_coinflips where (creator = p.id or joiner = p.id) and status = 'waiting'),
      'mines', (select count(*) from public.mines_games where user_id = p.id and status = 'active')),
    'feature_flags', (select coalesce(array_agg(f.key order by f.key), '{}') from public.feature_flags f
                       where f.audience = 'everyone' or (f.audience = 'staff' and public.admin_role_of(p.id) is not null) or (f.audience = 'listed' and p.id = any (f.players))));
  perform public.admin_log('dev.view_as', 'player', p_user::text, null, null, null);
  return res;
end $$;

-- ============================ seed calculator ==================================================================================
-- Crash, Double and Coinflip rounds use the round's own seed and id; Cases and Plinko use a player's seed pair (server seed, client seed, nonce).
create or replace function public.admin_dev_calc(p_game text, p_seed text, p_id bigint, p_client text, p_nonce integer, p_params jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); f double precision; fl double precision[]; n integer; tk integer; it record; rows integer; risk text; path integer[] := '{}'; bucket integer := 0; tbl numeric[];
begin
  if p_seed is null or char_length(p_seed) not between 1 and 200 then raise exception 'invalid_seed'; end if;
  if p_game in ('crash', 'double', 'coinflip') and p_id is null then raise exception 'invalid_seed'; end if;
  if p_game in ('cases', 'plinko') and (p_client is null or p_nonce is null or p_nonce < 0) then raise exception 'invalid_seed'; end if;
  case p_game
    when 'crash' then f := public.round_float(p_seed, p_id); return jsonb_build_object('hash', encode(digest(p_seed, 'sha256'), 'hex'), 'float', f, 'point', public.crash_point_of(f));
    when 'double' then f := public.round_float(p_seed, p_id); n := floor(f * 15)::integer;
      return jsonb_build_object('hash', encode(digest(p_seed, 'sha256'), 'hex'), 'float', f, 'n', n,
                                'lanes', (select jsonb_object_agg(l, public.double_lane_wins(l, n)) from unnest(array['gray', 'purple', 'green', 'bait']) l));
    when 'coinflip' then f := (('x' || substr(encode(hmac(p_id::text || ':0:0', p_seed, 'sha256'), 'hex'), 1, 8))::bit(32)::bigint)::double precision / 4294967296.0;
      return jsonb_build_object('hash', encode(digest(p_seed, 'sha256'), 'hex'), 'float', f, 'side', case when f < 0.5 then 'bolt' else 'star' end);
    when 'cases' then
      fl := public.fair_floats(p_seed, p_client, p_nonce, 1); tk := floor(fl[1] * 100000)::integer;
      select e.item_id, coalesce(i.weapon || ' | ' || i.skin, i.name) as name, i.value into it from public.catalog_case_entries e join public.catalog_items i on i.id = e.item_id
       where e.case_id = p_params ->> 'case' and tk between e.ticket_from and e.ticket_to;
      if it.item_id is null then raise exception 'case_not_found'; end if;
      return jsonb_build_object('hash', encode(digest(p_seed, 'sha256'), 'hex'), 'float', fl[1], 'ticket', tk, 'item', it.item_id, 'name', it.name, 'value', it.value);
    when 'plinko' then
      rows := coalesce((p_params ->> 'rows')::integer, 12); risk := coalesce(p_params ->> 'risk', 'normal');
      tbl := public.plinko_table(rows, risk);
      if tbl is null then raise exception 'invalid_game'; end if;
      fl := public.fair_floats(p_seed, p_client, p_nonce, rows);
      for i in 1 .. rows loop path := path || case when fl[i] >= 0.5 then 1 else 0 end; bucket := bucket + path[i]; end loop;
      return jsonb_build_object('hash', encode(digest(p_seed, 'sha256'), 'hex'), 'path', to_jsonb(path), 'bucket', bucket, 'mult', tbl[bucket + 1]);
    else raise exception 'invalid_game';
  end case;
end $$;

-- ============================ game simulator ===================================================================================
-- p_n rounds with fresh random seeds. Returns the average return per coin staked and its spread, next to what the maths says.
create or replace function public.admin_dev_simulate(p_game text, p_n integer, p_params jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); n integer := least(greatest(coalesce(p_n, 1000), 10), 20000); i integer; f double precision; fl double precision[];
        ret double precision; sum_r double precision := 0; sum_r2 double precision := 0; hits integer := 0; target numeric; lane text; price numeric; cid text; tbl numeric[];
        rows integer; risk text; bucket integer; seed text; k integer; expected numeric; best double precision := 0;
begin
  if p_game = 'crash' then
    target := coalesce((p_params ->> 'target')::numeric, 2);
    if target < 1.01 or target > 1000 then raise exception 'invalid_target'; end if;
    expected := 0.97;
  elsif p_game = 'double' then
    lane := coalesce(p_params ->> 'lane', 'gray');
    if lane not in ('gray', 'purple', 'green', 'bait') then raise exception 'invalid_game'; end if;
    expected := round(public.double_lane_pay(lane) * (select count(*) from generate_series(0, 14) x where public.double_lane_wins(lane, x)) / 15.0, 4);
  elsif p_game = 'plinko' then
    rows := coalesce((p_params ->> 'rows')::integer, 12); risk := coalesce(p_params ->> 'risk', 'normal'); tbl := public.plinko_table(rows, risk);
    if tbl is null then raise exception 'invalid_game'; end if;
    expected := 0.97;
  elsif p_game = 'cases' then
    cid := p_params ->> 'case'; select c.price into price from public.catalog_cases c where c.id = cid;
    if price is null or price <= 0 then raise exception 'case_not_found'; end if;
    expected := round(public.catalog_case_ev(cid) / price, 4);
  else raise exception 'invalid_game';
  end if;
  for i in 1 .. n loop
    seed := encode(gen_random_bytes(16), 'hex');
    if p_game = 'crash' then
      f := public.round_float(seed, i); ret := case when public.crash_point_of(f) >= target then target else 0 end;
    elsif p_game = 'double' then
      f := public.round_float(seed, i); ret := case when public.double_lane_wins(lane, floor(f * 15)::integer) then public.double_lane_pay(lane) else 0 end;
    elsif p_game = 'plinko' then
      fl := public.fair_floats(seed, 'sim', i, rows); bucket := 0;
      for k in 1 .. rows loop if fl[k] >= 0.5 then bucket := bucket + 1; end if; end loop;
      ret := tbl[bucket + 1];
    else
      fl := public.fair_floats(seed, 'sim', i, 1);
      select it.value / price into ret from public.catalog_case_entries e join public.catalog_items it on it.id = e.item_id
       where e.case_id = cid and floor(fl[1] * 100000)::integer between e.ticket_from and e.ticket_to;
    end if;
    ret := coalesce(ret, 0);
    sum_r := sum_r + ret; sum_r2 := sum_r2 + ret * ret; best := greatest(best, ret);
    if ret > 0 then hits := hits + 1; end if;
  end loop;
  return jsonb_build_object('game', p_game, 'n', n, 'params', p_params, 'return', round((sum_r / n)::numeric, 4), 'expected', expected,
    -- standard error of the mean: the observed return is usually within two of these of the maths
    'std_error', round(sqrt(greatest(sum_r2 / n - (sum_r / n) ^ 2, 0) / n)::numeric, 4),
    'hit_rate', round(hits::numeric / n, 4), 'best', round(best::numeric, 2));
end $$;

-- ============================ time travel (test projects only) =================================================================
create or replace function public.admin_dev_round_skip(p_game text, p_seconds integer) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools'); r public.game_rounds;
begin
  if not public.dev_is_test() then raise exception 'production_only_off'; end if;
  if p_game not in ('crash', 'double') or p_seconds is null or p_seconds not between 1 and 600 then raise exception 'invalid_game'; end if;
  update public.game_rounds set betting_ends_at = betting_ends_at - make_interval(secs => p_seconds)
   where id = (select id from public.game_rounds where game = p_game and status <> 'finished' order by id desc limit 1) returning * into r;
  if not found then raise exception 'round_not_found'; end if;
  perform public.admin_log('dev.round_skip', 'round', r.id::text, null, jsonb_build_object('game', p_game, 'seconds', p_seconds), null);
  r := public.advance_round_internal(p_game);
  return jsonb_build_object('id', r.id, 'status', r.status);
end $$;

create or replace function public.admin_dev_info() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('dev.tools');
begin
  return jsonb_build_object('environment', (select environment from public.dev_settings where id = 1),
    'cases', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'price', price) order by price) from public.catalog_cases), '[]'::jsonb));
end $$;

-- ============================ privileges ==========================================================================================
revoke execute on function public.dev_is_test() from public, anon, authenticated;
revoke execute on function public.my_flags(), public.admin_flags(), public.admin_flag_save(text, text, text, text[], text), public.admin_flag_delete(text, text),
  public.admin_view_as(uuid), public.admin_dev_calc(text, text, bigint, text, integer, jsonb), public.admin_dev_simulate(text, integer, jsonb),
  public.admin_dev_round_skip(text, integer), public.admin_dev_info() from public;
grant execute on function public.my_flags() to anon, authenticated;
revoke execute on function public.admin_flags(), public.admin_flag_save(text, text, text, text[], text), public.admin_flag_delete(text, text),
  public.admin_view_as(uuid), public.admin_dev_calc(text, text, bigint, text, integer, jsonb), public.admin_dev_simulate(text, integer, jsonb),
  public.admin_dev_round_skip(text, integer), public.admin_dev_info() from anon;
grant execute on function public.admin_flags(), public.admin_flag_save(text, text, text, text[], text), public.admin_flag_delete(text, text),
  public.admin_view_as(uuid), public.admin_dev_calc(text, text, bigint, text, integer, jsonb), public.admin_dev_simulate(text, integer, jsonb),
  public.admin_dev_round_skip(text, integer), public.admin_dev_info() to authenticated;
