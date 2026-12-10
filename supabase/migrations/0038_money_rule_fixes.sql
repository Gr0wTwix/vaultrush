-- Vaultrush 0038: five rules of the money functions that could be got around. Run after 0037. Running it again changes nothing.
--
-- No table changes: the file replaces five functions with corrected versions. Each one is written out in full (nothing is patched by text), so it
-- does not matter how the stored copy is formatted. tests/money-rules-db.test.ts tries each of the five against the real migrations.
--
--   1. rotate_seed     showed the secret seed while a Mines game drawn from it was still open: anyone could work out where the mines are.
--                      Now it is refused until that game is over ("game_in_progress"). A game left open for more than a day is settled first.
--   2. crash_cashout   paid a cash-out by hand at the live multiplier even when the bet had an automatic cash-out below it, which made the
--                      automatic one free insurance. Now a bet whose multiplier has reached its automatic cash-out leaves there, in full.
--   3. wallet_credit   A refund (cancelled Mines game, cancelled coinflip, left or cancelled battle, Crash bet taken back, expired lobby, a room
--                      closed by staff) gave the coins back but kept the wagered total (the level comes from it) and the rakeback the stake had
--                      earned, so staking and cancelling in a loop raised both. Now a refund takes those back as well. Rakeback that was
--                      already claimed is owed: the pool goes below zero and later stakes fill it up before anything can be claimed again.
--   4. upgrade_item    only passed the betting gate when coins were part of the stake, so an upgrade paid with items ignored self-exclusion,
--                      breaks, the Terms check and the limits. Now the gate sees every upgrade, with the whole stake (items plus coins).
--   5. place_bet       (the older instant Crash bet) carried its own copy of the gate from before the newer limits existed. Now it calls the
--                      same gate as every other game: daily wager, weekly and monthly loss, play time, Terms and the per-game stake limits.

insert into public.system_migration_probes (n, name, kind, target) values (42, '0038_money_rule_fixes', 'def', 'rotate_seed|game_in_progress')
on conflict (name) do nothing;

-- ============================ 1. the seed stays secret while a game uses it ======================================================
-- Mines is the only game that keeps a draw open between two requests (mines_games.seed_id); every other game draws and settles in one step.
-- The order matters when a rotation and a new game arrive together: the seed row is locked first (a new game needs the same lock to draw its
-- mines, in fair_draw), and only then is the open game looked for. Whichever of the two came first, the seed of an open game is never shown.
create or replace function public.rotate_seed() returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare uid uuid := auth.uid(); s public.seed_pairs;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform public.mines_settle_stale(uid);
  select * into s from public.seed_pairs where user_id = uid and status = 'active' for update;
  if not found then raise exception 'no_account'; end if;
  if exists (select 1 from public.mines_games where user_id = uid and status = 'active') then raise exception 'game_in_progress'; end if;
  update public.seed_pairs set status = 'revealed', revealed_at = now() where id = s.id;
  update public.seed_pairs set status = 'active' where user_id = uid and status = 'next';
  perform public.new_seed_pair(uid, 'next');
  return jsonb_build_object('server_seed', s.server_seed, 'server_hash', s.server_hash, 'client_seed', s.client_seed, 'nonces', s.nonce);
end $$;

-- ============================ 2. Crash: the automatic cash-out binds ===============================================================
-- The round is advanced first, so a bet that reaches this point is in a round that has not crashed yet: if its multiplier has passed the
-- automatic cash-out, that cash-out was really reached. A share cashed out by hand below the automatic multiplier works as before.
create or replace function public.crash_cashout(p_round bigint, p_frac numeric default 1) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); r public.game_rounds; b public.round_bets; ms double precision; mult numeric; take numeric; got numeric; bal numeric; frac numeric := least(1, greatest(0.01, coalesce(p_frac, 1)));
begin
  perform public.live_player(uid);
  r := public.advance_round_internal('crash');
  if r.id <> p_round then raise exception 'round_over'; end if;
  if r.status = 'betting' then raise exception 'not_started'; end if;
  if r.status = 'finished' then raise exception 'too_late'; end if;
  select * into b from public.round_bets where round_id = r.id and user_id = uid for update;
  if not found then raise exception 'no_bet'; end if;
  if b.done then raise exception 'too_late'; end if;
  ms := extract(epoch from (now() - r.betting_ends_at)) * 1000;
  mult := floor(exp(public.crash_rate() * ms) * 100) / 100;
  take := round(b.riding * frac, 2);
  if frac >= 1 or b.riding - take < 0.01 or jsonb_array_length(b.cashouts) >= 7 then take := b.riding; end if;
  if b.auto_cashout is not null and mult >= b.auto_cashout then mult := b.auto_cashout; take := b.riding; end if;
  got := round(take * mult, 2);
  update public.round_bets
     set riding = riding - take, locked = locked + got, cashouts = cashouts || to_jsonb(mult), done = (riding - take) <= 0
   where id = b.id returning * into b;
  bal := public.wallet_credit(uid, got, 'win', null, true);
  return jsonb_build_object('mult', mult, 'take', take, 'got', got, 'riding', b.riding, 'locked', b.locked, 'done', b.done, 'bet', to_jsonb(b), 'balance', bal);
