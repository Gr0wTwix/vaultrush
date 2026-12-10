# The server wallet

From this change on, **coins and items live in the database, not in the browser**, for every game. The page asks, the database decides, the answer comes back with the new balance. Nothing in the browser can add a coin or an item: editing the page or its storage only changes a copy that the next sync puts right.

It is for **play money**. No deposits or withdrawals exist. The design keeps real money possible later (one ledger, one place that moves coins), but that needs a legal review first.

## What moved to the server

| Area | What the database now does |
|---|---|
| **Wallet** | One balance per player (`wallets.balance`, never below 0), a ledger row for every movement (`ledger`, with `balance_after`), items in `inventory`. New accounts start with **0 coins**. |
| **Cases** | Opens 1 to 10 cases: checks the site switch and the responsible-play gate, takes the price, draws each ticket from the player's secret seed, puts the items in the inventory. |
| **Upgrade** | Checks the staked items are yours (at most 4), takes them and any coins, draws the roll, gives the target on a win. Chance = 95% x stake / target, at most 80%. |
| **Plinko** | Takes the stake, draws the ball's path (one float per row), pays the multiplier. The multiplier tables are computed in SQL and equal `plinkoTable()` in the browser. |
| **Mines** | Starts a game (bombs drawn from the seed and kept secret), reveals one tile per call, cashes out at the server multiplier. One game at a time; a reload or another device resumes it; a game left a day is settled for the player. While a game is open its secret seed cannot be rotated (`rotate_seed` answers "finish your current game first", since `0038`): the seed would show where the mines are. |
| **Coinflip** | Stake when created or joined, the winner is paid 1.94x the stake the moment the second player (or a house bot) is in. |
| **Battles** | Cost of all cases at create and join. When the last seat fills, the database draws every pull from the battle's seed, decides the winners (all seven modes, solo and team formats) and pays them the pot, the total value pulled by everyone. Bots play for the house. |
| **Crash and Double** | Stake at the bet, cash-outs paid at once (server clock), auto cash-outs and winning lanes paid when the round ends. A Crash bet with an automatic cash-out never leaves above it: once the multiplier has reached it, a cash-out pays the automatic multiplier on the whole bet (since `0038`). |
| **Rewards** | The free-coins faucet (25 every 10 minutes), rakeback (0.4% instant, 0.3% daily, 0.3% weekly of every stake), the login calendar, promo codes (table `promo_codes`), the welcome / daily / level crates, and the daily race prize for yesterday's top 10. The amounts are the starting values: since `0023` they are reward settings the owner changes on the admin site's Rewards page. |
| **Selling** | Items sell for their catalogue value; the database checks they are yours and not sold already. |
| **History and race** | Every finished game writes a row to `bets` (amount, payout, result), so the account history, the XP, the daily race and the weekly race board (`0040`) all come from one place. A stake that is refunded never becomes a row there, so it counts in neither race. |

