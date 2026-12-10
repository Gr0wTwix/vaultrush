# Vaultrush

An original skin-game site: case opening, case battles, Crash, Double, Plinko, Mines, Coinflip and Upgrade, with real Counter-Strike 2 items, live multiplayer, a chat, rewards and a separate admin site.

> **Play money only.** Coins have no cash value and can never be bought, sold or withdrawn. Vaultrush is a demonstration, not a gambling service.

![Home page](docs/screenshots/home.png)

| | |
|---|---|
| ![Opening a case](docs/screenshots/case-open.png) | ![Case battles](docs/screenshots/battles.png) |
| ![Crash](docs/screenshots/crash.png) | ![Double](docs/screenshots/double.png) |

## Features

**Games**
- **Cases**: 50 cases built from 14,411 real CS2 skins, open 1 to 6 at once, a normal and a fast spin, ticket ranges shown for every item.
- **Case battles**: 6 formats (including 2v2 and 3v3), 7 modes, house bots to fill seats, a fixed speed per battle and VaultRush Spins (special drops of 1% or less are revealed by a second spin with lightning).
- **Crash** with partial cash-outs and auto cash-out, **Double** (with a Triple Green pot in browser-only play), **Plinko** (3 risks, 8 to 16 rows), **Mines** (4×4 to 8×8), **Coinflip** and **Upgrade** (under/over, any skin as the target).

**Fairness**
- Every result is provably fair (HMAC-SHA256 server seed, client seed and nonce) and can be re-checked on the Fairness page.
- The page can also simulate each game's return in the browser, and the RNG lab tests the random numbers.

**Live**
- Shared Crash and Double rounds driven by the database clock, real battle and coinflip lobbies, a chat with coin rain, and a live feed of other players' drops and bets.
- Signed-out visitors watch the real rounds, chat and lobbies read-only, without ever receiving another player's account id.
- Player cards (level, join month, favourite game, biggest drop) for signed-in players; rare case drops announced in the chat with an animated card; battles shared to the chat; running and finished battles to watch or replay from the lobby.

**Rewards**
- Free coins every 10 minutes, levels and XP, instant / daily / weekly rakeback, welcome, daily and level crates, a 7-day login calendar, promo codes, a daily race with prizes and a weekly race board.

**Accounts and responsible play**
- Sign-in with e-mail, Google or Steam, plus an optional authenticator code.
- Loss, wager and time limits, breaks and self-exclusion, all enforced by the database.
- A reality check, and sandbox identity (KYC) and anti-money-laundering (AML) checks.
- Players can download or delete their data.

**Admin site**
- A separate site with a three-step staff sign-in (Steam, authenticator, admin password), roles and permissions, and an append-only audit log.
- Pages for players, chat moderation, live rooms and rounds, the case catalogue, rewards and events, game settings, compliance, fairness and economy, risk, legal texts, system health and developer tools.

**Operations**
- Optional operator alerts and a daily report sent through n8n to a chat channel.

## How it works

The site runs in one of two modes, chosen when it is built:

- **Browser-only** (no database configured): accounts, coins and every game live in the browser's storage. This is what a fresh clone runs, and what the tests use.
- **Supabase** (database configured): coins, items, bets and seeds live in Postgres. Every bet, payout and reward is decided by a database function, and the page only shows the answer. Row-level security covers every table, and players never call internal helpers.

Live features use Supabase Realtime for signed-in players. Signed-out visitors read through functions that leave out account ids, and their pages check for changes every few seconds.

More detail is in [docs/architecture.md](docs/architecture.md).

## Tech stack

- **TypeScript** with **Vite**, no UI framework: each page is a plain module that renders into the document.
- **Supabase**: Postgres, Auth, Realtime and Edge Functions (Steam sign-in), with 44 SQL migration files.
- **Vitest** with happy-dom for the pages, PGlite to run every migration in an in-process Postgres, and **Playwright** for page checks in a real browser.
- Every page has its own address (`/crash`, `/case/starter`) and its code loads when the page is first opened; fonts are served by the site itself.
- Hosted as two static sites on **Vercel** (game and admin), each with its own strict security headers.
- **n8n** (Docker) for operator alerts.

## Run it

Node 22.12 or newer is required.

```bash
npm install
npm run dev          # game site at http://localhost:5173
npm run dev:admin    # admin site at http://localhost:5174
```

Without a `.env` the game site runs browser-only. To connect a database, copy `.env.example` to `.env`, fill in your Supabase project's URL and publishable key, and run the SQL files in `supabase/migrations` in number order (see [docs/deploy-and-workflow.md](docs/deploy-and-workflow.md)).

| Command | What it does |
|---|---|
| `npm run dev` | Game site with hot reload |
| `npm run dev:admin` | Admin site with hot reload |
| `npm run build` / `npm run build:admin` | Type-check, then build into `dist/` / `dist-admin/` |
| `npm run preview` | Serve the production build locally |
| `npm run typecheck` | The loose config (whole app) and the strict config (game core) |
| `npm test` | All tests: game maths and odds, wallet rules, pages, and every SQL migration in PGlite |
| `npm run test:e2e` | Every page in a real browser at phone and desktop width (layout and console errors) |
| `npm run build:catalogue` | Refresh the CS2 items, prices and cases |

## Project structure

```
index.html, src/          game site: app.ts (router and shell), views/ (one file per page), css/
src/fair.ts, verify.ts    provably fair maths, payout tables and the verifier              [strict]
src/state.ts, wallet.ts   browser wallet and the server wallet client
src/live.ts, rounds.ts    live lobbies, chat, presence, shared Crash and Double rounds
admin/, src/admin/        admin site: entry page, sign-in chain and one module per page group
supabase/migrations/      the database: tables, row-level security and every game, wallet and admin function
supabase/functions/       Edge Functions for Steam sign-in
public/                   images and the generated CS2 catalogue (loaded on demand)
scripts/                  build-catalogue.mjs: downloads items and prices, writes the catalogue, cases and SQL
n8n/                      importable workflows and the Docker setup for operator alerts
tests/                    Vitest suites
docs/                     how each part works
```

Files marked **[strict]** are also checked with `strict: true` (`tsconfig.strict.json`).

## House edge

Set in `HOUSE` in `src/fair.ts`:

| Game | Return to player |
|---|---|
| Cases | 90% |
| Crash, Mines, Plinko, Coinflip | 97% |
| Upgrade | 95% (the chance is capped at 80%) |
| Double | 93.3% |

The tests recompute these from the real functions.

## Documentation

How each part works is in [docs/](docs/README.md):
- [architecture](docs/architecture.md), [accounts and sign-in](docs/accounts-and-auth.md), the [server wallet](docs/server-wallet.md)
- [live multiplayer](docs/live-multiplayer.md), the [item catalogue](docs/real-catalogue.md), [compliance tools](docs/compliance.md)
- the [admin site](docs/admin-site.md), [n8n alerts](docs/n8n.md), [testing](docs/TESTING-GUIDE.md), and [deploying](docs/deploy-and-workflow.md)
