# CREDITS

## Built with

| Project | License (see upstream) | Role |
|---|---|---|
| [grammY](https://github.com/grammyjs/grammy) | MIT | Telegram framework |
| [Zod](https://github.com/colinhacks/zod) | MIT | schema validation |
| [TypeScript](https://www.typescriptlang.org/) | Apache-2.0 | language |
| [Vitest](https://vitest.dev/) | MIT | tests |
| [Wrangler](https://github.com/cloudflare/workers-sdk) | MIT | Cloudflare CLI |
| [@cloudflare/workers-types](https://github.com/cloudflare/workers-types) | MIT | Workers typings |
| [@grammyjs/types](https://github.com/grammyjs/types) | MIT | Bot API types |
| Cloudflare Workers / D1 | platform | runtime + database |
| Telegram Bot API | platform | messaging |

## Data providers

AI providers used optionally (free tiers by default): Groq, OpenRouter,
Google Gemini, Cloudflare Workers AI, Salam (organizational). Each remains the
property of its operator; see `API_REFERENCES.md` for verification notes.

## Design influences

- Privacy-by-default and opt-in memory patterns common to modern group bots.
- Circuit-breaker routing pattern (release-based failover).
- Discrete emotion-state simulation (OCC-adjacent, simplified).
- Persian RTL typography conventions for the dashboard.

## Repository

`ScriptSmith-star/telegram-ai` — PROJECT ANIMA v11.0.
