-- Vaultrush 0028: admin step F, part 3: risk signals and analytics. Run after 0027. Running it again changes nothing.
--
--   * Fingerprints (the Privacy and Cookie pages say exactly this): once per visit, a signed-in player's browser sends a random device marker
--     it keeps in local storage. The database stores a one-way, salted hash (HMAC-SHA256 with a secret that never leaves the database) of that
--     marker and of the connection's IP address (an IPv6 address is cut to its /64 network first). The IP address and the marker themselves are
--     never stored. Each hash keeps only when it was first and last seen and how often. Rows are deleted 90 days after they were last seen, and
--     at once when the player deletes their account. Their only use: seeing that two accounts share a device or a connection (multiple accounts,
--     reward farming). Only staff with risk.manage can see which accounts share one, and each look is written to the audit log.
--   * Risk signals (risk.view): reward farming (free coins against coins staked), coinflip pairs that meet again and again, unusual returns
--     (with the sample size), names that imitate staff, and how many shared fingerprints exist (not who).
--   * Analytics (analytics.view; the CSV export needs analytics.export): daily active players, sign-ups, first bets, retention on days 1, 7 and 30,
--     first-bet conversion, games by distinct players, battle and coinflip fill. Built only from what the server already records (bets and
--     the coin ledger); there is no page-view tracking.

-- ============================ fingerprints ========================================================================================
create table if not exists public.risk_salt (
  id   integer primary key default 1 check (id = 1),
  salt text not null
);
alter table public.risk_salt enable row level security;
revoke all on public.risk_salt from anon, authenticated;
insert into public.risk_salt (id, salt) values (1, encode(extensions.gen_random_bytes(32), 'hex')) on conflict (id) do nothing;

create table if not exists public.risk_seen (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('ip', 'device')),
  hash       text not null check (hash ~ '^[0-9a-f]{64}$'),
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  visits     integer not null default 1,
  primary key (user_id, kind, hash)
);
create index if not exists risk_seen_hash on public.risk_seen (kind, hash);
create index if not exists risk_seen_last on public.risk_seen (last_seen);
alter table public.risk_seen enable row level security;
revoke all on public.risk_seen from anon, authenticated;

-- The connection's address from the request headers (Cloudflare's, else the first X-Forwarded-For, else X-Real-IP), or null. IPv6 is cut to /64.
create or replace function public.request_ip() returns text language plpgsql stable as $$
declare h json; v text; a inet;
begin
  begin h := nullif(current_setting('request.headers', true), '')::json; exception when others then h := null; end;
  if h is null then return null; end if;
  v := coalesce(nullif(trim(h ->> 'cf-connecting-ip'), ''), nullif(trim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''), nullif(trim(h ->> 'x-real-ip'), ''));
  if v is null then return null; end if;
  begin a := v::inet; exception when others then return null; end;
  if family(a) = 6 then return host(network(set_masklen(a, 64))) || '/64'; end if;
  return host(a);
end $$;

create or replace function public.risk_hash(p_kind text, p_value text) returns text language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select encode(hmac(p_kind || ':' || p_value, (select salt from public.risk_salt where id = 1), 'sha256'), 'hex')
$$;

create or replace function public.risk_note(p_uid uuid, p_kind text, p_hash text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.risk_seen as r (user_id, kind, hash) values (p_uid, p_kind, p_hash)
  on conflict (user_id, kind, hash) do update set last_seen = now(), visits = r.visits + 1 where r.last_seen < now() - interval '10 minutes';
  -- keep at most the 20 most recent per kind and player
  delete from public.risk_seen where user_id = p_uid and kind = p_kind
    and hash not in (select hash from public.risk_seen where user_id = p_uid and kind = p_kind order by last_seen desc limit 20);
end $$;

-- Called by the game site once per visit after sign-in. Never fails the page: a bad marker is ignored, a missing address is skipped.
create or replace function public.track_visit(p_device text default null) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); ip text; dev text := lower(trim(coalesce(p_device, '')));
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.risk_seen where last_seen < now() - interval '90 days';
  if not exists (select 1 from public.profiles where id = uid and deleted_at is null) then return jsonb_build_object('ok', false); end if;
  ip := public.request_ip();
  if ip is not null then perform public.risk_note(uid, 'ip', public.risk_hash('ip', ip)); end if;
  if dev ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then perform public.risk_note(uid, 'device', public.risk_hash('device', dev)); end if;
  return jsonb_build_object('ok', true);
end $$;

-- Deleting an account removes its fingerprints at once.
create or replace function public.risk_forget() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.risk_seen where user_id = new.id;
  return new;
