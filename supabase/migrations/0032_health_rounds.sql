-- Vaultrush 0032: the health check stops counting idle Crash and Double rounds as stuck. Run after 0031. Running it again changes nothing.
-- Rounds move on only while someone has the game open, so on a quiet site the latest round simply waits: that is normal, not a fault.
-- Lobbies (battles, coinflips) waiting over 2 hours are still flagged.

insert into public.system_migration_probes (n, name, kind, target) values (36, '0032_health_rounds', 'def', 'system_health|No lobby is stuck')
on conflict (name) do nothing;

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

  -- lobbies that should have been cleaned up by now. Crash and Double rounds are not counted: they move on only while someone has the game
  -- open (the next visit catches up at once), so an unfinished round on a quiet site is normal.
  select count(*) into n from public.live_battles where status = 'waiting' and created_at < now() - interval '2 hours';
  select n + count(*) into n from public.live_coinflips where status = 'waiting' and created_at < now() - interval '2 hours';
  res := res || jsonb_build_object('key', 'stuck', 'label', 'No lobby is stuck',
    'level', case when n = 0 then 'ok' else 'warn' end, 'detail', case when n = 0 then 'Nothing waiting too long.' else n || ' lobby has been waiting over 2 hours. Live rooms shows it; it is cancelled and refunded when a player next opens a game.' end);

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

