# PROJECT ANIMA v11.0

A permanent, autonomous, social **Telegram AI bot** running on **Cloudflare Workers** —
free-tier friendly, Persian-first, privacy-aware.

> راهنمای فارسی کامل: **[docs/README_FA.md](docs/README_FA.md)** — از آنجا شروع کن.

## What it does

- 🤖 Secure grammY webhook (HMAC-verified, payload-capped) on Cloudflare Workers
- 🧠 Decision engine where **silence is a real, scored action**
- 🧬 Stable **personality DNA** (14 traits, slow drift, versioned)
- 💖 Simulated **emotion system** (decay, arousal, mood, seasonality)
- 🗄️ Layered **memory** (short/long/user/group) with strict isolation
- 🔀 Multi-provider **AI router** (Groq, OpenRouter, Gemini, Workers AI, Salam)
  with circuit breaker, fallbacks and hard **budgets — Zero-Cost by default**
- 🎭 Smart **stickers** (emotion/category/recency-aware)
- 🌙 Scheduled **autonomous behavior + Dream Engine** (memory maintenance,
  personality evolution, daily reflection)
- 🇮🇷 Full **Persian RTL dashboard** (dark, dependency-free) with Bearer-auth API
- 🔐 Privacy: opt-in memory, `/forget_me`, retention, transparency command
- ✅ **190 offline tests** incl. the 12 mandatory e2e scenarios

## Quick start

```bash
npm install
npx tsc --noEmit     # type-check
npx vitest run       # 190 tests, zero API spend
```

Deploy (details: [docs/DEPLOYMENT_FA.md](docs/DEPLOYMENT_FA.md)):

```bash
npx wrangler login
npx wrangler d1 create anima-db           # put the id in wrangler.jsonc
npx wrangler d1 migrations apply anima-db --remote
# set secrets: TELEGRAM_BOT_TOKEN, DASHBOARD_TOKEN, GROQ_API_KEY, WEBHOOK_SECRET
npx wrangler deploy
```

## Repo map

| Path | Purpose |
|---|---|
| `src/` | Worker source (agent, AI, memory, telegram, scheduler, dashboard) |
| `migrations/` | D1 schema |
| `public/dashboard/` | Persian RTL dashboard (static assets) |
| `tests/` | Vitest suites (offline) |
| `docs/` | Persian documentation (start with `docs/README_FA.md`) |
| `DECISIONS.md` | Architecture decisions |
| `API_REFERENCES.md` | API contracts (verification notes) |
| `LIMITATIONS.md` · `ROADMAP.md` · `CHANGELOG.md` · `CREDITS.md` | project meta |

## Status & caveats

- Bundles cleanly (`wrangler deploy --dry-run` ✓), type-checks ✓, tests ✓.
- **Provider quotas/models need confirmation against official docs** — see
  `API_REFERENCES.md`.
- **Live deployment** needs your Cloudflare + Telegram accounts — see
  `docs/DEPLOYMENT_FA.md`.

## License

See repository owner. Third-party components keep their own licenses
(`CREDITS.md`).
