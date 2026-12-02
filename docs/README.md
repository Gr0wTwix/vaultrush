# Vaultrush documentation

Vaultrush is an original **play-money** skin-game demo. Coins cannot be bought, sold or withdrawn. These documents explain what the app does and how each part works.

| Document | Read it for |
|---|---|
| [TECHNICAL-REQUIREMENTS.md](TECHNICAL-REQUIREMENTS.md) | What the app is built on, what it must do, its limits and the non-functional requirements (security, privacy, layout, accessibility) |
| [APP-FLOW.md](APP-FLOW.md) | Every screen and route, the navigation, and the main user journeys from first visit to playing |
| [architecture.md](architecture.md) | Folder layout, how state and views work, the single gates for bets and claims, how visitors watch the live site |
| [accounts-and-auth.md](accounts-and-auth.md) | Browser accounts, Supabase cloud accounts, Google and Steam sign-in, the signed-out rules |
| [server-wallet.md](server-wallet.md) | Where coins and items live (the database): what each game does there and how the page mirrors it |
| [live-multiplayer.md](live-multiplayer.md) | Real battles, coinflip, shared Crash and Double rounds, chat and feed between players, and the trust model |
| [real-catalogue.md](real-catalogue.md) | The real Counter-Strike 2 items: where names, pictures and prices come from, the coin rate, how cases are built and priced |
| [compliance.md](compliance.md) | Responsible-play tools, sandbox KYC and AML, the RNG lab, provably fair maths, and the legal pages (with fictional company details) |
| [admin-site.md](admin-site.md) | The separate admin site: sign-in chain, roles and permissions, audit log, and every page |
| [n8n.md](n8n.md) | Operator alerts and a daily report through n8n: what is sent, the two workflows, security |
| [IMPLEMENTATION.md](IMPLEMENTATION.md) | How a feature is built and released, and the rules that do not change |
| [TESTING-GUIDE.md](TESTING-GUIDE.md) | Test commands, the kinds of tests, how to write one, and the release checklist |
| [deploy-and-workflow.md](deploy-and-workflow.md) | Commands, environment variables, Supabase setup, Vercel and GitHub steps |

The top-level [README](../README.md) has the feature list and quick start. Backend details are in [../supabase/README.md](../supabase/README.md).

## Ground rules

- **Play money only.** Nothing here is a real gambling service and no licence is held. Do not add real-money flows.
- **Be honest about what is simulated.** KYC, AML and the in-browser fairness seeds are demonstrations. The UI and the docs say so.
- **The repository is public.** No personal data, keys, project IDs or machine paths in files or history. Commits use the GitHub noreply address.
- **Docs describe features.** When something is added, changed or removed, update the document that explains it.
