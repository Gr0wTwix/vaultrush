-- Vaultrush 0034: one start-up call, and change signals for visitors. Run after 0033. Running it again changes nothing.
--
-- 1. boot_public() returns, in one answer, what the game site asks for when it opens: the published cases, the reward settings, the game
--    settings, the legal texts, the feature flags of whoever is asking, and the site status. It only calls the six functions that already exist
--    (each keeps its own checks), so nothing new becomes readable. The site still asks each one on its own later (status every 30 seconds, flags
--    after sign-in), and falls back to them if this function is missing.
--
-- 2. Change signals. Signed-in players get changes through Realtime on the tables they may read. Visitors may not read those tables (they hold
--    account ids), so until now their pages asked again every few seconds. Now the database sends an empty broadcast on the topic
--    'public-signals' whenever chat messages, round bets or lobbies change: event 'chat', 'bets' or 'lobbies', payload {}. The page then reads
--    through the same id-free public_* functions as before. The signal carries no data at all, only "something changed".
--    The topic is private: anyone may listen (anon and authenticated), nobody may send to it except the database, so a client cannot make
--    every visitor's page ask again. If Realtime is unavailable the triggers do nothing and the pages keep asking on a slower clock.

insert into public.system_migration_probes (n, name, kind, target) values (38, '0034_boot_and_signals', 'fn', 'boot_public')
on conflict (name) do nothing;

-- ============================ 1. one start-up call ======================================================================
create or replace function public.boot_public() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'catalogue', public.catalogue_public(),
    'rewards', public.reward_settings_public(),
    'game_settings', public.game_settings_public(),
    'legal', public.legal_public(),
    'flags', to_jsonb(public.my_flags()),
    'site', public.site_status());
$$;
revoke all on function public.boot_public() from public;
grant execute on function public.boot_public() to anon, authenticated;

-- ============================ 2. change signals ==========================================================================
-- One statement-level trigger per table: a burst of changes in one statement sends one signal. A failure to send never stops the change itself.
create or replace function public.public_signal() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if to_regprocedure('realtime.send(jsonb, text, text, boolean)') is not null then
    begin
      perform realtime.send('{}'::jsonb, tg_argv[0], 'public-signals', true);
    exception when others then null;                                    -- Realtime down or not set up: the pages still ask on their own clock
    end;
  end if;
  return null;
end $$;
revoke all on function public.public_signal() from public, anon, authenticated;

drop trigger if exists chat_messages_signal on public.chat_messages;
create trigger chat_messages_signal after insert or update or delete on public.chat_messages
  for each statement execute function public.public_signal('chat');
drop trigger if exists round_bets_signal on public.round_bets;
create trigger round_bets_signal after insert or update or delete on public.round_bets
  for each statement execute function public.public_signal('bets');
drop trigger if exists live_battles_signal on public.live_battles;
create trigger live_battles_signal after insert or update or delete on public.live_battles
  for each statement execute function public.public_signal('lobbies');
drop trigger if exists live_coinflips_signal on public.live_coinflips;
create trigger live_coinflips_signal after insert or update or delete on public.live_coinflips
  for each statement execute function public.public_signal('lobbies');

-- Who may listen on the private topic: everyone; who may send: nobody (no insert policy). Only where Realtime's table exists.
do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists public_signals_listen on realtime.messages';
    execute $p$create policy public_signals_listen on realtime.messages for select to anon, authenticated
      using (realtime.topic() = 'public-signals' and extension = 'broadcast')$p$;
  end if;
end $$;
