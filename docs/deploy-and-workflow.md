# Deploy and workflow

How to run, test, set up and deploy Vaultrush.

## Everyday commands

| Command | Use |
|---|---|
| `npm run dev` | Dev server at http://localhost:5173 (restart it after changing `.env`) |
| `npm test` | All unit and database tests |
| `npm run test:e2e` | Page checks in a browser at phone and desktop width (Playwright; the first run on a new machine needs `npx playwright install chromium`) |
| `npm run typecheck` | Loose and strict TypeScript |
| `npm run build` | Type-check, then build to `dist/` |
| `npm run build:catalogue` | Download the CS2 item list and Skinport prices and regenerate `public/catalogue/`, `src/catalogue/cases.generated.json` and `supabase/migrations/0014_*` and `0015_*` (see [real-catalogue.md](real-catalogue.md)) |
| `npm run dev:admin` | The separate admin site at http://localhost:5174 |
| `npm run build:admin` | Build the admin site to `dist-admin/` |

CI (`.github/workflows/ci.yml`) runs the type-check, tests, the game build, the admin build and page checks on pushes to **every branch** and on pull requests; a newer push to the same branch cancels the run still going. Look at the results with `gh run list`.

Tests always run **without** a backend, whatever is in `.env`: `vite.config.ts` blanks the three variables for the test run.

## Environment variables

