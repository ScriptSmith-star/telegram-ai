# API References

Verified against extracted contract code on 2026-12-19. Items marked **NEEDS
VERIFICATION** must be confirmed against the official docs (no provider-doc access
in this environment).

## Telegram Bot API

- Base: `https://api.telegram.org/bot<token>/<method>`
- Webhook: `POST /webhook` with header `X-Telegram-Bot-Api-Secret-Token`
  compared to `WEBHOOK_SECRET` (timing-safe).
- Used methods (standard Bot API): `sendMessage`, `sendSticker`, `setWebhook`,
  `getMe`, `getChatMember`, `getWebhookInfo`. **NEEDS VERIFICATION**: method
  availability on your bot token scope.
- Payload limit read: 1 MB (our guard).

## OpenAI-compatible chat completions (Groq, OpenRouter, Workers AI, OpenAI)

```
POST <base>/chat/completions
Authorization: Bearer <key>
{
  "model": "<model>",
  "messages": [{ "role": "system", "content": "..." },
               { "role": "user", "content": "..." }],
  "temperature": <0..2>,
  "max_tokens": <int>,
  "response_format": { "type": "json_object" }   // Groq/OpenRouter/OpenAI
}
→ choices[0].message.content
```

- **NEEDS VERIFICATION**: per-model temperature ranges, `response_format`
  support, rate limits, and free-model lists (`:free` suffix on OpenRouter).

### Groq (default models)

| Role | Model |
|---|---|
| primary | `llama-3.3-70b-versatile` |
| fallback | `llama-3.1-8b-instant` |

**NEEDS VERIFICATION**: model IDs and rate limits
(<https://console.groq.com/docs/rate-limits>).

### OpenRouter

- Base: `https://openrouter.ai/api/v1`
- Extra header `HTTP-Referer`/`X-Title` optional.
- **NEEDS VERIFICATION**: `:free` model list and quotas.

### Workers AI (Cloudflare)

- Base: `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run`
- Bearer: Cloudflare API token.
- **NEEDS VERIFICATION**: model catalog and free-tier rules.

## Google Gemini (generateContent)

```
POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent?key=<key>
{
  "contents": [{ "role": "user", "parts": [{ "text": "..." }] }],
  "generationConfig": { "maxOutputTokens": <int>, "temperature": <0..2> }
}
→ candidates[0].content.parts[0].text
```

**NEEDS VERIFICATION**: endpoint version, model names, safety settings, quotas
(<https://ai.google.dev/gemini-api/docs>).

## Salam (organizational)

- Base: `https://salam.ai` (configurable `SALAM_BASE_URL`)
- POST `/openapi/v1/chat/completions` with `X-Api-Key`.
- **NEEDS VERIFICATION**: contract requires the organization's service agreement.

## Worker HTTP endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/webhook` | Telegram secret header | updates |
| GET | `/health` | none | liveness + env summary |
| GET | `/dashboard/` | none (page) | dashboard SPA |
| GET | `/api/dashboard/overview` | Bearer | stats/budget/personality |
| GET | `/api/dashboard/personality` | Bearer | DNA + history |
| POST | `/api/dashboard/personality` | Bearer | `{trait,value}` |
| GET | `/api/dashboard/memories?q=` | Bearer | search |
| DELETE | `/api/dashboard/memories/:id` | Bearer | delete |
| GET | `/api/dashboard/providers` | Bearer | provider list (no keys) |
| GET | `/api/dashboard/flags` | Bearer | feature flags |
| POST | `/api/dashboard/flags` | Bearer | set flag |
| GET | `/api/dashboard/logs` | Bearer | recent events |
| GET | `/api/dashboard/export/memories` | Bearer | CSV export |

Rate limit: 120 req/min per token (dashboard API).

## Internal model output contract

```json
{ "action": "REPLY|STICKER|LAUGH|TYPING|SILENCE|...", "text": "...", "emotion": "happy|..." }
```

- `action` must be in the allow-list; `text` ≤ 200 chars; ≤ 4 emojis;
  `REPLY` only to messages younger than 60 seconds.
- Violations → validation error → deterministic fallback.
