# LIMITATIONS

Honest list of what this v11 build does **not** do or needs verification.

## Environment-dependent

1. **No internet access to provider docs here** — models, quotas, and API
   contracts are marked *NEEDS VERIFICATION* in `API_REFERENCES.md`.
2. **No real Cloudflare account / Telegram token in this environment** —
   deployment steps are documented but not executed live. Dry-run bundling
   (`wrangler deploy --dry-run`) succeeded.
3. **`wrangler dev` local mode** not exercised against a real D1 instance
   (tests use SQLite directly).

## Functional

1. **Web search** (`ENABLE_WEB_SEARCH`) is a flag only; no search backend wired.
2. **Games** (`ENABLE_GAMES`) minimal: /dice, /coin, /rps only.
3. **Voice messages**: not transcribed; ignored (privacy by design).
4. **Non-Persian languages**: prompts are Persian-first; other languages work
   only if the model cooperates; no i18n layer.
5. **Admin resolution from Telegram** requires `getChatMember` rights; without
   admin visibility, numeric-id roles are used (documented behavior).
6. **Dream Engine summaries** are deterministic (no LLM call) — quality is
   basic by design (zero-cost).

## Operational

1. **No built-in alerting** (email/Telegram notifications) — use Cloudflare
   Notifications + dashboard.
2. **Single-bot per worker**; multi-bot needs multiple deployments.
3. **Dashboard** has no user accounts — single shared bearer token.
4. **Log retention** depends on Cloudflare Workers Logs settings (default
   platform limits).
5. **D1 free tier** limits (rows written/day etc.) — check official limits;
   heavy groups may need a paid plan.

## Testing

1. 190 tests, all offline; **no live integration test** against Telegram or
   real providers (by design, zero spend).
2. Time-dependent logic (quiet hours, budgets) uses injectable clock; DST
   edge cases for non-UTC timezones are only partially covered.