end $$;

-- ============================ 3. a refund takes back what the stake earned =========================================================
-- Every refund in the database goes through wallet_credit(..., 'refund') and gives back a stake that wallet_debit counted (wagered total and
-- rakeback pools). Handling it here covers all of them at once: mines_cancel, mines_settle_stale, crash_cancel_bet, cancel_live_coinflip,
-- leave_live_battle, live_reap and admin_room_cancel. The rakeback is taken back at today's rates; a pool may go below zero (see the top).
create or replace function public.wallet_credit(p_uid uuid, p_amount numeric, p_kind text, p_bet bigint default null, p_won boolean default false) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare bal numeric; s public.reward_settings;
begin
  if p_amount is null or p_amount < 0 or p_amount <> round(p_amount, 2) then raise exception 'invalid_amount'; end if;
  if p_amount = 0 then return (select balance from public.wallets where user_id = p_uid); end if;
  update public.wallets set balance = balance + p_amount, won = won + case when p_won then p_amount else 0 end,
         wagered = case when p_kind = 'refund' then greatest(wagered - p_amount, 0) else wagered end, updated_at = now()
   where user_id = p_uid returning balance into bal;
  if bal is null then raise exception 'no_account'; end if;
  insert into public.ledger (user_id, kind, amount, balance_after, bet_id) values (p_uid, p_kind, p_amount, bal, p_bet);
  if p_kind = 'refund' then
    s := public.rs();
    update public.player_rewards set rb_instant = rb_instant - p_amount * coalesce(s.rb_instant, 0), rb_daily = rb_daily - p_amount * coalesce(s.rb_daily, 0),
           rb_weekly = rb_weekly - p_amount * coalesce(s.rb_weekly, 0)
     where user_id = p_uid;                                                -- a refund must never fail because a rate is missing
  end if;
  return bal;
end $$;