end $$;
drop trigger if exists risk_forget on public.profiles;
create trigger risk_forget after update of deleted_at on public.profiles for each row when (new.deleted_at is not null) execute function public.risk_forget();

-- The player's own data download now includes their fingerprints (hashes only).
create or replace function public.export_my_data() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile',  (select to_jsonb(p) from public.profiles p where p.id = uid),
    'wallet',   (select to_jsonb(w) from public.wallets w where w.user_id = uid),
    'controls', (select to_jsonb(c) from public.account_controls c where c.user_id = uid),
    'bets',     (select coalesce(jsonb_agg(to_jsonb(b) order by b.id), '[]'::jsonb) from (select * from public.bets where user_id = uid order by id desc limit 5000) b),
    'ledger',   (select coalesce(jsonb_agg(to_jsonb(l) order by l.id), '[]'::jsonb) from (select * from public.ledger where user_id = uid order by id desc limit 5000) l),
    'seeds',    (select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb) from public.my_seeds m),
    'chat',     (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb) from public.chat_messages c where c.user_id = uid),
    'fingerprints', (select coalesce(jsonb_agg(jsonb_build_object('kind', r.kind, 'hash', r.hash, 'first_seen', r.first_seen, 'last_seen', r.last_seen, 'visits', r.visits)
                       order by r.kind, r.last_seen desc), '[]'::jsonb) from public.risk_seen r where r.user_id = uid));
end $$;

-- ============================ risk signals ========================================================================================
-- A name folded for comparison: lower case, look-alike digits turned into letters, everything but letters dropped.
create or replace function public.risk_fold(p_name text) returns text language sql immutable as $$
  select regexp_replace(translate(lower(coalesce(p_name, '')), '0134578@$!|', 'oieastbasil'), '[^a-z]', '', 'g')
$$;

create or replace function public.admin_risk_overview(p_days integer default 7) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('risk.view'); d integer := least(greatest(coalesce(p_days, 7), 1), 90); since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
begin
  return jsonb_build_object(
    'days', d,
    'rules', jsonb_build_object('free_min', 5, 'pair_min', 5, 'returns_min_bets', 30, 'returns_min_staked', 100, 'returns_min', 1.5),
    -- free coins (faucet, rewards, events, codes, crates; not the welcome bonus) against coins staked
    'farming', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'free', f.free, 'claims', f.claims, 'staked', coalesce(s.staked, 0),
                           'ratio', round(coalesce(s.staked, 0) / f.free, 2)) order by f.free desc)
                         from (select user_id, sum(amount) as free, count(*) as claims from public.ledger
                               where created_at >= since and kind in ('faucet', 'rakeback', 'calendar', 'promo', 'race', 'rain', 'giveaway', 'crate') group by user_id) f
                         join public.profiles p on p.id = f.user_id
                         left join (select user_id, sum(amount) as staked from public.bets where created_at >= since group by user_id) s on s.user_id = f.user_id
                         where p.deleted_at is null and f.free >= 5 and coalesce(s.staked, 0) < f.free
                         limit 25), '[]'::jsonb),
    -- two real players who keep meeting in coinflips; net = coins that went from b to a
    'pairs', coalesce((select jsonb_agg(jsonb_build_object('a', x.a, 'a_name', pa.display_name, 'b', x.b, 'b_name', pb.display_name, 'games', x.games, 'staked', x.staked, 'net_to_a', x.net) order by x.games desc)
                       from (select least(creator, joiner) as a, greatest(creator, joiner) as b, count(*) as games, sum(amount) as staked,
                                    sum(case when winner = least(creator, joiner) then amount else -amount end) as net
                             from public.live_coinflips where status = 'done' and joiner is not null and finished_at >= since
                             group by 1, 2 having count(*) >= 5) x
                       join public.profiles pa on pa.id = x.a join public.profiles pb on pb.id = x.b
                       limit 25), '[]'::jsonb),
    -- players far ahead of the games' maths, only with enough bets to mean something
    'returns', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'bets', r.n, 'staked', r.staked, 'paid', r.paid, 'return', round(r.paid / r.staked, 4),
                           'games', r.games) order by r.paid - r.staked desc)
                         from (select user_id, count(*) as n, sum(amount) as staked, sum(payout) as paid, array_agg(distinct game) as games
                               from public.bets where created_at >= since group by user_id) r
                         join public.profiles p on p.id = r.user_id
                         where p.deleted_at is null and r.n >= 30 and r.staked >= 100 and r.paid >= r.staked * 1.5
                         limit 25), '[]'::jsonb),
    -- names that look like staff or the site: a reserved word, or the same as a staff member's name once folded
    'names', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'like', m.what, 'joined', p.created_at) order by p.created_at desc)
                       from public.profiles p
                       cross join lateral (select coalesce(
                         (select sp.display_name from public.admin_roles ar join public.profiles sp on sp.id = ar.user_id
                           where ar.user_id <> p.id and length(public.risk_fold(sp.display_name)) >= 3 and public.risk_fold(sp.display_name) = public.risk_fold(p.display_name) limit 1),
                         (select w from unnest(array['admin', 'staff', 'moderator', 'support', 'official', 'vaultrush', 'owner', 'helpdesk', 'system']) w
                           where position(w in public.risk_fold(p.display_name)) > 0 limit 1)) as what) m
                       where p.deleted_at is null and m.what is not null and not exists (select 1 from public.admin_roles ar where ar.user_id = p.id)
                       limit 50), '[]'::jsonb),
    -- how many devices and connections are shared by two or more accounts (who: Risk > Shared, risk.manage)
    'shared', jsonb_build_object(
      'device', (select count(*) from (select 1 from public.risk_seen r join public.profiles p on p.id = r.user_id
                  where r.kind = 'device' and p.deleted_at is null and r.last_seen >= now() - interval '90 days' group by r.hash having count(distinct r.user_id) >= 2) g),
      'ip', (select count(*) from (select 1 from public.risk_seen r join public.profiles p on p.id = r.user_id
              where r.kind = 'ip' and p.deleted_at is null and r.last_seen >= now() - interval '90 days' group by r.hash having count(distinct r.user_id) >= 2) g)),
    'can_see_shared', public.admin_has_perm(public.admin_role_of(uid), 'risk.manage'));
