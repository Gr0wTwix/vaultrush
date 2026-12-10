# Live multiplayer

Signed-in cloud players can play **case battles** and **coinflip** against each other, chat in a shared chat, and see each other's bets and drops. Everything is still play money.

## What is live, and what is not

| Part | Live? | How |
|---|---|---|
| Case battles | Yes | Lobbies in `live_battles`; seats, bots and the start are handled by SQL functions; every browser derives the result from the revealed seed |
| Coinflip | Yes | `live_coinflips`; the database draws the result when someone joins, or when the creator calls a house bot |
| Chat | Yes | The existing `chat_messages` table, read by everyone through `public_chat()` (names and text, no account ids) and refreshed by a change signal; the online counter uses Realtime presence |
| Bet and drop feed | Yes | Realtime broadcast between browsers (no table) |
| **Crash** and **Double** | Yes (needs `0005_rounds.sql`) | One round per game run by the database clock; every player sees the same round, everyone's bets on the right, the same result |
| Other games (plinko, mines, cases, upgrade) | Solo, as before | They have no second player |
| Daily race leaderboard | Yes (needs `0012_rewards.sql`) | The race board and yesterday's prize come from the database |
| Weekly race board | Yes (needs `0040_weekly_race.sql`) | `weekly_race()`: Monday 00:00 UTC to the next Monday, the stake of every finished game, names only ("Anonymous" in Anonymous mode), the caller's own place; visitors may read it. No prizes. Without the function the page says the weekly race is not available |
| Coin rain | Yes, since `0024` | Started by staff on the admin site's Events page, joined from the chat, split and paid by the database. The simulated rain is shown only when live games are off |

Simulated opponents, lobbies, chat lines and coin rain are shown only when live games are **off** (signed out, no cloud backend, or `0002_live.sql` not applied yet).

With `0002` and `0005` applied, signed-in players get the real lobbies and shared rounds; with `0033`, signed-out visitors watch them read-only.

## Turning it on

1. Cloud accounts must already work (see [deploy-and-workflow.md](deploy-and-workflow.md)).
2. In the Supabase SQL editor, run `supabase/migrations/0002_live.sql` once, after `0001_core.sql`. It also adds the two tables to the `supabase_realtime` publication.
3. Nothing else: the site asks the server `live_ready()` after sign-in. If the call fails (migration missing, offline) it silently keeps the simulated mode.

## Shared Crash and Double rounds (0005)

The database keeps **one current round per game**. Nothing runs in the background: any browser may call `advance_round(game)` and the function does whatever the clock says is due (open the next round, start it, finish and settle it). It is idempotent and serialised per game, so it does not matter who calls it or how often. Browsers call it at the moments they expect a change (when betting ends, when a round should finish) and, during a running Crash round, every 250 ms if they hold a bet and every second otherwise; the first call that sees the crash ends the round and every other browser hears about it through realtime.

| | Crash | Double |
|---|---|---|
| Betting | 7 s | 12 s |
| Round | multiplier `e^(0.00008 x ms)` (migration 0013; it was 0.00012) until the crash point | the reel rolls for 5.2 s to the drawn tile |
| Pause | 3.5 s | 2.6 s |
| Secret | the crash point stays hidden until the crash instant (the seed is revealed when the round is finished) | the tile is revealed when betting closes, since nobody can bet any more |
| Bets | one per player; optional auto cash-out | several lanes per player, but not purple with gray; repeating a lane adds to it |
| Cash-out | requested by the player, timed by the **server clock** (the multiplier is the server's, not the browser's); partial shares like before (7 at most) | n/a |
| Auto cash-out | it binds: once the multiplier has reached it, the whole bet leaves at exactly that multiplier, whether the page asks at that moment (it does) or the server settles it at the crash; a cash-out by hand is only possible below it (`0038`) | n/a |

Fairness: the seed hash is public from the round's creation; `float = HMAC-SHA256(seed, "<round id>:0:0") / 2^32`; crash point `min(10000, max(1, floor(97 / (1 - f)) / 100))`; double tile `floor(f x 15)`. `tests/rounds-db.test.ts` recomputes both from the revealed seed.

**Money.** As with battles and coinflip, stakes and payouts are handled by the browser. The server records the bets and computes what each is worth (`round_bets.locked`). A browser pays itself the difference between what the server says and what it has already been paid (`state.liveCredit`, per bet id), so repeated or stale updates never pay twice and a reload catches up (`reconcileAll`). Leaving the Crash page takes back a bet that has not started or cashes out a running one; leaving Double with bets in the round follows the round in the background (`settleLater`) so it is paid when it ends.

