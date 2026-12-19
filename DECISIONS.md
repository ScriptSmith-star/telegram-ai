# DECISIONS — Architecture and product decisions (v11.0)

This records consequential choices. Persian docs live in `docs/`.

## Platform

- **Cloudflare Workers** — free tier, no VPS/GPU/domain/card required; cron triggers;
  D1 database; static assets for the dashboard. (Verified: wrangler 4.176.0, workerd bundles.)
- **D1** via `wrangler d1 migrations apply` — SQL-first, exportable.
- **grammY 1.48.0** — mature Telegram framework; webhook secret validation built in.

## Cost (Zero-Cost by default)

- `ZERO_COST_MODE=true` default. Router selects only `free_eligible` providers
  (Groq, OpenRouter `:free` models, free-tier Workers AI).
- **`no_providers` in Zero-Cost mode → deterministic fallback, no API spend.**
- Daily request/token caps (`DAILY_AI_REQUEST_LIMIT=50`,
  `DAILY_INPUT_TOKEN_LIMIT=50000`, `DAILY_OUTPUT_TOKEN_LIMIT=10000`) → BUDGET state.
- Monthly token threshold (1,000,000 default) → SURVIVAL fallback, no AI.
- **Models/quotas for providers require confirmation against official docs**
  (no internet to provider docs in this environment). Marked as "needs verification".

## Decision engine

- Silence is a first-class outcome: `IGNORE` with reason codes (`USER_PAUSED`,
  `QUIET_HOURS`, `BOT_LOOP`, `COOLDOWN_ACTIVE`, `RATE_LIMITED`, `SPAM`,
  `GROUP_DISABLED`, `LOW_SCORE`, `NOT_RELEVANT`).
- Threshold `0.15 + activity × 0.007`; force-reply on mention/mention-name/reply-to-bot/private.
- Quiet hours, group enabled flag, privacy opt-in and consent gates are checked
  before any AI call.

## Memory

- Scopes: `GROUP` (isolated per group id), `GLOBAL`, `PRIVATE_USER`.
- Explicit remembers are stored deterministically (no AI), even when we stay silent.
- AI-based extraction/reflection runs only in the Dream Engine (cron), never in the
  hot path.
- Raw messages pruned after `RAW_MESSAGE_RETENTION_HOURS` (24h default).

## Personality & emotions

- Fixed DNA: 14 traits, drift max 0.05/week, versioned with changelog.
- Emotions: discrete states with decay toward baseline, arousal, mood persistence,
  daily/weekly rhythm, seasonal bias; tags feed sticker selection.

## Safety

- Output validation: JSON with `action` in an allow-list; character cap; ≤4 emojis;
  reply only to recent (60s) user messages.
- Prompt injection: user text never executed; system prompt fenced with BEGIN/END
  markers; commands only with `/` prefix.
- Malicious commands require explicit two-step confirmation (`confirm:<uid>:<action>`,
  5-minute TTL).
- Rate limits: 20 user actions/day, 30s chat interval, 15s post-send cooldown;
  autonomous mode ≤12/day and ≥1h between messages.

## Dashboard

- Served from static assets (`/dashboard/`), not Worker template.
- API requires `DASHBOARD_TOKEN` (503 if unset), Bearer + timing-safe compare,
  120 req/min.
- No API keys ever appear in responses.

## Testing

- Vitest 5.1.2, 190 tests in 14 files, zero network/API spend.
- Real SQLite (`node:sqlite`) with the production migration via shared `SqlExecutor`;
  no miniflare.
- 12 mandatory scenarios in `tests/orchestrator.test.ts` with Persian fixtures.

## Known limitations

See `LIMITATIONS.md`.