-- ============================ 4. every upgrade passes the gate, with its whole stake ================================================
create or replace function public.upgrade_item(p_uids uuid[], p_coins numeric, p_target text, p_over boolean default false, p_idem text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid(); coins numeric := coalesce(p_coins, 0); n_items integer := 0; items_value numeric := 0; want integer := 0; stake numeric;
  t public.catalog_items; chance double precision; fair public.fair_t; f double precision; won boolean; payout numeric; bet_id bigint; bal numeric; got uuid;
  from_item text;
begin
  perform public.site_guard('upgrade');
  perform public.live_player(uid);
  if coins < 0 or coins <> round(coins, 2) then raise exception 'invalid_amount'; end if;
  if p_uids is not null then select count(distinct x) into want from unnest(p_uids) x; end if;
  if want > 4 then raise exception 'too_many_items'; end if;
  if want > 0 then
    select count(*), coalesce(sum(it.value), 0) into n_items, items_value
      from (select i.item_id from public.inventory i where i.user_id = uid and i.id = any (p_uids) for update) s join public.catalog_items it on it.id = s.item_id;
    if n_items <> want then raise exception 'item_not_found'; end if;
    select i.item_id into from_item from public.inventory i join public.catalog_items it on it.id = i.item_id where i.user_id = uid and i.id = any (p_uids) order by it.value desc limit 1;
  end if;
  stake := items_value + coins;
  if stake <= 0 then raise exception 'invalid_amount'; end if;
  select * into t from public.catalog_items where id = p_target and active;
  if not found then raise exception 'unknown_item'; end if;
  if t.value <= stake * 1.05 then raise exception 'target_too_low'; end if;
  if p_idem is not null and exists (select 1 from public.bets where user_id = uid and idem_key = p_idem) then raise exception 'duplicate_request'; end if;
  perform public.wallet_gate(uid, round(stake, 2));

  chance := least(0.8::double precision, (stake / t.value)::double precision * 0.95);
  fair := public.fair_draw(uid, 1);
  f := fair.floats[1];
  won := case when coalesce(p_over, false) then f > 1 - chance else f < chance end;
  payout := case when won then t.value else 0 end;
  if want > 0 then delete from public.inventory where user_id = uid and id = any (p_uids); end if;
  bet_id := public.bet_record(uid, 'upgrade', stake, payout, fair,
    jsonb_build_object('target', t.id, 'over', coalesce(p_over, false), 'items', want, 'coins', coins),
    jsonb_build_object('roll', f, 'chance', chance, 'win', won), p_idem);
  if coins > 0 then bal := public.wallet_debit(uid, coins, 'bet', bet_id, true); else bal := (select balance from public.wallets where user_id = uid); end if;
  if won then got := public.inventory_add(uid, t.id, 'Upgrade'); end if;
  return jsonb_build_object('balance', bal, 'win', won, 'roll', f, 'chance', chance, 'stake', stake, 'item', t.id, 'uid', got, 'from_item', from_item, 'nonce', fair.nonce, 'bet_id', bet_id);
end $$;

-- ============================ 5. the instant Crash bet uses the shared gate ========================================================
-- site_guard('crash') names the game, so the gate also applies the Crash stake limits set on the admin site.
create or replace function public.place_bet(p_game text, p_amount numeric, p_params jsonb default '{}', p_idem text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  uid uuid := auth.uid();
  wal public.wallets; s public.seed_pairs; dup public.bets;
  h text; f double precision; crash double precision; target numeric;
  win boolean; pay numeric; bal numeric; bet_id bigint; res jsonb;
begin
  perform public.site_guard('crash');
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;

  if p_idem is not null then                                   -- a retried request returns the original result
    select * into dup from public.bets where user_id = uid and idem_key = p_idem;
    if found then return dup.result || jsonb_build_object('bet_id', dup.id, 'replayed', true); end if;
  end if;
  if p_game <> 'crash' then raise exception 'unsupported_game'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'invalid_amount'; end if;

  select * into wal from public.wallets where user_id = uid for update;       -- serialises concurrent bets for this player
  perform public.wallet_gate(uid, p_amount);                                   -- account, age, Terms, exclusion, breaks and every limit
  if wal.balance is null or wal.balance < p_amount then raise exception 'insufficient_funds'; end if;

  target := (p_params ->> 'target')::numeric;
  if target is null or target < 1.01 or target > 1000 then raise exception 'invalid_target'; end if;

  select * into s from public.seed_pairs where user_id = uid and status = 'active' for update;
  h := encode(hmac(s.client_seed || ':' || s.nonce || ':0', s.server_seed, 'sha256'), 'hex');
  f := (('x' || substr(h, 1, 8))::bit(32)::bigint)::double precision / 4294967296.0;
  crash := least(10000::double precision, greatest(1::double precision, floor(97.0::double precision / (1 - f)) / 100));
  win := crash >= target::double precision;
  pay := case when win then round(p_amount * target, 2) else 0 end;

  update public.wallets set balance = balance - p_amount + pay, wagered = wagered + p_amount, won = won + pay, updated_at = now()
   where user_id = uid returning balance into bal;
  update public.seed_pairs set nonce = nonce + 1 where id = s.id;

  res := jsonb_build_object('game', p_game, 'amount', p_amount, 'target', target, 'crash_point', crash, 'win', win, 'payout', pay,
                            'balance', bal, 'nonce', s.nonce, 'client_seed', s.client_seed, 'server_hash', s.server_hash, 'float', f);
  insert into public.bets (user_id, game, amount, payout, multiplier, seed_id, nonce, client_seed, server_hash, params, result, idem_key)
  values (uid, p_game, p_amount, pay, case when win then target else 0 end, s.id, s.nonce, s.client_seed, s.server_hash, p_params, res, p_idem)
  returning id into bet_id;
  insert into public.ledger (user_id, kind, amount, balance_after, bet_id) values (uid, 'bet', -p_amount, wal.balance - p_amount, bet_id);
  if pay > 0 then insert into public.ledger (user_id, kind, amount, balance_after, bet_id) values (uid, 'win', pay, bal, bet_id); end if;
  return res || jsonb_build_object('bet_id', bet_id);
end $$;

-- ============================ privileges (unchanged, stated again so the file stands on its own) ====================================
revoke execute on function public.wallet_credit(uuid, numeric, text, bigint, boolean) from public, anon, authenticated;
revoke execute on function public.rotate_seed(), public.crash_cashout(bigint, numeric), public.upgrade_item(uuid[], numeric, text, boolean, text),
  public.place_bet(text, numeric, jsonb, text) from public, anon;
grant execute on function public.rotate_seed(), public.crash_cashout(bigint, numeric), public.upgrade_item(uuid[], numeric, text, boolean, text),
  public.place_bet(text, numeric, jsonb, text) to authenticated;