end $$;

-- Which accounts share a device or a connection (risk.manage). Optional: only the groups one player is in. Every look is audited.
create or replace function public.admin_risk_shared(p_user uuid default null) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('risk.manage'); res jsonb;
begin
  delete from public.risk_seen where last_seen < now() - interval '90 days';
  select coalesce(jsonb_agg(jsonb_build_object('kind', g.kind, 'label', substr(g.hash, 1, 8), 'accounts', g.n, 'last_seen', g.last_seen,
           'players', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'joined', p.created_at, 'first_seen', r.first_seen, 'last_seen', r.last_seen,
                         'visits', r.visits, 'staff', exists (select 1 from public.admin_roles ar where ar.user_id = p.id)) order by r.first_seen)
                       from public.risk_seen r join public.profiles p on p.id = r.user_id where r.kind = g.kind and r.hash = g.hash and p.deleted_at is null))
           order by g.n desc, g.last_seen desc), '[]'::jsonb)
    into res
    from (select r.kind, r.hash, count(distinct r.user_id) as n, max(r.last_seen) as last_seen
            from public.risk_seen r join public.profiles p on p.id = r.user_id where p.deleted_at is null
           group by r.kind, r.hash having count(distinct r.user_id) >= 2
           order by count(distinct r.user_id) desc, max(r.last_seen) desc limit 100) g
   where p_user is null or exists (select 1 from public.risk_seen x where x.user_id = p_user and x.kind = g.kind and x.hash = g.hash);
  perform public.admin_log('risk.view_shared', case when p_user is null then null else 'player' end, p_user::text, null, null, null,
                           jsonb_build_object('groups', jsonb_array_length(res)));
  return res;
end $$;

-- ============================ analytics ===========================================================================================
-- Ledger kinds that do not mean the player was there (paid out or put back automatically).
create or replace function public.analytics_passive(p_kind text) returns boolean language sql immutable as $$
  select p_kind in ('race', 'giveaway', 'adjustment', 'refund')
$$;

