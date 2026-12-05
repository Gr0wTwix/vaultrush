-- Vaultrush 0036: a live battle's speed (Normal, Fast or Turbo) belongs to the battle. Run after 0035. Running it again changes nothing.
--
-- The creator picks the speed before anyone joins; it cannot change afterwards, so every player and every viewer sees the battle at the same
-- pace from the first case to the last. Before this file each browser used its own speed setting and could change it during the battle.
-- The page sets the speed right after creating the battle (set_battle_speed); a database without this file keeps every battle at Normal.

insert into public.system_migration_probes (n, name, kind, target) values (40, '0036_battle_speed', 'fn', 'set_battle_speed')
on conflict (name) do nothing;

alter table public.live_battles add column if not exists speed text not null default 'normal';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'live_battles_speed_check') then
    alter table public.live_battles add constraint live_battles_speed_check check (speed in ('normal', 'fast', 'turbo'));
  end if;
end $$;

-- Only the creator, only while the battle is waiting and nobody else has joined: after that the pace is fixed for everyone.
create or replace function public.set_battle_speed(p_id uuid, p_speed text) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare b public.live_battles;
begin
  if auth.uid() is null then raise exception 'no_account'; end if;
  if p_speed is null or p_speed not in ('normal', 'fast', 'turbo') then raise exception 'invalid_speed'; end if;
  select * into b from public.live_battles where id = p_id for update;
  if not found then raise exception 'battle_not_found'; end if;
  if b.creator <> auth.uid() then raise exception 'not_your_battle'; end if;
  if b.status <> 'waiting' or cardinality(b.player_ids) > 1 then raise exception 'battle_not_open'; end if;
  update public.live_battles set speed = p_speed where id = p_id;
  return p_speed;
end $$;
revoke all on function public.set_battle_speed(uuid, text) from public, anon;
grant execute on function public.set_battle_speed(uuid, text) to authenticated;

-- A battle as a visitor sees it (0033), now with its speed.
create or replace function public.public_battle_json(b public.live_battles) returns jsonb language sql stable as $$
  select jsonb_build_object('id', b.id, 'creator', null, 'case_ids', to_jsonb(b.case_ids), 'format', b.format, 'mode', b.mode,
    'seats', (select coalesce(jsonb_agg(case when s is null or jsonb_typeof(s) = 'null' then null
                else jsonb_build_object('uid', null, 'name', s ->> 'name', 'bot', coalesce((s ->> 'bot')::boolean, false)) end order by i), '[]'::jsonb)
              from jsonb_array_elements(b.seats) with ordinality x(s, i)),
    'player_ids', '[]'::jsonb, 'status', b.status, 'server_hash', b.server_hash, 'client_seed', b.client_seed, 'created_at', b.created_at,
    'started_at', b.started_at, 'outcome', b.outcome, 'speed', b.speed)
$$;
revoke all on function public.public_battle_json(public.live_battles) from public, anon, authenticated;