**Only real activity while live.** The panels under Mines and Upgrade follow the same rule (`simulating()` in `src/feed.ts`): while live they hold the player's own boards and upgrades only ("Your games", "Your upgrades", no "Upgrade king"), and in the demo their made-up players are labelled as simulated. A battle's header counts the players seated (nobody counts viewers), and its countdown shows the start of the seed hash. With live play on, the drops strip and the bet feed show only what real players do: no made-up entries are created, and any made before live play switched on are removed (`dropSimulated()` in `src/feed.ts`); until someone plays they say "No drops yet" and "No bets yet". The Triple Green pot is a browser-only feature and is hidden with shared rounds. Without the database (or without `0005`), Crash and Double fall back to solo rounds with simulated players, and made-up activity fills the feed if the admin switch allows it.

> **Note:** with migrations 0008 to 0012 the server holds the stakes and pays the winners for every game, so the browser-side payout bookkeeping described in this section no longer applies once the server wallet is on. See [server-wallet.md](server-wallet.md). The text below describes the earlier play-money design that the page still falls back to without the wallet migrations.

## Player cards, chat cards and spectating (0035)

- **Player cards.** A click on a player's name (chat, the Home bets table, Crash and Double players, battle seats, coinflip) opens their card: level (from the total wagered), the month they joined, favourite game (most bets) and biggest case drop. Only signed-in players can open cards (`player_card()`); visitors are asked to log in. A player can hide their card (Account > Options, "Hide my player card"): a hidden card shows the name only. The card also holds the "Ignore in chat" action that a click on a name used to do. Code: `src/player-card.ts`.
- **Rare drops in the chat.** When a case gives an item with a chance of 1% or less that is worth more than 75 coins, the database posts a card to the chat (`rare_drop_announce()`, a trigger on `bets`): the case, the chance in large type, the player's level and name ("Anonymous" in Anonymous mode, no level when the card is hidden) and the item, with a short entrance animation. It is written in the same transaction as the case opening, so it cannot be faked, and it skips the chat's limits so it can never make an opening fail. A fresh card waits about 6 seconds before it shows, so the chat does not give away the result while the opener's reel still spins. Without the database, your own rare drops show the same card in the simulated chat. Code: `src/chat-cards.ts`.
- **Battles shared to the chat.** "Share to chat" on a live battle posts a battle card (`share_battle()`): format and mode, cost, rounds, seats taken and the state, linking to the battle. It is the player's own message, so mute, lock, slow mode and the rate limit apply. The battle page also keeps "Copy link".
- **A battle's speed.** The creator picks Normal, Fast or Turbo before creating the battle; it is stored with the battle (`speed`, set by `set_battle_speed()` while nobody else has joined, 0036) and cannot change afterwards, so every player and viewer sees the same pace from the first case to the last. The battle page shows it as a label next to the mode and has no speed switch. Only a viewer whose system asks for reduced motion sees the quickest pace. Without 0036 every battle plays at Normal.
- **VaultRush Spins.** An item with a chance of 1% or less in its case is a special drop. With the option on (the default; a switch next to the speed on the create page), that player's reel first lands on a VaultRush tile instead of the item. While the reels spin, the special items of the case pass by as VaultRush tiles too, with a few more tiles mixed in (about one in fifteen), so the tile is a familiar sight; a normal pull never lands on one. The other columns dim and wait while the tile grows, shakes and glows, then bursts open with sparks; a long second spin (about 7 seconds) runs through only the special items of that case and lands on the drop, which is hit by a short lightning strike behind it and glows, with confetti. The slot of that round gets a lightning mark. It only changes how the drop is shown: the item was already decided by the seed. The reveal always runs at the same pace, also in Fast and Turbo battles. The option is stored with the battle (`vr_spins`, switched off by `set_battle_spins()` while nobody else has joined, 0037), so everyone sees the same. Without 0037 it is on for every battle. Reduced motion hides the lightning strike and sparks.
- **The battle spinner.** Every column stops with its item exactly on the centre row, so all players' pulls line up; the strip runs a touch past the centre and settles back. The value shows under each landed item, the items around it fade, and the centre is marked by small side markers (no line across). The mode label explains the mode when hovered.
- **Spectating from the lobby.** Below the open battles, the lobby lists battles that started in the last 30 minutes: running ones with "Watch" and finished ones with the winner and "Replay" (`watchableLiveBattles()` in `live.ts`), refreshed when battles change and every 15 seconds.
- **Privacy settings on the server.** "Anonymous mode" and "Hide my player card" are stored with the account (`my_privacy()`, `set_privacy()`), so they apply on every device; after sign-in the account's settings replace the browser's.

## Trust model (read this before relying on it)