create or replace function public.analytics_report(p_days integer) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d integer := least(greatest(coalesce(p_days, 30), 1), 90); today date := (now() at time zone 'utc')::date; since timestamptz;
begin
  since := public.rg_day_start(d - 1);
  return jsonb_build_object(
    'days', d,
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', x.day, 'active', coalesce(a.n, 0), 'signups', coalesce(s.n, 0), 'first_bets', coalesce(f.n, 0),
                         'bets', coalesce(b.n, 0), 'staked', coalesce(b.s, 0)) order by x.day)
                       from (select generate_series(today - (d - 1), today, interval '1 day')::date as day) x
                       left join (select (created_at at time zone 'utc')::date as day, count(distinct user_id) as n from public.ledger
                                   where created_at >= since and not public.analytics_passive(kind) group by 1) a on a.day = x.day
                       left join (select (created_at at time zone 'utc')::date as day, count(*) as n from public.profiles where created_at >= since group by 1) s on s.day = x.day
                       left join (select (m at time zone 'utc')::date as day, count(*) as n from (select min(created_at) as m from public.bets group by user_id) q
                                   where m >= since group by 1) f on f.day = x.day
                       left join (select (created_at at time zone 'utc')::date as day, count(*) as n, sum(amount) as s from public.bets where created_at >= since group by 1) b on b.day = x.day),
                      '[]'::jsonb),
    'totals', jsonb_build_object(
      'active', (select count(distinct user_id) from public.ledger where created_at >= since and not public.analytics_passive(kind)),
      'signups', (select count(*) from public.profiles where created_at >= since),
      'converted', (select count(*) from public.profiles p where p.created_at >= since and exists (select 1 from public.bets b where b.user_id = p.id)),
      'players', (select count(*) from public.profiles where deleted_at is null)),
    -- of everyone who signed up in the last 90 days and did so at least N days ago: the share active again N or more days after signing up
    'retention', (select jsonb_agg(jsonb_build_object('day', n.d, 'eligible', r.eligible, 'returned', r.returned,
                    'share', case when r.eligible > 0 then round(r.returned::numeric / r.eligible, 4) end) order by n.d)
                  from (values (1), (7), (30)) n(d)
                  cross join lateral (select count(*) as eligible,
                                             count(*) filter (where exists (select 1 from public.ledger l where l.user_id = p.id and not public.analytics_passive(l.kind)
                                                                              and l.created_at >= p.created_at + make_interval(days => n.d))) as returned
                                        from public.profiles p where p.created_at >= now() - interval '90 days' and p.created_at <= now() - make_interval(days => n.d)) r),
    'games', coalesce((select jsonb_agg(jsonb_build_object('game', game, 'players', players, 'bets', n, 'staked', staked) order by players desc, n desc)
                       from (select game, count(distinct user_id) as players, count(*) as n, sum(amount) as staked from public.bets where created_at >= since group by game) g), '[]'::jsonb),
    'battles', (select jsonb_build_object('created', count(*), 'started', count(*) filter (where status = 'running'), 'cancelled', count(*) filter (where status = 'cancelled'),
                  'waiting', count(*) filter (where status = 'waiting'),
                  'seats', coalesce(sum(jsonb_array_length(seats)) filter (where status = 'running'), 0),
                  'bot_seats', coalesce(sum((select count(*) from jsonb_array_elements(seats) e where jsonb_typeof(e) = 'object' and coalesce((e ->> 'bot')::boolean, false))) filter (where status = 'running'), 0))
                from public.live_battles where created_at >= since),
    'coinflips', (select jsonb_build_object('created', count(*), 'vs_player', count(*) filter (where status = 'done' and joiner is not null),
                    'vs_bot', count(*) filter (where status = 'done' and joiner is null), 'cancelled', count(*) filter (where status = 'cancelled'),
                    'waiting', count(*) filter (where status = 'waiting'))
                  from public.live_coinflips where created_at >= since));
end $$;

create or replace function public.admin_analytics(p_days integer default 30) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('analytics.view');
begin
  return public.analytics_report(p_days) || jsonb_build_object('can_export', public.admin_has_perm(public.admin_role_of(uid), 'analytics.export'));
end $$;

-- The same figures for a CSV download; needs analytics.export and is audited.
create or replace function public.admin_analytics_export(p_days integer default 30) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('analytics.export'); res jsonb := public.analytics_report(p_days);
begin
  perform public.admin_log('analytics.export', null, null, null, null, null, jsonb_build_object('days', res -> 'days'));
  return res;
end $$;

-- ============================ privileges ==========================================================================================
revoke execute on function public.request_ip(), public.risk_hash(text, text), public.risk_note(uuid, text, text), public.risk_forget(), public.risk_fold(text),
  public.analytics_passive(text), public.analytics_report(integer) from public, anon, authenticated;
revoke execute on function public.track_visit(text), public.export_my_data(), public.admin_risk_overview(integer), public.admin_risk_shared(uuid),
  public.admin_analytics(integer), public.admin_analytics_export(integer) from public, anon;
grant execute on function public.track_visit(text), public.export_my_data(), public.admin_risk_overview(integer), public.admin_risk_shared(uuid),
  public.admin_analytics(integer), public.admin_analytics_export(integer) to authenticated;
