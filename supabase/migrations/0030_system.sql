-- Vaultrush 0030: admin step G, part 2: system health. Run after 0029. Running it again changes nothing.
--
--   * System page (system.view): which migrations this database has (each one is recognised by something it created), database size,
--     connections, live subscriptions, the biggest tables, the latest Crash and Double rounds, the operator alerts' state, and error reports.
--   * Health check (system.manage): every migration present, each wallet's balance equal to its last ledger entry, no live game stuck,
--     operator alerts delivering, error rate. Each run is stored with who ran it and written to the audit log.
--   * Error reports: when the game site hits an error it sends the error message (with e-mail addresses and ids removed), the script file
--     and line, the page section, the browser family and whether someone was signed in. No account, no IP address, nothing else. Reports
--     are kept 30 days; at most 60 a minute are stored. The Privacy Policy says so.

-- ============================ which migrations are here =========================================================================
create or replace function public.system_fn(p_name text) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = p_name)
$$;

-- The list lives in a table: every later migration adds its own row (0031 onwards).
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
  (32, '0028_risk_analytics', 'table', 'public.risk_seen'), (33, '0029_legal', 'table', 'public.legal_docs'), (34, '0030_system', 'table', 'public.error_events')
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

-- ============================ error reports =====================================================================================
create table if not exists public.error_events (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  message   text not null,
  source    text,
  route     text,
  browser   text,
  signed_in boolean not null default false
);
create index if not exists error_events_at on public.error_events (at);
alter table public.error_events enable row level security;
revoke all on public.error_events from anon, authenticated;

-- Removes what could identify someone from an error message: e-mail addresses, ids and long numbers.
create or replace function public.system_scrub(p_text text) returns text language sql immutable as $$
  select left(regexp_replace(regexp_replace(regexp_replace(coalesce(p_text, ''),
           '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+', '<email>', 'g'),
           '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<id>', 'g'),
           '[0-9]{6,}', '<n>', 'g'), 300)
$$;

