-- Vaultrush 0039: chat messages and round bets of other players are read without account ids. Run after 0038. Running it again changes nothing.
--
-- RUN IT AFTER the site version that reads the chat and the round bets through public_chat() and public_round_bets() is live. An older page,
-- left open by a signed-in player, shows only that player's own messages and bets once this file has run (it reads the tables directly); a
-- reload fixes it. Nothing is lost either way.
--
-- Until now every signed-in player could read these two tables whole (0001 chat_read, 0005 round_bets_read: "using (true)"). The page only
-- showed names, but the rows hold more than that, and anyone can ask the database for them directly:
--   * round_bets.user_id      a bet placed as "Anonymous" carried the account id, the same id as on that player's named bets;
--   * chat_messages.user_id   the account id behind every chat name, so the two tables together matched an "Anonymous" bet to a chat name;
--   * chat_messages.removed_by, meta   who removed a message, and the card (rare drop, shared battle) of a message that was removed.
--
-- Now a player reads only their own rows from the two tables, and of their own chat messages not the column that says which moderator removed
-- one (removed_by). Everybody else's rows come from the functions a visitor already uses (0033):
-- public_chat(), public_round_bets() and public_current_bets() return names, text and amounts, never an account id, and an empty body for a
-- removed message. The change signals of 0034 ('chat', 'bets' on the topic 'public-signals') tell the page when to ask again; signed-in players
-- may already listen to them. The player's own rows still arrive through Realtime at once (row-level security lets through exactly those),
-- which is what the Crash and Double pages use to follow the player's own bet.
--
-- Not changed: writing a chat message (chat_write, own name only), every game function, what staff see on the admin site (their functions do
-- not go through these policies), the Realtime publication. tests/private-rows-db.test.ts checks all of it.

insert into public.system_migration_probes (n, name, kind, target) values (43, '0039_private_rows', 'table', 'public.chat_messages_user')
on conflict (name) do nothing;

-- (select auth.uid()) is worked out once per query instead of once per row.
drop policy if exists chat_read on public.chat_messages;
create policy chat_read on public.chat_messages for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists round_bets_read on public.round_bets;
create policy round_bets_read on public.round_bets for select to authenticated using (user_id = (select auth.uid()));

-- Which columns of their own chat messages a player may read: everything the page ever showed, but not removed_by (a staff account id).
revoke select on public.chat_messages from authenticated;
grant select (id, user_id, display_name, body, created_at, is_staff, removed_at, kind, meta) on public.chat_messages to authenticated;

-- The policy filters on user_id, and so do the chat's rate limits (0020, 0021) on every message. round_bets already has round_bets_user.
create index if not exists chat_messages_user on public.chat_messages (user_id, created_at desc);
-- 0020 made the same index under another name (chat_user_time). One is enough: every chat message would have to update both.
drop index if exists public.chat_user_time;
