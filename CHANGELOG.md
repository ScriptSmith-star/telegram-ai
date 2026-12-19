# CHANGELOG

All notable changes to PROJECT ANIMA. Dates are UTC.

## [11.0.0] — 2026-12-19

### Added

- Full worker implementation: secure grammY webhook (HMAC secret, 1 MB payload
  cap), D1 schema + migration (~45 tables), cron jobs (5-min maintenance,
  03:20 dream).
- Decision engine with silence as a scored action, force-reply rules, quiet
  hours, spam/bot-loop detection, cooldowns.
- Personality DNA (14 traits, drift ≤0.05/week, versioned) and emotion system
  (decay, arousal, mood, seasonality).
- Layered memory (short/long/user/group) with strict group/user isolation,
  explicit remember without AI, keyword search, retention + expiry.
- Multi-provider AI router: Gemini, Groq, OpenRouter, Workers AI, OpenAI,
  Salam — circuit breaker (3 fails), fallback chain, budget enforcement,
  Zero-Cost default (free-eligible only).
- Smart stickers (emotion/category/recency/popularity selection) with `/add_sticker`.
- Autonomous scheduled behavior + Dream Engine (merge, prune, interests,
  daily reflection) with consent/activity/quiet-hour gates.
- Full Persian command surface including two-step confirmation for destructive
  commands; role-based access (owner/admin/member/banned).
- Persian RTL dark dashboard served from static assets with Bearer-auth API
  (timing-safe, 120 req/min, no secrets in responses).
- Privacy: opt-in memories, `/forget_me` full wipe, retention limits, `/privacy`
  transparency command.
- Observability: structured JSON logs, /status, provider health.
- Tests: 190 Vitest tests across 14 files (12 mandatory e2e scenarios with
  Persian fixtures), zero network/API spend; `wrangler deploy --dry-run` OK.

### Security

- Timing-safe webhook/dashboard auth; prompt-injection fences; output action
  allow-list; SQL parameterization; secrets never logged.

### Known gaps

- Provider quotas/models need official-doc verification (see LIMITATIONS.md).
- Live deployment pending user accounts (see ROADMAP.md).