-- Called by the game site (signed in or not). Never fails the page: anything malformed or over the limit is dropped quietly.
create or replace function public.report_error(p_message text, p_source text default null, p_route text default null, p_browser text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare msg text := trim(public.system_scrub(p_message));
begin
  if char_length(msg) < 3 then return; end if;
  delete from public.error_events where at < now() - interval '30 days';
  if (select count(*) from public.error_events where at > now() - interval '1 minute') >= 60 then return; end if;
  insert into public.error_events (message, source, route, browser, signed_in)
  values (msg,
          case when p_source ~ '^/assets/[A-Za-z0-9._-]{1,80}\.js(:[0-9]{1,7}:[0-9]{1,7})?$' then p_source when p_source is null or p_source = '' then null else 'other' end,
          case when p_route ~ '^#?/[a-z0-9/_-]{0,40}$' then p_route end,
          case when p_browser in ('chrome', 'edge', 'firefox', 'safari', 'opera', 'other') then p_browser else 'other' end,
          auth.uid() is not null);
end $$;

-- ============================ health check ======================================================================================
create table if not exists public.system_checks (
  id      bigint generated always as identity primary key,
  ran_at  timestamptz not null default now(),
  ran_by  uuid,
  ok      boolean not null,
  results jsonb not null
);
alter table public.system_checks enable row level security;
revoke all on public.system_checks from anon, authenticated;

-- Each result: key, label, level (ok, warn or fail) and a detail.
create or replace function public.system_health() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare res jsonb := '[]'; missing text[]; n integer; names text[]; ops public.ops_settings; codes jsonb; errs integer;
begin
  select array_agg(x ->> 'name') into missing from jsonb_array_elements(public.system_migrations()) x where not (x ->> 'ok')::boolean;
  res := res || jsonb_build_object('key', 'migrations', 'label', 'Every migration is in the database',
    'level', case when missing is null then 'ok' else 'fail' end, 'detail', case when missing is null then 'All present.' else 'Missing: ' || array_to_string(missing, ', ') end);

  -- every open account's balance equals the balance after its last ledger entry (closing an account zeroes it separately, so closed ones are skipped)
  select count(*), (array_agg(p.display_name))[1:5] into n, names
    from public.wallets w join public.profiles p on p.id = w.user_id and p.deleted_at is null
    cross join lateral (select l.balance_after from public.ledger l where l.user_id = w.user_id order by l.id desc limit 1) last
   where last.balance_after <> w.balance;
  res := res || jsonb_build_object('key', 'ledger', 'label', 'Each balance matches its last ledger entry',
    'level', case when n = 0 then 'ok' else 'fail' end, 'detail', case when n = 0 then 'All wallets match.' else n || ' wallet(s) differ, for example ' || array_to_string(names, ', ') || '. Open them on the Wallets page.' end);

  -- live games that should have finished or been cleaned up by now
  select count(*) into n from public.live_battles where status = 'waiting' and created_at < now() - interval '2 hours';
  select n + count(*) into n from public.live_coinflips where status = 'waiting' and created_at < now() - interval '2 hours';
  select n + count(*) into n from public.game_rounds where status <> 'finished' and created_at < now() - interval '10 minutes';
  res := res || jsonb_build_object('key', 'stuck', 'label', 'No live game is stuck',
    'level', case when n = 0 then 'ok' else 'warn' end, 'detail', case when n = 0 then 'Nothing waiting too long.' else n || ' lobby or round is older than it should be. Live rooms and Rounds show them; they are cleaned up when players next visit.' end);

  -- operator alerts
  select * into ops from public.ops_settings where id = 1;
  if not coalesce(ops.enabled, false) then
    res := res || jsonb_build_object('key', 'alerts', 'label', 'Operator alerts are delivered', 'level', 'warn', 'detail', 'Alerts are switched off.');
  elsif to_regclass('net._http_response') is null then
    res := res || jsonb_build_object('key', 'alerts', 'label', 'Operator alerts are delivered', 'level', 'warn', 'detail', 'Alerts are on, but delivery results cannot be read here.');
  else
    execute $q$select coalesce(jsonb_object_agg(coalesce(status_code::text, 'no answer'), n), '{}') from (select status_code, count(*) as n from net._http_response
              where created > now() - interval '1 day' group by 1) s$q$ into codes;
    res := res || jsonb_build_object('key', 'alerts', 'label', 'Operator alerts are delivered',
      'level', case when codes = '{}'::jsonb or (select bool_and(k ~ '^2') from jsonb_object_keys(codes) k) then 'ok' else 'warn' end,
      'detail', case when codes = '{}'::jsonb then 'No alert was sent in the last day.' else 'Last day, by answer: ' || codes::text end);
  end if;

  select count(*) into errs from public.error_events where at > now() - interval '1 day';
  res := res || jsonb_build_object('key', 'errors', 'label', 'Few page errors', 'level', case when errs < 20 then 'ok' when errs < 200 then 'warn' else 'fail' end,
    'detail', errs || ' error report(s) from the game site in the last day.');
  return res;
end $$;

-- ============================ the admin side ======================================================================================
create or replace function public.admin_system() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('system.view'); rt bigint;
begin
  if to_regclass('realtime.subscription') is not null then execute 'select count(*) from realtime.subscription' into rt; end if;
  return jsonb_build_object(
    'now', now(), 'postgres', split_part(version(), ' ', 2),
    'db_bytes', pg_database_size(current_database()),
    'connections', (select count(*) from pg_stat_activity where datname = current_database()),
    'realtime', rt,
    'tables', coalesce((select jsonb_agg(jsonb_build_object('name', t.relname, 'rows', t.n_live_tup, 'bytes', pg_total_relation_size(t.relid)) order by pg_total_relation_size(t.relid) desc)
                        from (select * from pg_stat_user_tables where schemaname = 'public' order by pg_total_relation_size(relid) desc limit 100) t), '[]'::jsonb),
    'migrations', public.system_migrations(),
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('game', g.game, 'id', g.id, 'status', g.status, 'at', g.created_at))
                        from (select distinct on (game) game, id, status, created_at from public.game_rounds order by game, id desc) g), '[]'::jsonb),
    'alerts', (select jsonb_build_object('enabled', enabled, 'events', events, 'webhook_set', webhook_url <> '') from public.ops_settings where id = 1),
    'errors', jsonb_build_object(
      'day', (select count(*) from public.error_events where at > now() - interval '1 day'),
      'week', (select count(*) from public.error_events where at > now() - interval '7 days'),
      'top', coalesce((select jsonb_agg(jsonb_build_object('message', message, 'source', source, 'count', n, 'last', last_at, 'routes', routes, 'signed_in', s_in) order by n desc, last_at desc)
                       from (select message, source, count(*) as n, max(at) as last_at, array_remove(array_agg(distinct route), null) as routes, count(*) filter (where signed_in) as s_in
                               from public.error_events where at > now() - interval '7 days' group by message, source order by count(*) desc limit 30) e), '[]'::jsonb)),
    'checks', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'at', c.ran_at, 'by', (select display_name from public.profiles where id = c.ran_by), 'ok', c.ok, 'results', c.results) order by c.id desc)
                        from (select * from public.system_checks order by id desc limit 10) c), '[]'::jsonb),
    'can_manage', public.admin_has_perm(public.admin_role_of(uid), 'system.manage'));
end $$;

create or replace function public.admin_health_check() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('system.manage'); res jsonb := public.system_health(); ok boolean; cid bigint;
begin
  ok := not exists (select 1 from jsonb_array_elements(res) x where x ->> 'level' = 'fail');
  insert into public.system_checks (ran_by, ok, results) values (uid, ok, res) returning id into cid;
  perform public.admin_log('system.health_check', null, null, null, jsonb_build_object('ok', ok, 'id', cid), null);
  return jsonb_build_object('id', cid, 'ok', ok, 'results', res);
end $$;

create or replace function public.admin_errors_clear(p_reason text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('system.manage'); r text := public.admin_need_reason(p_reason); n integer;
begin
  delete from public.error_events;
  get diagnostics n = row_count;
  perform public.admin_log('system.errors_clear', null, null, null, jsonb_build_object('removed', n), r);
  return jsonb_build_object('removed', n);
end $$;

-- ============================ privileges ==========================================================================================
revoke execute on function public.system_fn(text), public.system_migrations(), public.system_scrub(text), public.system_health() from public, anon, authenticated;
revoke execute on function public.report_error(text, text, text, text), public.admin_system(), public.admin_health_check(), public.admin_errors_clear(text) from public;
grant execute on function public.report_error(text, text, text, text) to anon, authenticated;
revoke execute on function public.admin_system(), public.admin_health_check(), public.admin_errors_clear(text) from anon;
grant execute on function public.admin_system(), public.admin_health_check(), public.admin_errors_clear(text) to authenticated;
