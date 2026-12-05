-- Vaultrush 0037: the "VaultRush Spins" option of a live battle. Run after 0036. Running it again changes nothing.
--
-- With VaultRush Spins on, a special drop (an item whose chance in its case is 1% or less) is not shown straight away: that player's reel lands on
-- a VaultRush tile, which bursts open, and a second spin through the case's special items reveals the drop. It is only how the result is shown:
-- the item is drawn from the battle's seed exactly as before, so fairness and payouts do not change.
-- Like the speed (0036), the creator sets it before anyone joins, so every player and viewer sees the same thing. On by default.

insert into public.system_migration_probes (n, name, kind, target) values (41, '0037_vaultrush_spins', 'fn', 'set_battle_spins')
on conflict (name) do nothing;

alter table public.live_battles add column if not exists vr_spins boolean not null default true;

create or replace function public.set_battle_spins(p_id uuid, p_on boolean) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare b public.live_battles;
begin
  if auth.uid() is null then raise exception 'no_account'; end if;
  if p_on is null then raise exception 'invalid_option'; end if;
  select * into b from public.live_battles where id = p_id for update;
  if not found then raise exception 'battle_not_found'; end if;
  if b.creator <> auth.uid() then raise exception 'not_your_battle'; end if;
  if b.status <> 'waiting' or cardinality(b.player_ids) > 1 then raise exception 'battle_not_open'; end if;
  update public.live_battles set vr_spins = p_on where id = p_id;
  return p_on;
end $$;
revoke all on function public.set_battle_spins(uuid, boolean) from public, anon;
grant execute on function public.set_battle_spins(uuid, boolean) to authenticated;

-- A battle as a visitor sees it (0033, 0036), now with the option.
create or replace function public.public_battle_json(b public.live_battles) returns jsonb language sql stable as $$
  select jsonb_build_object('id', b.id, 'creator', null, 'case_ids', to_jsonb(b.case_ids), 'format', b.format, 'mode', b.mode,
    'seats', (select coalesce(jsonb_agg(case when s is null or jsonb_typeof(s) = 'null' then null
                else jsonb_build_object('uid', null, 'name', s ->> 'name', 'bot', coalesce((s ->> 'bot')::boolean, false)) end order by i), '[]'::jsonb)
              from jsonb_array_elements(b.seats) with ordinality x(s, i)),
    'player_ids', '[]'::jsonb, 'status', b.status, 'server_hash', b.server_hash, 'client_seed', b.client_seed, 'created_at', b.created_at,
    'started_at', b.started_at, 'outcome', b.outcome, 'speed', b.speed, 'vr_spins', b.vr_spins)
$$;
revoke all on function public.public_battle_json(public.live_battles) from public, anon, authenticated;
