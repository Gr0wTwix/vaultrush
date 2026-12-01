# The admin site (steps A to E built, step F in progress; live since 2026-11-25)

A **separate website** for running Vaultrush. It lives in this repository and uses the same database, but it is its own page, its own build and (when deployed) its own address. The plan, the decisions and the open questions are in [admin-panel-proposal-2026-11-21.md](admin-panel-proposal-2026-11-21.md). This page describes what exists now.

## What is built (step A)

| Part | What it does |
|---|---|
| Three-step sign-in | Steam, then an authenticator (TOTP) code, then a separate admin password. The page never decides who gets in: it asks the database (`admin_status()`) and shows the missing step. |
| Roles | Owner (rank 100), Admin (80), Moderator (60), Compliance (50), Read-only (10). **Players have no role.** Only the Owner exists in practice; the others are ready to switch on. |
| Permissions | 62 permissions covering every planned module. Each is a switch per role. A higher rank can switch permissions for a **lower** rank, only for ones it holds itself. The Owner holds everything, including permissions added later, and cannot be restricted. |
| Audit log | Append-only. Every admin action writes one row (who, role, what, on whom, before and after, reason, time) inside the same transaction. No update, delete or insert is granted to anyone, the Owner included. |
| Data explorer | A read-only query tool for the Owner. Every attempt is logged first, including refused and failing ones. |
| Site controls (step B1) | Maintenance mode, site notice, per-game switches, sign-ups open or closed, country restrictions. Details below. |
| Wallets (step D) | Every coin in the database: economy totals, player search, one player's wallet, ledger and bets, and the owner's audited coin adjustment. Details below. |
| Pages | Overview, Dashboard, Players, Chat, Live rooms, Rounds, Catalogue, Rewards, Announcements, Events, Game settings, Compliance, Fairness, Economy, Risk, Analytics, Legal, Privacy requests, System, Developer tools, Site controls, Wallets, Staff and roles, Permissions, Audit log, Data explorer. |

## Site controls (step B1)

One settings row in the database, changed from the **Site controls** page and obeyed by the game site. Every change needs a reason and is written to the audit log with before and after. Looking at the page needs `dashboard.view`; changing needs the matching switch: `site.maintenance`, `site.notice`, `site.games`, `site.signups`, `site.countries` (the Owner and the Admin role hold them by default; Moderator and Read-only can look, not change).

| Control | What players experience |
|---|---|
| Maintenance | A page that is already open gets a warning bar for **one minute**, then a full-screen message (yours, up to 200 characters). A page loaded during maintenance shows the message at once. New live games, bets, free-crate claims and sign-ups are refused by the database. |
| Notice | A bar under the top menu (information or warning, up to 300 characters). Does not stop play. |
| Game switch | The game's page shows "paused", and the live games (Battles, Coinflip, Crash, Double) refuse new games and bets in the database. |
| Sign-ups | A new profile is refused ("sign-ups are closed"); players who already have an account log in and play as usual; the sign-up form says so. |
| Countries | Players whose connection comes from a listed country see "not available in your country" and are refused new games, crates and sign-up. |

Rules that hold for all of them:

- **Leaving is never blocked.** Cancelling a coinflip or battle, leaving a lobby and cashing out in Crash stay open, so pausing a game cannot trap anyone's stake. Open Crash and Double bets keep running while maintenance is on (turn maintenance on between rounds if that matters).
- **Staff are never locked out.** Anyone with an admin role is not held back by maintenance, paused games or country rules, so the Owner can always switch things back.
- **Country is not stored.** It is read from the connection's country header (Supabase sits behind Cloudflare), compared with the list at the moment of the request and thrown away. No IP address is saved in readable form: the account-sharing check (step F part 3, below) keeps only salted one-way codes of it for 90 days. If the header is missing or unknown the visitor is let in. The Privacy page states this. The account-sharing check (step F part 3) is described on those pages too.
- **Honest limit.** Cases, Upgrade, Plinko and Mines still run in the player's browser (their coins are kept there until the full wallet, step D). Pausing them hides the page but cannot technically stop someone determined. The Site controls page labels each game "database" or "browser" so this is visible.
- The game site asks for the status when it opens, every 30 seconds, when the tab comes back and after sign-in. A failed check keeps what it knew: a hiccup never closes or opens the site.
- How the guard is added: `0007_site_controls.sql` edits the stored text of the existing entry points to call `site_guard()` (and `site_guard_signup()` for sign-up) and fails loudly if it cannot find where. A later migration that rewrites one of these functions must keep the guard line; `tests/site-db.test.ts` calls every guarded entry point with its switch off, so a lost guard fails the tests.

## Wallets (step D, admin side: `0019_admin_wallet.sql`)

The **Wallets** page needs `ledger.view` to look (Owner, Admin and Read-only hold it by default) and `wallet.adjust` to change coins (**Owner only** by default; the Owner can switch it on for another role on the Permissions page).

| Part | What it shows or does |
|---|---|
| Totals | Coins in all wallets, how many wallets hold coins and the largest one, bets today and over 7 days (count, staked, paid back), and the adjustments of the last 30 days |
| Search | Players by part of the name (at least 2 letters, closed accounts left out), with balance and wagered, the richest first |
| A player's wallet | Balance, wagered and won, the **ledger check** (what all ledger rows add up to, and any difference: a balance that went through the ledger from the start shows "matches"; a balance from before the ledger can differ), coins by kind (bonus, bet, win, rakeback, adjustment, ...), bets summary, inventory (count and value), and, for staff who also hold `rg.view`, the player's limits with how much of each is used, the breaks and the verification level |
| Ledger and bets | Newest first, 50 at a time with "Load older" |
| Change coins | An amount (up to 10,000,000, at most 2 decimals), give or take, and a reason |

