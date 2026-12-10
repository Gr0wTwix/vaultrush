-- Vaultrush 0040: the weekly race board. Run after 0035 (it reads the Anonymous setting); 0038 and 0039 are not needed for it.
-- Running it again changes nothing. No table, no column and no data change: three functions.
--
-- The race page gets a second board next to the daily one.
--   * The week runs from Monday 00:00 UTC to the next Monday 00:00 UTC. The daily race uses the UTC day the same way.
--   * What counts is what counts in the daily race: the stake of every finished game (the rows of `bets` with an amount), all games together.
--     A stake that is taken back (a cancelled coinflip or battle seat, a Mines game cancelled before the first tile, a Crash bet withdrawn
--     before the round) never becomes a row in `bets`, so staking and cancelling cannot climb the board. tests/weekly-race-db.test.ts tries it.
--   * Order: the higher total first; equal totals in a fixed order, the same rule as the daily prize (0012) and the staff races (0024).
--   * Who is shown: the public name, or "Anonymous" for a player in Anonymous mode (0035). No account id leaves the database: the one function
--     that works with ids (weekly_race_board) cannot be called by players or visitors. The caller's own row is marked, and their place is
--     given even when it is below the 50 rows that are listed. Visitors may read the board, like the rounds and the chat (0033).
--   * Prizes: none yet. The answer carries an empty prize list; the amounts, and whether the week pays at all, are the owner's decision.
--     Nothing here pays coins.
--   * Speed: the board reads `bets` by time, which the index bets_day (created_at) from 0001 already serves.

insert into public.system_migration_probes (n, name, kind, target) values (44, '0040_weekly_race', 'fn', 'weekly_race')
on conflict (name) do nothing;

-- Monday 00:00 UTC of the week that holds the given moment.
create or replace function public.week_start(p_at timestamptz default now()) returns timestamptz language sql stable set search_path = '' as $$
  select date_trunc('week', p_at at time zone 'utc') at time zone 'utc'
$$;

-- The standings of the week that starts at p_start, with account ids: for use inside the database only.
create or replace function public.weekly_race_board(p_start timestamptz, p_limit integer default 50)
returns table (user_id uuid, wagered numeric, rank integer) language sql stable security definer set search_path = '' as $$
  select b.user_id, sum(b.amount)::numeric(16, 2), (row_number() over (order by sum(b.amount) desc, b.user_id))::integer
    from public.bets b
   where b.amount > 0 and b.created_at >= p_start and b.created_at < p_start + interval '7 days'
   group by b.user_id
   order by sum(b.amount) desc, b.user_id
   limit greatest(coalesce(p_limit, 50), 1)
$$;

-- What the race page shows: this week's dates, the top 50, how many players are on the board, the caller's own place, and last week's top 3.
create or replace function public.weekly_race() returns jsonb language sql stable security definer set search_path = '' as $$
  with w as (select public.week_start() as s), me as (select (select auth.uid()) as id)
  select jsonb_build_object(
    'starts_at', w.s, 'ends_at', w.s + interval '7 days', 'now', now(), 'prizes', '[]'::jsonb,
    'top', coalesce((select jsonb_agg(jsonb_build_object('rank', b.rank, 'name', case when p.anonymous then 'Anonymous' else p.display_name end,
                                                         'wagered', b.wagered, 'me', coalesce(b.user_id = me.id, false)) order by b.rank)
                       from public.weekly_race_board(w.s, 50) b join public.profiles p on p.id = b.user_id), '[]'::jsonb),
    'players', (select count(distinct b.user_id) from public.bets b where b.amount > 0 and b.created_at >= w.s and b.created_at < w.s + interval '7 days'),
    'me', case when me.id is null then null
               else (select jsonb_build_object('rank', b.rank, 'wagered', b.wagered) from public.weekly_race_board(w.s, 1000000) b where b.user_id = me.id) end,
    'last', coalesce((select jsonb_agg(jsonb_build_object('rank', b.rank, 'name', case when p.anonymous then 'Anonymous' else p.display_name end, 'wagered', b.wagered) order by b.rank)
                        from public.weekly_race_board(w.s - interval '7 days', 3) b join public.profiles p on p.id = b.user_id), '[]'::jsonb))
    from w, me
$$;

revoke execute on function public.week_start(timestamptz), public.weekly_race_board(timestamptz, integer), public.weekly_race() from public, anon, authenticated;
grant execute on function public.weekly_race() to anon, authenticated;