- **The server decides the shared random result.** Each battle or coinflip gets a secret seed when it is created; only its SHA-256 hash is public. The seed is revealed when the game starts (battle full, coinflip joined), and anyone can recompute the result: `HMAC-SHA256(seed, "<clientSeed>:0:<round>")` for battles (same as `src/fair.ts`), `HMAC-SHA256(seed, "<id>:0:0")` for coinflip. The creator cannot see the seed, and it exists before anyone joins, so nobody can choose it.
- **Stakes.** With the server wallet (every cloud account, since `0011_live_wallet.sql`) the database takes each stake and pays the winners inside the same transaction, so nobody can edit a balance. The rest of this point describes the browser-only fallback: coins live in each browser's storage. A browser takes its own stake when it creates or joins, and pays itself the winnings once the result is known. `state.liveSettled` remembers which games were already paid or refunded, so a reload or a duplicate realtime event never pays twice, and `reconcileAll()` (run after sign-in) settles games that finished while the tab was closed.
- In that browser-only fallback a determined player can edit their own balance. With the server wallet they cannot: the database holds every balance.
- Responsible-gambling limits (max bet, loss limits, wager and play-time limits, self-exclusion, cool-off, age) apply at the moment of staking: with the server wallet on, every stake passes `wallet_gate()` in the database (see [compliance.md](compliance.md)); in the browser-only fallback `debit()` checks them.
- Bots in a battle are "called" by the creator through `call_live_bot()`. Bots play for the house: if a bot wins, the pot is gone.

## Rules enforced by the database

Tested in `tests/live-db.test.ts` (runs the real SQL in PGlite):

- Only signed-in players with a profile can call the live functions; helpers are private; the tables cannot be written directly; the secrets tables and seeds are unreadable until the game starts.
- Battle: 1 to 20 case ids, a known format and mode (team formats allow only normal, crazy, terminal), at most 3 open battles per player (a game setting since `0025`), a seat can be taken once, only the creator may call bots (and only when bots are switched on, with a listed bot name, since `0025`), the creator leaving cancels the battle, a joiner leaving frees the seat, nobody can leave after the start, and a lobby older than 30 minutes (a game setting since `0025`) cannot be joined.
- Coinflip: bolt or star, 0.10 to 50,000 (the verification cap decides: 10,000 for a new account, see [compliance.md](compliance.md)), at most 5 open games, you cannot join your own game, only the creator can cancel and only while nobody joined, 30-minute expiry.
- Coinflip bot (`0004`): the creator of a waiting game can call a house bot (`call_live_coinflip_bot`). The server draws the result with the same seed maths; if the bot's side wins, `winner` stays empty and nobody is paid (the house keeps the pot). Only the creator can call it, only while the game is waiting.

## Client files

| File | Role |
|---|---|
| `src/live.ts` | Data layer: RPC wrappers, realtime watchers, presence and broadcast, settle-once helpers, the reconcile registry |
| `src/rounds.ts` | Shared Crash and Double rounds: server-aligned clock, `advanceRound`, bet and cash-out calls, realtime watchers, `payBet` (pay once), `settleLater` |
| `src/views/crash.ts`, `src/views/double.ts` | `LIVE` branch: the round, the bets and the result come from the server; the solo version remains as the fallback |
| `src/views/coinflip.ts` | `LIVE` branch: lobby from the server, `upsert()` applies each server row, stake and payout handling |
| `src/views/battles.ts` | `renderLiveBattle()` loads a battle by id, `drawBattle()` is the shared view, `toBattle()`/`resolveLive()` derive the result, `b.onRow()` follows the server |
| `src/chat.ts` | The real chat when `live` is on; "connecting", then "not available", on a site with a database where it is not; the simulated room (marked as simulated) only in the browser-only demo |
| `src/feed.ts` | Sends my bets and drops, shows other players' (validated) |
| `src/auth.ts` | Calls `initLive(userId)` after sign-in and `stopLive()` after sign-out |

`isLive()` is synchronous. Pages are drawn first in simulated mode and redrawn when the `live` event arrives (about a second after sign-in).

## Known limits

- Tested with a fake server in `tests/live-client.test.ts` and `tests/live-battles.test.ts`, and the SQL in PGlite. There is no automated test against a real Supabase project.
- Chat messages carry the profile name, so Anonymous mode cannot hide it; chatting while Anonymous is on shows an explanation instead of sending.
- A waiting game is cancelled and refunded when its creator leaves the page. If the tab is closed instead, the next sign-in cancels and refunds it (or pays it, if someone joined meanwhile).
- The browser that stakes can disappear before the server confirms; in that rare case the stake can be lost or, for a refund, delayed to the next sign-in.
- Realtime events for other players' bets are trusted for display only (validated, never counted as the viewer's money).
- **Other players' rows carry no account ids (`0039`).** A signed-in player reads only their own rows from `chat_messages` and `round_bets`. Everybody else's messages and bets come from `public_chat()`, `public_round_bets()` and `public_current_bets()`, the same id-free functions a visitor uses, asked again when a change signal arrives. So a bet placed as "Anonymous" cannot be matched to an account, and a removed message shows nothing of what it was. The player's own bet still arrives in full and at once through Realtime, which the Crash and Double pages use to follow it. `tests/private-rows-db.test.ts` and `tests/live-watch.test.ts` cover both sides.
