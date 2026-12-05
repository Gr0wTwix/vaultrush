-- Vaultrush 0035: player cards, rare drops in the chat, and battles shared to the chat. Run after 0034. Running it again changes nothing.
--
-- 1. Player cards. A signed-in player who clicks a name sees that player's card: level (from the total wagered), the month they joined, their
--    favourite game (most bets) and their biggest case drop. player_card() is for signed-in players only. A player can hide their card
--    (Account > Options); a hidden card shows the name only. Bots and unknown names have no card.
-- 2. Privacy settings on the server: card_hidden and anonymous (the existing "Anonymous mode" of the page). Readable only by the player.
-- 3. Rare drops. When a case gives an item with a chance of 1% or less that is worth more than 75 coins, the database adds a card to the chat:
--    item, chance, case, the player's name (or "Anonymous") and level. It is written in the same transaction as the case opening, so it cannot
--    be faked, and it skips the chat's limits (rate limit, lock, slow mode) so it can never make a case opening fail.
-- 4. Battles shared to the chat: share_battle() posts a battle card (the battle's id only; the page shows mode, cost and seats). It is the
--    player's own chat message, so mute, lock, slow mode and the rate limit apply as to any message.
-- Deleting an account deletes its chat messages (already so), which includes its drops and shared battles.

insert into public.system_migration_probes (n, name, kind, target) values (39, '0035_social', 'fn', 'player_card')
on conflict (name) do nothing;

-- ============================ privacy settings ==========================================================================
alter table public.profiles add column if not exists card_hidden boolean not null default false;
alter table public.profiles add column if not exists anonymous boolean not null default false;

create or replace function public.my_privacy() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('card_hidden', p.card_hidden, 'anonymous', p.anonymous) from public.profiles p where p.id = auth.uid();
$$;
create or replace function public.set_privacy(p_card_hidden boolean default null, p_anonymous boolean default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'no_account'; end if;
  update public.profiles set card_hidden = coalesce(p_card_hidden, card_hidden), anonymous = coalesce(p_anonymous, anonymous)
   where id = auth.uid() and deleted_at is null;
  return public.my_privacy();
end $$;
revoke all on function public.my_privacy(), public.set_privacy(boolean, boolean) from public, anon;
grant execute on function public.my_privacy(), public.set_privacy(boolean, boolean) to authenticated;

-- ============================ 1. player cards ===========================================================================
create or replace function public.player_card(p_name text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p public.profiles; xp numeric; fav text; big jsonb;
begin
  if auth.uid() is null then raise exception 'no_account'; end if;
  select * into p from public.profiles where lower(display_name) = lower(btrim(coalesce(p_name, ''))) and deleted_at is null;
  if not found then return null; end if;
  if p.card_hidden then return jsonb_build_object('name', p.display_name, 'hidden', true); end if;
  select coalesce(w.wagered, 0) * 10 into xp from public.wallets w where w.user_id = p.id;
  select b.game into fav from public.bets b where b.user_id = p.id group by b.game order by count(*) desc, max(b.created_at) desc limit 1;
  select jsonb_build_object('item', b.result ->> 'item', 'value', (b.result ->> 'value')::numeric, 'case', b.params ->> 'case') into big
    from public.bets b where b.user_id = p.id and b.game = 'cases' and b.result ? 'value'
   order by (b.result ->> 'value')::numeric desc, b.id limit 1;
  return jsonb_build_object('name', p.display_name, 'hidden', false, 'xp', round(coalesce(xp, 0)), 'joined', to_char(p.created_at, 'YYYY-MM'),
    'favourite', fav, 'biggest', big);
end $$;
revoke all on function public.player_card(text) from public, anon;
grant execute on function public.player_card(text) to authenticated;

-- ============================ chat: kinds of entries ====================================================================
alter table public.chat_messages add column if not exists kind text not null default 'msg';
alter table public.chat_messages add column if not exists meta jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chat_messages_kind_check') then
    alter table public.chat_messages add constraint chat_messages_kind_check check (kind in ('msg', 'drop', 'battle'));
  end if;
end $$;
-- Players still insert only the body (0001), so only the database can write a drop or a battle entry.

-- The name: a rare drop of a player in anonymous mode says "Anonymous". (0001's chat_fill_name, plus that one rule.)
create or replace function public.chat_fill_name() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.user_id := auth.uid();
  select display_name into new.display_name from public.profiles where id = new.user_id;
  if new.display_name is null then raise exception 'no_account'; end if;
  if new.kind = 'drop' and exists (select 1 from public.profiles where id = new.user_id and anonymous) then new.display_name := 'Anonymous'; end if;
  return new;
end $$;

-- A rare drop is not a message the player typed: the chat's limits do not apply to it (otherwise a locked chat could stop a case opening).
-- Both functions are 0020's and 0021's, with that one line first.
create or replace function public.chat_rate_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.kind = 'drop' then return new; end if;
  if exists (select 1 from public.chat_messages where user_id = new.user_id and kind <> 'drop' and created_at > now() - interval '2 seconds') then raise exception 'chat_too_fast'; end if;
  if (select count(*) from public.chat_messages where user_id = new.user_id and kind <> 'drop' and created_at > now() - interval '1 minute') >= 10 then raise exception 'chat_too_fast'; end if;
  return new;
end $$;
create or replace function public.chat_moderate() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.chat_settings; w text; low text := lower(new.body);
begin
  if new.kind = 'drop' then new.is_staff := false; new.removed_at := null; new.removed_by := null; return new; end if;
  if public.admin_role_of(new.user_id) is not null then return new; end if;                  -- staff are not limited
  if public.flag_active(new.user_id, 'mute') or public.flag_active(new.user_id, 'site_ban') then raise exception 'chat_muted'; end if;
  select * into s from public.chat_settings where id = 1;
  if s.locked then raise exception 'chat_locked'; end if;
  if s.slow_seconds > 0 and exists (select 1 from public.chat_messages where user_id = new.user_id and kind <> 'drop' and created_at > now() - make_interval(secs => s.slow_seconds)) then raise exception 'chat_slow'; end if;
  if not s.links_allowed and low ~ '(https?://|www\.|[a-z0-9-]+\.(com|net|org|gg|io|ru|xyz|me|co|link|ly|tk)\b)' then raise exception 'chat_no_links'; end if;
  foreach w in array s.blocked_words loop
    if w <> '' and position(lower(w) in low) > 0 then raise exception 'chat_blocked_word'; end if;
  end loop;
  new.is_staff := false; new.removed_at := null; new.removed_by := null;
  return new;
end $$;
revoke execute on function public.chat_fill_name(), public.chat_rate_limit(), public.chat_moderate() from public, anon, authenticated;

-- ============================ 3. rare drops ===============================================================================
-- After each case bet: a chance of 1% or less (the item's ticket range out of 100,000) and a value over 75 coins makes a chat card.
create or replace function public.rare_drop_announce() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare chance numeric; v numeric := (new.result ->> 'value')::numeric; it public.catalog_items; hidden boolean; xp numeric;
begin
  if new.game <> 'cases' or v is null or v <= 75 then return null; end if;
  select (e.ticket_to - e.ticket_from + 1) / 100000.0 into chance from public.catalog_case_entries e
   where e.case_id = new.params ->> 'case' and (new.result ->> 'ticket')::integer between e.ticket_from and e.ticket_to;
  if chance is null or chance > 0.01 then return null; end if;
  select * into it from public.catalog_items where id = new.result ->> 'item';
  select p.card_hidden, coalesce(w.wagered, 0) * 10 into hidden, xp from public.profiles p left join public.wallets w on w.user_id = p.id where p.id = new.user_id;
  begin
    insert into public.chat_messages (body, kind, meta) values (
      left('Rare drop: ' || coalesce(it.weapon || ' | ' || it.skin, new.result ->> 'item') || ' (' || round(chance * 100, 3) || '%)', 140), 'drop',
      jsonb_build_object('item', new.result ->> 'item', 'value', v, 'chance', chance, 'case', new.params ->> 'case', 'xp', case when hidden then null else round(xp) end));
  exception when others then null;                                     -- an announcement must never undo the case opening
  end;
  return null;
end $$;
revoke all on function public.rare_drop_announce() from public, anon, authenticated;
drop trigger if exists bets_rare_drop on public.bets;
create trigger bets_rare_drop after insert on public.bets for each row execute function public.rare_drop_announce();

-- ============================ 4. battles shared to the chat ================================================================
create or replace function public.share_battle(p_battle uuid) returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare id bigint;
begin
  if auth.uid() is null then raise exception 'no_account'; end if;
  if not exists (select 1 from public.live_battles where live_battles.id = p_battle and status <> 'cancelled') then raise exception 'battle_not_found'; end if;
  insert into public.chat_messages (body, kind, meta) values ('Shared a battle', 'battle', jsonb_build_object('battle', p_battle)) returning chat_messages.id into id;
  return id;
end $$;
revoke all on function public.share_battle(uuid) from public, anon;
grant execute on function public.share_battle(uuid) to authenticated;

-- ============================ the chat as visitors read it (0033), with the new kinds ======================================
create or replace function public.public_chat(p_limit integer default 30) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'display_name', m.display_name, 'body', case when m.removed_at is null then m.body else '' end,
    'created_at', m.created_at, 'is_staff', m.is_staff, 'removed_at', m.removed_at, 'kind', m.kind,
    'meta', case when m.removed_at is null then m.meta end) order by m.id), '[]'::jsonb)
  from (select * from public.chat_messages order by id desc limit least(greatest(coalesce(p_limit, 30), 1), 50)) m
$$;