Leaving never traps coins: cancelling a coinflip, leaving a battle that has not started (the creator cancels it for everyone), cancelling a crash bet before the round, and cancelling a mines game before the first tile all refund the stake. A lobby left waiting for 30 minutes (the admin site's Game settings can change this since `0025`) is closed and refunded.

A refund gives back more than the coins (since `0038`): it also takes back what the stake had earned, the wagered total (the level comes from it) and its rakeback, so staking and cancelling changes nothing. Rakeback that was already claimed for a stake that is refunded afterwards is owed: the pool goes below zero, the page shows it as nothing to claim, and later stakes fill it up first. All refunds go through `wallet_credit(..., 'refund')`, which does this in one place.

## How a game works inside the database

Every game function runs in **one transaction**: site switch (`site_guard`), responsible-play gate (`wallet_gate`: age, self-exclusion, cool-off, maximum bet, verification-tier cap 10,000 / 25,000 / 50,000 (since `0017`; it was 1,000 / 2,500 / 5,000), the daily wager limit, the daily, weekly and monthly loss limits and the play-time limit (since `0018`, see [compliance.md](compliance.md))), draw the result from the secret seed (`fair_draw`), write the bet, move the coins and items. If anything fails, everything is undone: a stake is never taken without a result and a result is never given without a stake. Players have no write access to any money table; the helper functions (`wallet_debit`, `wallet_credit`, `inventory_add`, `bet_record`, `fair_draw`) cannot be called by clients at all.

Every upgrade passes the gate with its whole stake, items plus coins, also when no coins are staked, and the older instant Crash bet (`place_bet`) calls the same gate instead of its own copy (both since `0038`).

Provable fairness is unchanged in principle: the seed's hash is committed first, `rotate_seed` reveals it (not while a Mines game drawn from it is open), and each result is `HMAC-SHA256(serverSeed, "clientSeed:nonce:round")`. The Account window's **Cloud account** tab lists the latest bets of every game and re-checks the ones made from the player's own seed (Cases, Upgrade, Plinko, Mines, the Crash demo) with the same code as the Fairness page. Battles, Coinflip, Crash and Double rounds use the game's own seed, shown on that game.

## How the page uses it

| File | Role |
|---|---|
| `src/wallet.ts` | Switches the server wallet on (`wallet_ready()`), loads the snapshot (`wallet_me`), keeps it fresh (realtime on `wallets` and `inventory`, a 20-second poll, on tab focus), wraps every call that moves coins or items. |
| `src/state.ts` | While the server wallet is on, `credit`, `grant`, `addItems` and `removeItems` change **nothing**, and `debit` only refuses what cannot be afforded. This is the safety net: even a forgotten code path cannot mint. |
| `src/battle-math.ts` | The winner rules of every battle mode, shared by the page and the tests; `battle_outcome` in SQL is a port of it and the tests compare the two on real draws. |
| `src/server-bets.ts` | Maps a bet the database made to the browser verifier's inputs. |

**Revealing a payout at the right moment.** When a result is known before its animation ends (a plinko ball, a coinflip, a battle), the shown balance leaves the payout out until the animation is over: `holdPayout` / `freezeBalance`, released by `credit()` or when the reels stop. A hold that is never released ends by itself after two minutes.

The page uses the wallet as soon as migrations `0008` to `0013` are applied.

**Fallback.** The page uses the server wallet only when `wallet_ready()` answers true, which migration 0012 creates last. Browser-only accounts and a database that has not been migrated keep the old browser-side behaviour.

## Setting it up (you do this)

Run these in the Supabase SQL editor, in order, after 0007 (each is one paste):

1. `0008_wallet.sql` (wallet, inventory, catalogue tables, money helpers; new accounts start at 0)
2. `0009_catalogue.sql` (the cases and items; **generated**, see below)
3. `0010_solo_games.sql` (Cases, Upgrade, Plinko, Mines)
4. `0011_live_wallet.sql` (Coinflip, Battles, Crash, Double use the wallet). It **closes every game that was waiting or running** and deletes undecided round bets, **without refunds**: their stakes were in browsers, not in the database.
5. `0012_rewards.sql` (rewards, race, and the switch)
6. `0013_crash_pace.sql` (a slower Crash: 2x after 8.7 s instead of 5.8 s; deploy the site right after, the page and the database must share the pace)
7. `0014_real_items_1.sql` ... `0014_real_items_5.sql`, then `0015_real_cases.sql` (the real Counter-Strike 2 items and the new cases; old inventory items are swapped for the closest real item; see [real-catalogue.md](real-catalogue.md))
8. `0017_bet_caps.sql` (verification is only needed above 10,000 coins: the stake caps become 10,000 / 25,000 / 50,000, and the live games' hard 5,000 limit becomes 50,000; run it together with the site deploy, the page uses the same numbers)
9. `0018_server_limits.sql` (every responsible-play limit, cool-off and self-exclusion is enforced by the database; run it together with the site deploy, the Responsible Play window talks to it; see [compliance.md](compliance.md))
10. `0019_admin_wallet.sql` (the admin site's Wallets page: wallet, ledger and bets viewers and the owner's coin adjustments; needs 0006, 0008 and 0018)

Then redeploy the game site. Existing browser coins are **not** migrated (your decision). Existing cloud accounts keep the server balance they had (100 from sign-up); new accounts start at 0 and earn from the faucet, crates, rewards and promo codes. To change a balance, use the **Wallets** page of the admin site (it asks for a reason, writes the audit log and a ledger row, and cannot take a balance below zero; see [admin-site.md](admin-site.md)), or SQL as below.

### Giving coins to an account by SQL (the admin site's Wallets page does the same with a reason and an audit entry)

If the operator alerts are switched on ([n8n.md](n8n.md)), adding coins this way sends a "coins added by hand" alert to your chat channel (a positive `adjustment` ledger line triggers it; big wins are reported the same way from the `bets` table).

Players cannot change a balance; the owner can, in the Supabase SQL editor (it runs with full rights). Replace `YOUR_NAME` with the player's name on the site (not case sensitive). Both statements write an `adjustment` line to the ledger, so the ledger still adds up to the wallet. They are tested in `tests/wallet-db.test.ts`.

Add an amount:

```sql
with me as (select id from public.profiles where lower(display_name) = lower('YOUR_NAME')),
  upd as (update public.wallets w set balance = w.balance + 100000, updated_at = now() from me where w.user_id = me.id returning w.user_id, w.balance)
insert into public.ledger (user_id, kind, amount, balance_after) select user_id, 'adjustment', 100000, balance from upd;
```

Set an exact balance:

```sql
with me as (select id from public.profiles where lower(display_name) = lower('YOUR_NAME')),
  cur as (select w.user_id, w.balance from public.wallets w join me on me.id = w.user_id),
  upd as (update public.wallets w set balance = 5000, updated_at = now() from cur where w.user_id = cur.user_id returning w.user_id, w.balance, cur.balance as before)
insert into public.ledger (user_id, kind, amount, balance_after) select user_id, 'adjustment', balance - before, balance from upd;
```

The page shows the new balance within moments (realtime) or at the next 20-second sync. A name that does not exist changes nothing. A single bet is still limited by the verification tier (10,000 / 25,000 / 50,000), whatever the balance. The other way is a promo code of any size: `insert into public.promo_codes (code, amount) values ('MYCODE', 100000);`, then redeem it on the Rewards page (once per player).

### The catalogue

`0009_catalogue.sql` was the first, invented catalogue. Since 0014 and 0015 the catalogue is the real Counter-Strike 2 item list with Skinport prices (see [real-catalogue.md](real-catalogue.md)), **generated** by `npm run build:catalogue`. The tests check the database copy equals the page's (every item value of a case, every price, every ticket range, all 100,000 tickets covered; the whole priced catalogue is present). Prices keep a 90% return. **To refresh prices run `npm run build:catalogue`, deploy, and run the new 0014 and 0015 files again.** The admin catalogue editor (step C) will replace this by editing the tables directly.

## What is still simplified

- **Responsible-play limits** are all enforced by the database since `0018` (see [compliance.md](compliance.md)). Simplified: the play-time limit is an estimate from the stakes, and a live game's stake counts toward the loss limits only when its round settles.
- **Triple Green** in Double is a browser-only pot: the database neither keeps nor pays it, so it is hidden with the server wallet (and with shared rounds). The simulated coin rain is not shown next to real players; since `0024` staff can start a real coin rain that the database pays (see admin-site.md, Events).
- **Bots** in Battles and the Coinflip bot play for the house, as before.
- **Owner tools** for the wallet (adjustments, ledger viewer, per-player balance) exist since `0019`: the Wallets page of the admin site ([admin-site.md](admin-site.md)).

## Tests

| File | What it proves |
|---|---|
| `tests/wallet-db.test.ts` (37) | New accounts start at 0; nobody can touch money or items directly; the catalogue equals the page's (`tests/real-items-db.test.ts` also covers the move from the invented items); every game's math equals the browser's (case tickets, upgrade chance, plinko tables, mines multiplier and bomb positions); results are recomputable from the revealed seed; refusals change nothing; the gate and the site switches hold. |
| `tests/wallet-live-db.test.ts` (30) | Coinflip, Battles (all 7 modes and 6 formats against `battle-math.ts` on real draws), Crash and Double take stakes and pay; leaving refunds; the rewards are the only source of free coins; **a ledger replays to the wallet**. |
| `tests/money-rules-db.test.ts` (31) | The five rules of `0038`, each tried as a player would: the seed of an open Mines game stays secret; an automatic Crash cash-out binds; every kind of refund takes back wagered, level and rakeback (also when the rakeback was claimed in between); an upgrade paid with items passes the gate; `place_bet` respects every limit. |
| `tests/wallet-client.test.ts` (25) | The page mirrors the server, mints nothing, holds payouts until the animation ends, never lets an old poll overwrite a newer answer; Cases, Inventory and Rewards ask the server. |
| `tests/wallet-live-client.test.ts` (7) | Coinflip and Battles show the stake at once and a win only when the animation ends. |