| Variable | Meaning |
|---|---|
| `VITE_SUPABASE_URL` | Project URL, `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | The **publishable** key (`sb_publishable_...`) or the legacy anon key. Both are safe in the browser |
| `VITE_STEAM_LOGIN` | `on` once the `steam-login` function is deployed |

Locally they go in `.env` (gitignored). On Vercel they are project environment variables for Production. Vite reads them at build time, so changing them needs a rebuild or redeploy.

**Never put the `service_role` key or a `sb_secret_...` key in the site, in `.env`, or in the repository.** Only Edge Functions use the service role, and Supabase injects it for them.

## Supabase setup (once per project)

1. Create a project. In the create form, leave "Enable Data API" on and turn **off** "Automatically expose new tables" (the migration sets its own grants and row-level security).
Every migration inserts its own row into `system_migration_probes` (a test checks it). The notes under each step say what a database that has **not** run it would do.

2. SQL editor: run `supabase/migrations/0001_core.sql`. A "destructive operations" warning is expected because the script revokes default grants.
   Then run `supabase/migrations/0002_live.sql` (live battles, coinflip and the realtime tables; see [live-multiplayer.md](live-multiplayer.md)). The site works without it and keeps the simulated lobbies.
   Then run `supabase/migrations/0003_live_erasure.sql` (account deletion also removes the name from live games; the Privacy Policy relies on it).
   Then run `supabase/migrations/0004_claims_bots_caps.sql` (once-per-account free crates enforced by the server, the coinflip house bot, and the unverified bet cap of 1,000). The site keeps working without it: free crates then use the browser-only rule and the server-side Crash demo keeps the old cap of 50.
   Then run `supabase/migrations/0005_rounds.sql` (shared Crash and Double rounds). Without it those two games stay solo with simulated players.
   Then run `supabase/migrations/0006_admin.sql`, and make yourself the Owner with the one statement at the end of that file (see [admin-site.md](admin-site.md)).
   Then run `supabase/migrations/0007_site_controls.sql` (maintenance, notice, game switches, sign-ups and country restrictions that the admin site flips; the game site checks them). Without it nothing breaks: the game site simply finds no controls.
   Then run `0008_wallet.sql`, `0009_catalogue.sql`, `0010_solo_games.sql`, `0011_live_wallet.sql` and `0012_rewards.sql` in that order: the **server wallet** (coins and items in the database, every game on the server). 0011 closes waiting games without refunds. See [server-wallet.md](server-wallet.md). Then run `0013_crash_pace.sql` (a slower Crash; run it together with the matching site deploy, because the page and the database must use the same pace). Then run `0014_real_items_1.sql` to `0014_real_items_5.sql` and `0015_real_cases.sql` in that order (the real CS2 catalogue; deploy the site with them). Then `0017_bet_caps.sql` (verification only above 10,000 coins; deploy the site with it, the page uses the same caps). Then `0018_server_limits.sql` (every responsible-play limit enforced by the database; deploy the site with it) and `0019_admin_wallet.sql` (the admin site's Wallets page). Then `0020_rate_limits.sql` (chat and promo-code rate limits; run it before deploying the site that understands the new promo answer). Then every later file (`0021` onwards) in number order; [../supabase/README.md](../supabase/README.md) says what each one adds. Then, optionally, `0016_ops_events.sql` (alerts and a daily report for n8n; sends nothing until switched on, see [n8n.md](n8n.md)). To refresh prices: `npm run build:catalogue`, deploy, run those files again.
3. Authentication, URL configuration: Site URL `http://localhost:5173`; Redirect URLs `http://localhost:5173/**` and the production site with `/**`. Sign-in always returns to the site root, so the root must be allowed; page addresses such as `/crash` need nothing here (`vercel.json` serves the app for them).
4. **Google:** create an OAuth client (Web application) in Google Cloud Console with redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`; paste client ID and secret into Authentication, Providers, Google; turn it on.
5. **Steam (CLI, run in a terminal):**
   ```
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase secrets set SITE_URLS=http://localhost:5173,https://<production-site>
   npx supabase functions deploy steam-login
   npx supabase functions deploy close-login
   ```
   `supabase/config.toml` sets `verify_jwt = false` for `steam-login` (Steam calls it) and `true` for `close-login`. Docker warnings during deploy are harmless.
6. Set the three environment variables above.

Redeploy a function after changing its code. The linked-project files the CLI writes (`supabase/.temp/`) are gitignored; never commit them.

## Deploying the site to Vercel

The Vercel project is linked through `.vercel/` (gitignored). Production deploys have been made with the CLI from a clean export of the branch:

1. `git archive <branch>` into an empty folder, copy `.vercel/` into it.
2. In that folder: `npx --yes vercel@latest deploy --prod --yes`.

Why the export: deploying straight from the working folder was refused because the commit author is not a member of the Vercel team. The export avoids that.

Check afterwards: the deployment is Ready and aliased to the production domain; the served JavaScript bundle contains the project URL; the Log in popup opens; the Steam button reaches steamcommunity.com; the Google redirect reaches Google.

Vercel environment variables can be listed with `npx vercel env ls production` and added with `vercel env add NAME production`.

## n8n (operator alerts and the daily report)

The database file is `supabase/migrations/0016_ops_events.sql`; the setup, security and what is sent are in [n8n.md](n8n.md). To run n8n on your own PC (Docker Desktop):

| Command (from the `n8n` folder) | Use |
|---|---|
| `docker compose --profile tunnel up -d` | Start n8n, the gate and the ngrok tunnel (needs `n8n/.env`, copied from `n8n/.env.example`) |
| `docker compose --profile tunnel down` | Stop them (workflows and credentials stay in a Docker volume) |
| `docker compose logs n8n --tail 50` | See what n8n is doing |
| `docker compose pull` then `up -d` | Update n8n, the Caddy gate or ngrok (after changing the pinned version in `docker-compose.yml` and testing the workflows) |

`n8n/.env` holds the n8n encryption key and the ngrok token: it is gitignored, never commit it, and keep a copy somewhere safe (without the key n8n cannot read its saved credentials). Alerts only arrive while the PC and Docker are running.

## Replacing pictures

**What browsers keep, and for how long.** The build writes its own files (scripts, styles, fonts) to `immutable/`, each with a fingerprint in its name (`index-AbC123.js`), and `vercel.json` / `vercel.admin.json` send `Cache-Control: public, max-age=31536000, immutable` for that folder only: a changed file has a new name, so the old one can be kept for a year. Pages and every file with a fixed name (the pictures under `/assets/`, `/catalogue/`, `/brand/`, the icons) get no such header and are checked again on each visit, which is why replacing a picture under the same name works. `tests/security-headers.test.ts` and `tests/admin-deploy.test.ts` keep the folder name in the build settings and in the two header files in step. Neither build ships source maps.

Case pictures: `public/assets/cases/<case id>.webp`, 640 x 640, transparent. Home game tiles: `public/assets/home/<name>.webp`, 480 x 340. Replace the file (same name), run the tests, deploy. Details in [architecture.md](architecture.md) (Assets).

## Git and GitHub

- Branch per piece of work, pull request into `main`, CI must pass.
- Commits use the GitHub noreply identity. The repository is public.
- **Before every push**, scan tracked files and the new history for personal data, keys and IDs (names, e-mail addresses, machine paths, `sb_publishable`, `sb_secret`, project references, organisation IDs).
- Check `git status` before staging: local tool folders (Supabase CLI link files, `.vercel/`) must stay out.

## Deploying the admin site (its own Vercel project)

The game site's own security headers (a strict Content Security Policy and the usual headers) are in `vercel.json`; `tests/security-headers.test.ts` guards them.

The admin site is a second, separate Vercel project built from the same repository (`npm run build:admin` into `dist-admin/`). Its settings and security headers are in `vercel.admin.json` (no framing, no referrer, no search indexing, scripts only from itself, connections only to itself and the database; `tests/admin-deploy.test.ts` guards the file). The steps, and who does what, are in [admin-site.md](admin-site.md).