How a change is made safe:

- **A reason is required** (3 characters or more) and goes to the audit log with the balance **before and after**, the amount and the ledger row.
- It is a real ledger row of kind `adjustment`, so the player sees it in their transactions and the ledger still adds up. It is **not a wager and not a win**: no XP, no rakeback, not counted in "won", not counted by the limits.
- A **debit can never take the balance below zero** (`debit_exceeds_balance`); the page also stops it before asking. Only coins can be changed here, never items.
- Every request carries a **key**. Pressing the button twice, or retrying after a lost answer, pays **once** and the second answer says it was already done; the same key for a different amount or player is refused. The page keeps the same key for a retry of the same request and makes a new one for anything different.
- **Looking is not written to the audit log** (it would only be noise, and every audit row alerts the owner); the data explorer, which can read anything, is logged. If operator alerts are on, an adjustment sends the "admin action" alert and the "coins added by hand" alert ([n8n.md](n8n.md)).
- Tested by `tests/admin-wallet-db.test.ts` (who may look and who may change, each viewer, paging, credit, debit, refusals, repeats) and the Wallets part of `tests/admin-app.test.ts`.

## Control and visibility (step B: `0021_admin_control.sql`, built 2026-11-25)

Five pages, each shown only to staff holding its permission. Every change asks for a reason, is checked again by the database and is written to the audit log (and, with operator alerts on, sent to the owner's chat).

| Page | What it shows | What it can do |
|---|---|---|
| **Dashboard** (`dashboard.view`) | Players active in the last 15 minutes and today (a bet or a chat message), new players, bets and chat in the last 15 minutes, open and stuck lobbies, the current Crash and Double rounds, open chat reports, active restrictions, paused games, bets per hour (24 hours) and new players per day (7 days). Refreshes every 15 seconds | Links to the pages behind each tile |
| **Players** (`players.view`) | Every account with status (muted, banned, warned, self-excluded, closed, staff) and tags; search by name or id; one player's profile: sign-in method and last sign-in, balance (with `ledger.view`), live games, free crates taken, restrictions and their history, staff notes, tags, recent chat, recent bets, every staff action on the player | Notes (`players.notes`), tags VIP / watch / friend / tester / streamer (`players.tags`), and the account actions below |
| **Chat** (`chat.view`) | The English room's messages with reports and removals, the open and handled report queues, the room rules | Remove a message, clear the last N minutes, pin and unpin, post as staff (`chat.post`, shown with a STAFF badge), lock the room, slow mode, block links, blocked words (`chat.settings`), dismiss a report |
| **Live rooms** (`rooms.view`) | Every case battle and coinflip: seats (bots marked), stake, status, age, the seed once revealed; lobbies waiting more than 30 minutes are marked "stuck" | Cancel a waiting lobby with every stake refunded (`rooms.cancel`); mark a game suspicious (`rooms.cancel`) or void (`rooms.void`) |
| **Rounds** (`rounds.view`) | The last Crash and Double rounds with bets, staked and paid; each round's bets; the seed of finished rounds only (the Crash point of a round in play is never shown) | **Check** recomputes a finished round from its seed (hash and result); pause or resume the game (`site.games`, the same switch as Site controls); mark a round void (`rounds.void`) |

**Account actions** (from a player's profile):

| Action | Permission | Effect on the player |
|---|---|---|
| Mute | `accounts.mute` | Chat messages refused ("you are muted") for 15 minutes to 30 days, or until lifted |
| Warn | `accounts.mute` | A popup with your message the next time they open the site, shown once; the profile shows whether it was read |
| Betting ban | `accounts.ban` | Every game refuses their bets; chat and rewards still work |
| Site ban | `accounts.ban` | Games, rewards, free crates and chat refused; their sign-in is ended and new sign-ins refused until the ban ends (see the note below) |
| Force sign-out | `accounts.signout` | Every session ends; they can sign in again unless banned |
| Rename | `accounts.rename` | New name under the sign-up rules; old chat messages keep the old name |
| Reset a free crate | `rewards.edit` | The welcome or daily crate can be claimed again |
| Close the account | `accounts.close` | Anonymised like a self-closure (name, coins, chat), sign-in refused for good. You must type the player's name to confirm. Staff accounts cannot be closed here |

Rules kept by the database: an action needs a reason; staff of your rank or above cannot be acted on, nor can you act on yourself; a temporary restriction ends by itself; lifting one is logged with its own reason; staff are never limited by bans, mutes, chat locks or filters. "Suspicious" and "void" are records only: no coins move (correct coins on the Wallets page). A round that is running is never stopped half way: pausing a game lets the current round finish and refuses new bets (rounds last seconds).

**Signing a player out.** Ending a sign-in and refusing new ones changes Supabase's own sign-in tables from the database. If the project does not allow that, the action still works on every request (the bans are checked by the database) and the action's result says the sign-out did not happen. A player who is signed out keeps their current access token until it expires (at most one hour), but every game, reward and chat request is refused by the ban at once.

**On the game site:** removed messages turn into "Message removed by a moderator" for everyone at once; staff messages carry a STAFF badge; a small flag on other players' messages reports them (once per message, at most 20 reports an hour); the pinned message and slow mode or a locked room show above the chat; a warning appears as a popup at the next visit. The refusals have readable texts ("You are muted in chat for now", "Your account is suspended", and so on).

Tested by `tests/admin-control-db.test.ts` (24 database tests), the step B part of `tests/admin-app.test.ts` (10 screen tests) and `tests/chat-moderation.test.ts` (the game site's chat and warning popup).

## Catalogue (step C: `0022_catalogue_editor.sql`, built 2026-11-25)

The **Catalogue** page (`catalogue.view` to look, `catalogue.edit` to change) edits the cases in the database. The server already drew every opening from those tables; now the game site also reads them at start-up (`catalogue_public`, through `src/catalogue-sync.ts`), so a saved change is what players see on their next visit and what every opening uses. If the site cannot reach the database it shows the copy of the cases it was built with.

| Part | What it does |
|---|---|
| Case list | Every case with price, return to the player (average value / price), number of items, openings in the last 7 days, version, and whether a waiting battle uses it. Switched-off cases on request |
| Editor | Name, price, colour, label, picture (its own `public/assets/cases/<id>.webp`, or another case's picture for a new case), order on the page, and the items with their chances in percent (3 decimals; 1% = 1,000 of the 100,000 tickets). Live totals: chances added up, average value, return, items |
| Helpers | "Put the rest on the most likely item" (makes the chances add up to 100%), "Set the price for a 90% return" (the return the generated cases use), item search by name and value range (all 14,411 real items), JSON export and import |
| Checks (also in the database) | Chances add up to exactly 100%; 1 to 60 items, no item twice, only real items; a paid case returns 70% to 98% of its price; a new case's id is 2 to 30 lower-case letters, numbers or dashes and can never change; reward crates (daily, welcome) are never sold, so their price is not checked |
| Versions | Every save is a new version with the full contents, the person and the reason; the first version of every case ("as installed") is recorded when `0022` runs. **Restore** puts an old version back as a new version, so nothing is ever lost. A save based on an older version than the current one is refused, so two people cannot overwrite each other |
| Switching off | Hides the case on the site and the server refuses to open it; nothing is deleted, and it can be switched on again |
| Cases in a waiting battle | Cannot be re-priced or switched off until that battle starts or is cancelled (its refund uses the price); what is inside can still change |

Not built: uploading new case pictures (pick an existing picture, or add a file to `public/assets/cases/` and deploy) and scheduling a case for a later date. Every save, switch and restore is in the audit log.

**Important:** from now on the database holds the cases. Running the generated `0015_real_cases.sql` again (a price refresh with `npm run build:catalogue`) rebuilds every case and would undo edits made here. See [real-catalogue.md](real-catalogue.md).

Tested by `tests/catalogue-editor-db.test.ts` (13 database tests on the real catalogue), the step C part of `tests/admin-app.test.ts` (6 screen tests) and `tests/catalogue-sync.test.ts` (the game site applying the published cases).

## Rewards and announcements (step E, part 1: `0023_rewards_admin.sql`, built 2026-11-25)

| Page | Permission | What it does |
|---|---|---|
| **Rewards** | `rewards.view` to look, `rewards.edit` to change the settings, `promos.manage` for codes | **Settings:** free coins per claim and how often (25 every 10 minutes at the start), the three rakeback shares (0.4% / 0.3% / 0.3% of every stake; at most 5% together), the 7 login-calendar amounts, the daily race prizes (1 to 50 places). A live summary shows what a player can take per hour, per calendar week and per race day. **Cost:** what the faucet, rakeback, calendar, promo codes and race paid today and over 7 days, and the free crates opened. **Promo codes:** create (code, coins, total uses or no limit, end date, note), change, switch off, and see who used a code |
| **Announcements** | `announcements.manage` | Banners (under the top bar until they end; each player can close one) and pop-ups (shown once per player), in three styles, with a start and an optional end; ending one early. They reach open pages within 30 seconds, with the site status the page already asks for |

**How the numbers reach players.** The settings live in one database row; the reward functions (`claim_faucet`, rakeback on every stake, `claim_calendar`, `claim_race_prize`) read it, so a change is paid at once. The game site reads the same row at start-up (`reward_settings_public`, `src/rewards-sync.ts`) for the free-coins button, the Rewards page and the race board; without it (no backend, or before `0023`) the page keeps the same default numbers. The Rewards page no longer lists the demo codes to players on the server wallet.

Rules: every change needs a reason and is logged with the old and new values. A code is 3 to 20 letters, numbers, - or _, saved in capitals, and cannot be renamed. A code that is off, expired or used up answers exactly like a wrong code (and counts toward the 10-wrong-tries limit of `0020`).

Tested by `tests/rewards-admin-db.test.ts` (11 database tests: the settings change what the faucet, rakeback, calendar and race pay; codes; announcements in the site status), `tests/rewards-announcements.test.ts` (the game site applying the settings and showing banners and pop-ups) and the step E part of `tests/admin-app.test.ts`.

## Events: races, coin rain, giveaways (step E, part 2: `0024_events.sql`, built 2026-11-25)

The **Events** page (`rewards.view` to look) has three tabs. Coins paid here appear in the ledger as `race`, `rain` or `giveaway` and on the Rewards page's cost cards.

| Tab | Permission to act | How it works |
|---|---|---|
| **Races** | `races.manage` | A name, a start and an end (at most 31 days), a prize table (1 to 50 places) and the games that count (none ticked = every game). Players rank by the coins they wager in those games inside the window, from the bets the database records; ties go to the earlier account id so the order never changes. When a race has ended, **Pay prizes** pays each ranked player with a prize once and records it. A race can be cancelled until it is paid. The game site shows running, upcoming and recently ended races under the daily race, with the player's own place |
| **Coin rain** | `rain.manage` | A pot (1 to 100,000), a join time (30 seconds to 10 minutes) and an optional minimum level. One rain at a time; it is announced in the chat in your name. Signed-in players join from the chat (the bar shows the pot, the seconds left and how many joined). When the time is up the pot is split equally between everyone who joined (rounded down to the cent) and paid at once; the chat tells each player what they got. A running rain can be cancelled (nobody is paid). For signed-in players this replaces the old simulated rain |
| **Giveaways** | `giveaways.manage` | A title, a prize per winner, 1 to 100 winners, an optional minimum level, and when entries open and close. When it is created a secret seed is drawn and only its SHA-256 fingerprint is published. Players enter once each on the Rewards page (each entry gets a number in order). When entries have closed, **Draw** picks the entries with the lowest SHA-256 of `seed:entry number`, pays each winner and reveals the seed. On the game site **Check the draw** recomputes it in the browser from the seed and the list of entries |

Everything is checked by the database (dates, amounts, levels, one entry per player, paying once) and every staff action is in the audit log. Banned players (site ban) cannot join a rain or enter a giveaway.

Tested by `tests/events-db.test.ts` (13 database tests, including an independent re-check of a draw with Node's own SHA-256), `tests/events-client.test.ts` (the draw check, the race board, the rain bar in the chat) and the step E part of `tests/admin-app.test.ts`.

## Game settings and house bots (step E, part 3: `0025_game_settings.sql`, built 2026-11-25)

The **Game settings** page (`config.view` to look, `config.edit` to change). The starting values are exactly what the games did before, so running `0025` changes nothing until something is saved.

| Setting | Start | Range | Where it acts |
|---|---|---|---|
| Smallest and largest stake per game | 0.01 and 50,000 | 0.01 to 50,000 | The database refuses a stake outside it ("below the smallest" / "above the largest"), on top of the player's own limits and the verification caps. One action is a bet, a drop, an upgrade, a case opening (price × number), or the cost of joining a battle |
| Crash betting window | 7 seconds | 5 to 20 | New rounds take bets this long; the Crash page reads the same value for its timer |
| Double betting window | 12 seconds | 8 to 30 | The same for Double. The 5.2-second roll and the pauses between rounds stay fixed (the animation is built around them) |
| Waiting lobby expiry | 30 minutes | 5 to 120 | A battle or coinflip nobody started is cancelled and every stake refunded after this |
| Open lobbies per player | 3 battles, 5 coinflips | 1 to 10, 1 to 20 | Creating one more is refused |
| House bots | on for battles and coinflip | on / off each | With bots off the database refuses a bot and the page hides "Call bot" in live games: players wait for real opponents |
| Bot names | the 20 built-in names | 3 to 100 names | The database accepts only these names for bots, and the page picks bots from them. A **new** name may not be a real player's name, so a bot never passes for a player |
| Simulated activity | on | on / off | Off: the "live drops" ticker and the bet feed show only what real players do |

**Not a setting, on purpose: the house edge.** The page lists it for information (Crash 3%, Double about 6.7%, Upgrade 5%, Plinko and Mines 3%, case returns per case on the Catalogue page; Coinflip 3% (the winner gets 1.94× the stake); battles return what the cases return, since the pot is the value of the items pulled. Corrected 2026-11-25: the first version of this page said coinflip and battles had no edge). It is part of the game maths that the fairness pages let players check, so changing it is a code change with its own review.

How it is built: the stake check lives in `wallet_gate` (every stake passes it); `site_guard` now also remembers which game the request is for. The lobby caps and the bot checks are small edits to the stored live-game functions, each made only if its anchor is found exactly once. Tested by `tests/game-settings-db.test.ts` (8 database tests), `tests/game-settings.test.ts` (the page applying the settings) and the step E part of `tests/admin-app.test.ts`.

## Compliance (step F, part 1: `0026_compliance.sql`, built 2026-11-25)

The **Compliance** page (`compliance.view`) has two tabs.

| Tab | What it shows | What staff can do |
|---|---|---|
| **Verification requests** | Players asking for a higher verification level (with their note, current level, how much they wagered, active restrictions), and decided requests | Approve or decline with a reason the player sees (`compliance.review`); set a player's level directly, up or down, for example to correct a mistake |
| **Responsible play** (`rg.view`) | Who is self-excluded and until when, who is on a break, loosened limits waiting their 24 hours, the 20 biggest net losses over 7 days, the 20 busiest players today (with estimated play time) | With `rg.apply`: start or extend a break (hours) or a self-exclusion (days), and tighten any of the six limits. **Nothing here can shorten a break, end an exclusion or loosen a limit**; tightening a limit also cancels a loosening the player was waiting for |

**Why verification needed this.** The database's verification level sets the largest stake (10,000 / 25,000 / 50,000) and could only be changed by a trusted service, so in practice it never changed; the levels players reached in Account, Verification were a browser-only demonstration. Now a player with a cloud account asks for the next level in Account, Verification (one request at a time, which they can withdraw), and staff decide. This demo collects no documents: it is a manual staff decision, and the player's page says so.

Tested by `tests/compliance-db.test.ts` (8 database tests, including that an approved level really lets a bigger stake through), `tests/verification-server.test.ts` (the player's card) and the step F part of `tests/admin-app.test.ts`.

## Fairness and Economy (step F, part 2: `0027_fairness_economy.sql`, built 2026-11-25)

Two read-only pages: nothing on them changes a balance, a game or a setting.

| Page | Permission | What it does |
|---|---|---|
| **Fairness** | `fairness.view` to see, `fairness.run` to run | Re-checks a window of 1 to 30 days. Every finished Crash and Double round and every finished coinflip: the revealed seed must match the SHA-256 fingerprint published before the game **and** give exactly the recorded result (recomputed with the same formulas as the games). Every started battle and every revealed personal seed pair: the seed must match its fingerprint (a battle's pulls are re-checked one by one on the game's Fairness page). Each run is stored with who ran it; anything that does not match is listed. Shared rounds are kept for 3 days, so older ones cannot be checked |
| **Economy** | `economy.view` | For 7, 30 or 90 days: coins in wallets now (with the median and the 10 biggest balances), items held and their value, free coins given (faucet, rewards, events, bonuses) and staff adjustments, the games' net, a day-by-day chart (coins added against coins the games took), every kind of coin movement, the biggest wins, and **each game against its maths**: staked, paid back, what the house took, the share returned, and the share the game's rules give on average (Crash 97%, Double 93.3%, Upgrade 95%, Plinko, Mines and Coinflip 97%; Cases and Battles from the cases actually played) |

Tested by `tests/fairness-economy-db.test.ts` (on the real catalogue: honest data checks out; a changed result, a flipped coinflip and a changed seed fingerprint are each caught; the economy numbers and expected returns) and the step F part of `tests/admin-app.test.ts`.

## Developer tools (step G, part 3: `0031_dev_tools.sql`, built 2026-12-01)

One page, **Developer tools**, needing `dev.tools` (the Owner by default; Admins do not hold it). Nothing on it lets staff act as a player or bend a game on the live site.

| Tool | What it does |
|---|---|
| **View as player** | A read-only picture of one account: balance, limits and verification, waiting limit changes, rewards, items, the last bets, seed **fingerprints** (an unrevealed seed is never shown), account flags, feature flags on for them, open games, and whether they must accept new terms. Never their login. Each look is audited (`dev.view_as`) |
| **Feature flags** | Switch a piece of the game site on for nobody, staff, named players (by name) or everyone. The game site loads them at start-up and after sign-in or sign-out (`src/flags.ts`: `flag('name')`). Saving and deleting need a reason and are audited (`dev.flag`, `dev.flag_delete`) |
| **Seed calculator** | What a seed gives in Crash, Double and Coinflip (seed and round id) and in Cases and Plinko (server seed, client seed, nonce), with the database's own formulas. Tested against real recorded rounds and bets |
| **Game simulator** | Up to 20,000 rounds with fresh random seeds through the database's formulas (no coins move): the return per coin with its standard error, next to the maths (Crash at a chosen cash-out, each Double lane, Plinko by risk, any case) |
| **Move a round forward** | Moves the current Crash or Double round ahead in time. **Only in a test project**: the database is marked "production" and only the SQL editor can change that (`update public.dev_settings set environment = 'test';`, never on the live project). Audited (`dev.round_skip`) |
| **Test accounts** | Not a tool: make them by signing up. The database deliberately holds no key that could create logins |

**The migration list is now a table.** `system_migration_probes` holds one row per migration (what it created, so the System page can recognise it). **Every new migration inserts its own row** (see `0031`); `tests/system-db.test.ts` fails if a migration file has no row. The current `0030` creates the table too (the file was changed after it ran, so that running it again after `0031` keeps the whole list); a database that ran the earlier `0030` gets the table from `0031`.

Tested by `tests/dev-tools-db.test.ts` (the upgrade from the earlier 0030, permissions, flags by audience and their audit, view-as without unrevealed seeds, the calculator matching real Crash, Coinflip, Cases and Plinko results, the simulator near the maths, time travel refused in production and allowed in a test project, a second run), `tests/flags.test.ts` and the step G part 3 part of `tests/admin-app.test.ts`.

## System (step G, part 2: `0030_system.sql`, built 2026-12-01)

| Page | Permission | What it does |
|---|---|---|
| **System** | `system.view`; running the check and clearing error reports need `system.manage` | Database size, connections, live subscriptions, **which migrations this database has** (each recognised by something it created; a test makes sure every file in `supabase/migrations/` is on the list, so **a new migration must insert its row into `system_migration_probes`**, see step G part 3), the biggest tables, the latest Crash and Double rounds, the operator alerts' state. **Health check:** every migration present, every open account's balance equal to its last ledger entry, no lobby waiting over 2 hours (Crash and Double rounds are not counted since `0032`: they only move on while someone has the game open), alerts delivering (from the delivery log when readable), the error rate; each run is stored with who ran it and audited (`system.health_check`). **Error reports** from the game site for the last 7 days, grouped; clearing them needs a reason and is audited. Backups, Edge Function logs and deployments stay in the Supabase and Vercel dashboards |

**Error reports** (`src/error-report.ts`): when the game site hits an error in its own scripts (or a promise fails unhandled), it sends the message, the script file and line, the page section (without anything after "?"), the browser family and whether someone was signed in: no account and no IP address. The database removes e-mail addresses, ids and long numbers from the message, stores at most 60 a minute and deletes them after 30 days; each page load sends at most 5 different errors and ignores browser-extension noise. The Privacy Policy (sections 4 and 8) says so; the company's "last updated" date stays 2026-12-01.

Tested by `tests/system-db.test.ts` (every migration file is listed, a missing one shows, sizes and grouping, the health check passing on honest data and catching a balance that does not match the ledger and a stuck lobby, scrubbing and limits of error reports, permissions and audit rows, a second run), `tests/error-report.test.ts` and the step G part 2 part of `tests/admin-app.test.ts`.

## Legal pages, terms versions and privacy requests (step G, part 1: `0029_legal.sql`, built 2026-12-01)

| Page | Permission | What it does |
|---|---|---|
| **Legal** | `legal.edit` | **Terms version:** the version in force, who accepted which (open accounts), and publishing a new one with a reason. New sign-ups always record the version in force (the database sets it, whatever the page sent). With "must accept again" ticked, the game site asks every player who accepted an older version after they sign in, and the wallet refuses their stakes (`terms_outdated`) until they accept; cashing out, leaving games and claims stay open. **Pages:** pick one of the ten legal and information pages, edit its title, introduction and text in a simple format (`## heading`, blank line between paragraphs, `- ` for list items; `{terms_version}` shows the version in force) with a live preview, and publish it with a note. The game site shows the newest published text from the next page load (pages never published keep the text in the code, `src/legal-docs.ts`). Every version is kept: load an older one into the editor and publish it again, or go back to the built-in text. Each publish is in the audit log (`legal.publish`, `legal.terms`) |
| **Privacy requests** | `privacy.requests` | What players asked staff about their data from Account > Cloud Account ("Ask staff about your data": a copy or questions, a correction, deletion help, restricting or objecting to a use, something else; one open request per kind, at most 5 a day). Downloading and deleting stay self-service there. Staff answer or decline each with a text the player sees on the same card; each decision is in the audit log (`privacy.decide`). A player's data download includes their requests |

The Privacy Policy (section 9) and the Contact page now point to the request card; the company's "last updated" date is 2026-12-01. Tested by `tests/legal-db.test.ts` (permissions, version rules, re-acceptance and the stake block, the sign-up version, publishing, history and going back, malformed texts refused, the request flow, the data download, a second run), `tests/legal-sync.test.ts` (published pages replace the built-in text, a malformed one is ignored, the version placeholder, the accept prompt, the request card), `tests/legal-format.test.ts` (every built-in page survives the editor format) and the step G part 1 part of `tests/admin-app.test.ts`.

## Risk and Analytics (step F, part 3: `0028_risk_analytics.sql`, built 2026-11-25)

Both pages only read. The owner's choice for the account-sharing check (2026-11-25): **fingerprints, kept 90 days**.

**What is collected, and how.** Once per visit, while a player is signed in to a cloud account, the game site (`src/risk.ts`) sends `track_visit` a random device marker it keeps in local storage (`vaultrush.device`, a random UUID; nothing about the device is read to make it). The database reads the connection's IP address from the request headers (`cf-connecting-ip`, else the first `x-forwarded-for`, else `x-real-ip`; an IPv6 address is cut to its /64 network first) and stores, in `risk_seen`, only an HMAC-SHA256 of each value with a secret salt (`risk_salt`) that no client can read. The IP address and the marker themselves are never stored. Each row keeps first seen, last seen and a visit count (at most one count per 10 minutes, at most 20 codes per kind and player). Rows are deleted 90 days after they were last seen, and all of a player's rows the moment their account is deleted (a trigger on `profiles.deleted_at`). The player's own data download includes them (hashes only). The Privacy Policy (sections 3, 4, 5 and 8) and the Cookie and Storage Policy say exactly this, and were changed in the same commit, before collection starts.

| Page | Permission | What it does |
|---|---|---|
| **Risk** | `risk.view`; who shares a device or connection needs `risk.manage` | For 1 to 90 days: **reward farming** (at least 5 free coins from the faucet, rewards, events, codes or crates and less staked than taken), **coinflip pairs** that met 5 or more times (with the net between them, a sign of coins being passed), **unusual returns** (at least 30 bets and 100 coins staked, paid back 1.5× or more), **names that look like staff** (a word such as admin, support, official, or a staff name once look-alike characters are folded), and how many devices and connections 2 or more accounts share. With `risk.manage`, "Show who shares them" lists each shared device or connection with its accounts (optionally only the groups one player is in); nothing personal loads until asked, and **every look is written to the audit log** (`risk.view_shared`) |
| **Analytics** | `analytics.view`; the CSV needs `analytics.export` | For 7, 30 or 90 days (UTC days): active players (did something themselves: a bet, a claim, a sale; automatic payouts do not count), sign-ups, first bets, conversion to a first bet, **retention on days 1, 7 and 30** (of those who signed up in the last 90 days, at least N days ago, the share active again N or more days later), games by distinct players, battle fill (started against cancelled, share of bot seats), coinflips against players and bots. Only from bets and the coin ledger: no page-view tracking. The CSV comes from its own call, which is audited (`analytics.export`) |

Tested by `tests/risk-analytics-db.test.ts` (hashes only, never the raw values, the salt hidden, IPv6 /64, junk ignored, the 10-minute and 20-code caps, the 90-day purge, erasure on account deletion, the data download; each signal; the permission split and the audit rows; the analytics figures and retention; a second run keeps the salt), `tests/risk.test.ts` (the marker and the once-per-visit call) and the step F part 3 part of `tests/admin-app.test.ts`.

## How the sign-in works

1. **Steam.** The same Steam account you use on the game, through the existing `steam-login` Edge Function.
2. **Authenticator.** The Supabase session must be "aal2" (two-factor completed). First time: the page shows a QR code to scan. After that: a 6-digit code.
3. **Admin password.** Stored only as a bcrypt hash. At least 14 characters, at least 3 of lower/upper/digit/symbol, nothing obvious, not your name. Five wrong tries lock the admin sign-in for 15 minutes (the counter is saved because a wrong password is *returned*, not raised). Changing it needs the current one and signs you out.

Steps 2 and 3 are re-checked on **every** admin call in the database (`admin_guard()`). The unlocked session ends after **30 idle minutes**, or when you press **Lock now**. A role removed from someone also ends their session at once.

## Rules that are enforced in the database

- Roles are only given by a function that checks rank: never to yourself, never above your own rank, never the Owner role (that is **SQL only**, see below).
- Every change needs a **reason** (at least 3 characters), stored in the log.
- Revealing an e-mail address (`players.view_email`) needs a reason, is logged, and the address itself is never written to the log. **Moderators do not hold this permission by default**; the Owner can switch it on or off for any role from the Permissions page.
- The explorer runs one statement, 5 seconds at most, up to 1,000 rows, inside a read-only transaction. Writes, data-changing CTEs, several statements and functions that write are all refused. It sees everything including secret seeds, so do not play on the account you use to look.

## One-time setup (you do this)

**Status (2026-11-21):** the SQL in step 1 is run. That the Owner role has been created (step 2) and that `http://localhost:5174` is allowed for sign-in (step 3) is **not confirmed**; the admin site has not been deployed and runs only on the owner's PC. See [setup-status.md](setup-status.md).

1. **Run the SQL** in the Supabase SQL editor, in order: `0004_claims_bots_caps.sql`, `0005_rounds.sql`, `0006_admin.sql`, then `0007_site_controls.sql` (all run). For the Wallets page also the server wallet (`0008` to `0013`, run) and, newer, `0018_server_limits.sql` then `0019_admin_wallet.sql` (run by the owner on 2026-11-21). For step B (Dashboard, Players, Chat, Live rooms, Rounds): `0021_admin_control.sql` (after `0020`; run by the owner on 2026-11-25). For step C (Catalogue): `0022_catalogue_editor.sql` (after `0021`; run by the owner on 2026-11-25). For step E part 1 (Rewards, Announcements): `0023_rewards_admin.sql` (after `0022`; run by the owner on 2026-11-25). For step E part 2 (Events): `0024_events.sql` (after `0023`; run by the owner on 2026-11-25). For step E part 3 (Game settings): `0025_game_settings.sql` (after `0024`; run by the owner on 2026-11-25, on the second try). For step F part 1 (Compliance): `0026_compliance.sql` (after `0025`; run by the owner on 2026-11-25). For step F part 2 (Fairness, Economy): `0027_fairness_economy.sql` (after `0026`; run by the owner on 2026-11-25). For step F part 3 (Risk, Analytics): `0028_risk_analytics.sql` (after `0027`; run by the owner on 2026-12-01). For step G part 1 (Legal, Privacy requests): `0029_legal.sql` (after `0028`; run by the owner on 2026-12-01). For step G part 2 (System): `0030_system.sql` (after `0029`; run by the owner on 2026-12-01). For step G part 3 (Developer tools): `0031_dev_tools.sql` (after `0030`; run by the owner on 2026-12-01). Then `0032_health_rounds.sql` (after `0031`; run by the owner on 2026-12-01): the health check stops counting idle rounds as stuck. Then `0033_public_live.sql` (after `0032`; run by the owner on 2026-12-01; game site only): visitors who are not signed in watch the real rounds, chat and lobbies.
2. **Make yourself the Owner.** Replace `YOUR_DISPLAY_NAME` with your player name and run only this statement:
   ```sql
   insert into public.admin_roles (user_id, role, granted_by)
   select id, 'owner', id from public.profiles where lower(display_name) = lower('YOUR_DISPLAY_NAME');
   ```
   Nobody can become Owner any other way, so nobody can promote themselves.
3. **Allow the admin address for Steam sign-in.** For local use the address is `http://localhost:5174`. In the Supabase dashboard: Authentication > URL Configuration > Redirect URLs: add `http://localhost:5174/**`. Then add it to the Steam function's allow-list and redeploy it (keep the addresses already in the list). The exact commands are in the private deploy notes, not in the repository.
4. **Run it locally:** `npm run dev:admin`, then open http://localhost:5174.

## Running and building

| Command | Use |
|---|---|
| `npm run dev:admin` | Admin site at http://localhost:5174 (reads the same `.env`) |
| `npm run build:admin` | Builds to `dist-admin/` (about 32 KB of its own code plus the shared database client) |

## Deploying it as its own site

**Status: not deployed.** The configuration is ready and tested; nothing has been created in Vercel and nothing has been changed in Supabase. Deploying creates a new project in your Vercel account and a public address, and changes where Steam sign-in may return to, so it waits for your go-ahead.

`vercel.admin.json` (a second Vercel project on this same repository) holds the build (`npm run build:admin` into `dist-admin`) and the **security headers**: no framing (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), no referrer, no search indexing, scripts only from the site itself (no inline script, no eval, no other host), connections only to itself and `*.supabase.co`, no camera, microphone or location, and the page itself never cached. `tests/admin-deploy.test.ts` checks the file and that the admin code holds no service key. The headers were also tried in a real browser against the built site: the admin page loads and reaches the database, while a connection to another host and an inline script are blocked.

| # | Who | What |
|---|---|---|
| 1 | You | Done (2026-11-21): `0015` re-run, `0017`, `0018` and `0019` were run in the Supabase SQL editor |
| 2 | You | Done (confirmed 2026-11-25): your account holds the Owner role |
| 3 | You | Done (confirmed 2026-11-25): **TOTP** is enabled under Authentication, Multi-factor (step 2 of the sign-in needs it) |
| 4 | Me | Done (2026-11-25): created the second Vercel project (a name you choose), give it the same three public variables as the game site (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_STEAM_LOGIN`; no secret is involved), export the branch into a clean folder, copy `vercel.admin.json` over `vercel.json` there, link the folder to the new project and deploy it to production |
| 5 | You | Supabase, Authentication, URL Configuration, Redirect URLs: add the new address followed by `/**` |
| 6 | Me | Done (2026-11-25): the new address was added to the Steam function's allow-list (`SITE_URLS`, the three addresses already there kept). Checked: the function now returns to the admin address and still refuses unknown ones |
| 7 | You | Open the admin address, sign in with Steam, scan the QR code with an authenticator app, set the admin password. You are in |

The address is public but shows only a Steam sign-in; everything behind it is checked again by the database on every call (staff role, two-factor session, unlocked admin session, permission). A custom domain is optional and can be added later.

## Files

| File | Role |
|---|---|
| `supabase/migrations/0006_admin.sql` | Tables, permissions, sign-in chain, audit log, role and permission functions, e-mail reveal, explorer |
| `supabase/migrations/0007_site_controls.sql` | The settings row, the guards, the status function the game site reads, the five admin switch functions |
| `supabase/migrations/0019_admin_wallet.sql` | The Wallets page's functions: totals, search, overview, ledger, bets, the audited adjustment |
| `supabase/migrations/0027_fairness_economy.sql` | Step F part 2: the fairness check and its stored runs, the economy figures (read-only) |
| `supabase/migrations/0026_compliance.sql` | Step F part 1: verification requests and staff decisions, the responsible-play overview, tools that only make things safer |
| `supabase/migrations/0025_game_settings.sql` | Step E part 3: stake limits per game (in `wallet_gate`), betting windows, lobby expiry and caps, house bots and their names, simulated activity |
| `supabase/migrations/0024_events.sql` | Step E part 2: races and their payouts, coin rain and its joins, giveaways with a committed seed, entries and winners |
| `supabase/migrations/0023_rewards_admin.sql` | Step E part 1: the reward settings row and the reward functions that read it, promo-code management, announcements (also in `site_status`) |
| `supabase/migrations/0022_catalogue_editor.sql` | Step C: case versions and history, the published catalogue the game reads, the editor functions and their checks |
| `supabase/migrations/0021_admin_control.sql` | Step B: notes, tags, account restrictions (and the guard and chat rules that enforce them), chat moderation and reports, live-room and round tools, the dashboard |
| `vercel.admin.json` | The admin site's own Vercel project: build and security headers |
| `src/site.ts` | Game-site side: notice bar, maintenance and country screens, paused-game panel, status polling |
| `admin/index.html`, `admin/main.ts`, `vite.admin.config.ts` | The separate site's page and build |
| `src/admin/app.ts` | The sign-in state machine and the panel shell |
| `src/admin/pages.ts` | Overview, Site controls, Wallets, Staff and roles, Permissions, Audit log, Data explorer, and the menu order |
| `src/admin/pages-dev.ts` | Step G part 3: the Developer tools page |
| `src/admin/pages-system.ts` | Step G part 2: the System page |
| `src/admin/pages-legal.ts` | Step G part 1: the Legal page (terms version, page editor) and the Privacy requests page |
| `src/admin/pages-risk.ts` | Step F part 3: the Risk and Analytics pages |
| `src/admin/pages-insight.ts` | Step F part 2: the Fairness and Economy pages |
| `src/admin/pages-compliance.ts` | Step F part 1: the Compliance page |
| `src/verification-server.ts` (in Account, Verification) | Game-site side of step F part 1: the verified level and the request for the next one |
| `src/admin/pages-config.ts` | Step E part 3: the Game settings page |
| `src/game-settings.ts` (used by Crash, Double, the feed, battles and coinflip) | Game-site side of step E part 3 |
| `src/admin/pages-events.ts` | Step E part 2: the Events page (races, coin rain, giveaways) |
| `src/events.ts`, special races in `src/views/leaderboard.ts`, rain in `src/chat.ts`, giveaways in `src/views/rewards.ts` | Game-site side of step E part 2 |
| `src/admin/pages-rewards.ts` | Step E part 1: the Rewards and Announcements pages |
| `src/rewards-sync.ts`, `applyRewardSettings()` in `src/state.ts`, announcements in `src/site.ts` | Game-site side of step E part 1 |
| `src/admin/pages-catalogue.ts` | Step C: the Catalogue page and editor |
| `src/catalogue-sync.ts`, `applyCatalogue()` in `src/data.ts` | Game-site side of step C: load the published cases at start-up and swap them in |
| `src/admin/pages-control.ts` | Step B: Dashboard, Players (with the account actions), Chat, Live rooms, Rounds |
| `src/notices.ts`, `src/chat.ts`, `src/live.ts` | Game-site side of step B: the warning popup, removed and staff messages, reports, the pinned message |
| `src/admin/api.ts` | The one interface to the outside world (real calls here, a fake in tests) |
| `tests/admin-db.test.ts` | 26 database tests (sign-in chain, lockout, hierarchy, switches, audit immutability, explorer) |
| `tests/admin-app.test.ts` | 57 screen tests against a fake API (including the Site controls, Wallets and step B pages) |
| `tests/admin-control-db.test.ts` | 24 database tests of step B: who may do what, every account action and its effect on the player, chat rules, reports, rooms, rounds, running the file twice |
| `tests/chat-moderation.test.ts` | The game site's chat with moderation and the warning popup |
| `tests/admin-wallet-db.test.ts` | 15 database tests: who may look and change, each viewer, paging, credit and debit, refusals, repeats |
| `tests/admin-deploy.test.ts` | 6 tests: the deployment config, its security headers, and that the admin code holds no service key |
| `tests/site-db.test.ts` | 27 database tests: who may change what, every guarded entry point, staff exempt, leaving never blocked, sign-ups, countries, no country or IP stored |
| `tests/site-client.test.ts` | 18 tests of the game page's behaviour (banner, grace minute, overlay, paused games, polling, failed checks) |

## Not built yet

Nothing: steps A to G are all built. Left out on purpose: creating test accounts from the admin site (needs a login key the database does not hold), the support inbox (skipped by the owner), and the AML monitoring stays a browser-only demonstration. The AML monitoring stays a browser-only demonstration. **IP addresses and a device marker** (your decision 9) are kept only as salted one-way codes for 90 days (step F part 3); the Privacy and Cookie pages were updated in the same change. Notifications stay in-app only. Support inbox is skipped.

## Alerts to the owner

If the operator alerts are on (`0016_ops_events.sql`, see [n8n.md](n8n.md)), every row written to the audit log (a wallet adjustment included) also sends an "admin action" alert (what, who, their role, the target and the reason; never the before and after values), and switching maintenance mode on or off sends a "maintenance" alert, whether it was done from the Site controls page or by SQL. Nothing is sent until the owner switches the alerts on.
