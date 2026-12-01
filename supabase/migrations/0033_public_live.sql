-- Vaultrush 0033: visitors who are not signed in watch the real site. Run after 0032. Running it again changes nothing.
--
-- Until now the shared rounds, chat, lobbies and online count were only for signed-in players, and signed-out visitors saw a simulated room. With this
-- file a visitor reads the same live data, read-only, without anything that identifies an account:
--   * Crash and Double rounds: the round table (no personal data) and the revealed seeds, plus watch_round(), which moves a round along like
--     advance_round() does for players (rounds only move while someone has the game open).
--   * Bets in those rounds, chat messages, battle and coinflip lobbies: only through the public_* functions below, which leave out every account id
--     (seats, creators, joiners, winners and bets carry names only) and hide the text of removed chat messages. Visitors get no table access to them.
--   * chat_status() (slow mode, pinned message) and rain_now() (an open coin rain; joining still needs an account).
-- Acting (betting, chatting, joining, claiming) still needs a signed-in account: nothing here lets a visitor change anything except moving a round on.

insert into public.system_migration_probes (n, name, kind, target) values (37, '0033_public_live', 'fn', 'public_lobbies')
on conflict (name) do nothing;

-- ============================ rounds ====================================================================================
drop policy if exists game_rounds_read_visitors on public.game_rounds;
create policy game_rounds_read_visitors on public.game_rounds for select to anon using (true);
grant select on public.game_rounds, public.game_round_seeds to anon;

-- The visitor's advance_round(): the same clock, without the player checks (a visitor has no account to check). Maintenance still stops it.
create or replace function public.watch_round(p_game text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.game_rounds;
begin
  if p_game is null or p_game not in ('crash', 'double') then raise exception 'invalid_game'; end if;
  perform public.site_guard(null);
  r := public.advance_round_internal(p_game);
  return jsonb_build_object('round', to_jsonb(r), 'now', now());
end $$;

-- A bet as a visitor sees it: no account id and no automatic cash-out target.
create or replace function public.public_bet_json(b public.round_bets) returns jsonb language sql stable as $$
  select jsonb_build_object('id', b.id, 'round_id', b.round_id, 'user_id', null, 'display_name', b.display_name, 'lane', b.lane, 'amount', b.amount,
    'auto_cashout', null, 'riding', b.riding, 'locked', b.locked, 'cashouts', b.cashouts, 'done', b.done)
$$;

create or replace function public.public_round_bets(p_round bigint) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(public.public_bet_json(b) order by b.id), '[]'::jsonb) from public.round_bets b where b.round_id = p_round
$$;

-- The bets of each game's latest round, and which rounds those are (a visitor's page asks every second or two instead of a realtime feed).
create or replace function public.public_current_bets() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with cur as (select max(id) as id from public.game_rounds group by game)
  select jsonb_build_object(
    'rounds', (select coalesce(jsonb_agg(id order by id), '[]'::jsonb) from cur),
    'bets', (select coalesce(jsonb_agg(public.public_bet_json(b) order by b.id), '[]'::jsonb) from public.round_bets b where b.round_id in (select id from cur)))
$$;

-- ============================ chat ======================================================================================
-- The latest messages, oldest first. A removed message keeps its place but not its text.
create or replace function public.public_chat(p_limit integer default 30) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'display_name', m.display_name, 'body', case when m.removed_at is null then m.body else '' end,
    'created_at', m.created_at, 'is_staff', m.is_staff, 'removed_at', m.removed_at) order by m.id), '[]'::jsonb)
  from (select * from public.chat_messages order by id desc limit least(greatest(coalesce(p_limit, 30), 1), 50)) m
$$;

-- ============================ lobbies ===================================================================================
-- A battle as a visitor sees it: seats keep the name and whether it is a bot, never the account; no creator and no player list.
create or replace function public.public_battle_json(b public.live_battles) returns jsonb language sql stable as $$
  select jsonb_build_object('id', b.id, 'creator', null, 'case_ids', to_jsonb(b.case_ids), 'format', b.format, 'mode', b.mode,
    'seats', (select coalesce(jsonb_agg(case when s is null or jsonb_typeof(s) = 'null' then null
                else jsonb_build_object('uid', null, 'name', s ->> 'name', 'bot', coalesce((s ->> 'bot')::boolean, false)) end order by i), '[]'::jsonb)
              from jsonb_array_elements(b.seats) with ordinality x(s, i)),
    'player_ids', '[]'::jsonb, 'status', b.status, 'server_hash', b.server_hash, 'client_seed', b.client_seed, 'created_at', b.created_at,
    'started_at', b.started_at, 'outcome', b.outcome)
$$;

-- A coinflip as a visitor sees it: who won is told as 'creator' or 'joiner', never as an account.
create or replace function public.public_flip_json(f public.live_coinflips) returns jsonb language sql stable as $$
  select jsonb_build_object('id', f.id, 'creator', 'creator', 'creator_name', f.creator_name, 'side', f.side, 'amount', f.amount,
    'joiner', case when f.joiner is null then null else 'joiner' end, 'joiner_name', f.joiner_name, 'joiner_bot', f.joiner_bot,
    'status', f.status, 'result', f.result,
    'winner', case when f.winner is null then null when f.winner = f.creator then 'creator' else 'joiner' end,
    'server_hash', f.server_hash, 'created_at', f.created_at, 'finished_at', f.finished_at)
$$;

-- Battles and coinflips of the last 30 minutes, whatever their state (the page keeps the open ones and animates the ones that finish).
create or replace function public.public_lobbies() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'battles', (select coalesce(jsonb_agg(public.public_battle_json(b) order by b.created_at desc), '[]'::jsonb)
                from (select * from public.live_battles where created_at > now() - interval '30 minutes' order by created_at desc limit 60) b),
    'flips', (select coalesce(jsonb_agg(public.public_flip_json(f) order by f.created_at desc), '[]'::jsonb)
              from (select * from public.live_coinflips where created_at > now() - interval '30 minutes' order by created_at desc limit 60) f))
$$;

-- One battle (a shared link), at any age.
create or replace function public.public_live_battle(p_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select public.public_battle_json(b) from public.live_battles b where b.id = p_id
$$;

-- Battle seeds are readable once a battle has run, coinflip seeds once it is done: the same for visitors.
grant select on public.live_battle_seeds, public.live_coinflip_seeds to anon;

-- ============================ privileges ================================================================================
revoke execute on function public.public_bet_json(public.round_bets), public.public_battle_json(public.live_battles), public.public_flip_json(public.live_coinflips)
  from public, anon, authenticated;
revoke execute on function public.watch_round(text), public.public_round_bets(bigint), public.public_current_bets(), public.public_chat(integer),
  public.public_lobbies(), public.public_live_battle(uuid) from public;
grant execute on function public.watch_round(text), public.public_round_bets(bigint), public.public_current_bets(), public.public_chat(integer),
  public.public_lobbies(), public.public_live_battle(uuid) to anon, authenticated;
-- The probes the site uses to decide whether live play is on, the chat's room state and the open coin rain.
grant execute on function public.live_ready(), public.rounds_ready(), public.chat_status(), public.rain_now() to anon;
