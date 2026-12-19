# رفع مشکلات رایج PROJECT ANIMA

## ربات جواب نمی‌دهد

1. `curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"` — `last_error_message` دارد؟
2. `WEBHOOK_SECRET` تنظیم شده؟ (بدون آن webhook کلاً باز نمی‌شود)
3. آدرس webhook دقیقاً `/webhook` است؟
4. `npx wrangler tail` را باز کن و پیام بفرست؛ خطایی می‌بینی؟
5. `OWNER_ID` و `TELEGRAM_BOT_TOKEN` درست‌اند؟ (`/start` در چت خصوصی)

## خطای `no_providers`

یعنی هیچ ارائه‌دهندهٔ مجازی پیدا نشد:

- کلید گذاشته‌ای؟ (`GROQ_API_KEY` در Secrets)
- `ZERO_COST_MODE=true` است و مدل `:free` نداری؟ یا مدل را `free_eligible` کرده‌ای؟
- در داشبورد → ارائه‌دهندگان، وضعیت را ببین.

## خطای `all_providers_failed`

- کلید نامعتبر است یا سهمیهٔ ارائه‌دهنده تمام شده.
- بعد از ۳ شکست متوالی، ارائه‌دهنده موقتاً کنار می‌رود (سیکت‌بریکر) — پس از مدتی خودبه‌خود
  دوباره امتحان می‌شود.

## `budget_rejected`

- سقف روزانه پر است. صبر تا نیمه‌شب UTC یا `DAILY_AI_REQUEST_LIMIT` را بالا ببر.

## webhook با خطای 401

- `secret_token` ثبت‌شده در تلگرام با `WEBHOOK_SECRET` در Worker یکی نیست.
  هر دو را با یک مقدار تصادفی جدید تنظیم کن و `setWebhook` را دوباره بزن.

## داشبورد 503 «داشبورد فعال نیست»

- `DASHBOARD_TOKEN` را در Secrets بگذار و دوباره deploy کن.

## داشبورد 401

- توکن را درست و بدون فاصلهٔ اضافه وارد کن (پروتکل `Bearer ` خودکار است).

## ربات در گروه هیچ‌وقت جواب نمی‌دهد

- `/group_memory on` زده شده؟
- سطح مشارکت ≥ ۱۵ است؟ (`/activity`)
- پرچم `ENABLE_GROUP_REPLIES` فعال؟
- در حالت سکوت است؟ (آستانهٔ decision: اشاره با `/name` یا تیک + ریپلای)
- `/status` ببین.

## استیکر نمی‌فرستد

- پرچم `ENABLE_STICKERS` و `ENABLE_STICKER_MATCHING` فعال؟
- استیکری ثبت شده؟ (`/add_sticker` در گروه)
- بودجه SURVIVAL باشد، استیکر اولویت دارد — چک کن.

## پاسخ‌های تکراری یا اسپم‌مانند

- cooldown درست کار می‌کند؟ (`npx wrangler tail` → `cooldown_active`)
- پیام ربات‌های دیگر را نبین؟ (حلقهٔ ربات)

## `Error: Unexpected token '<'` هنگام deploy

- احتمالاً خطای proxy/شبکه است؛ دوباره اجرا کن.

## migration خطا

- `npx wrangler d1 migrations list anima-db --remote` وضعیت را نشان می‌دهد.
- قبلاً اعمال شده؟ → ردیف در `d1_migrations` هست و دوباره اجرا نمی‌شود.

## تست‌ها شکست خوردند

```bash
npx tsc --noEmit
npx vitest run
```

- خطای `node:sqlite` → Node نسخه ۲۲+ داشته باش.
- خطای دیتابیس → migration را با مهاجرت محلی بررسی کن (`tests/helpers/testDb.ts`
  خودش migration را اجرا می‌کند).

## چطور مطمئن شوم هزینه‌ای نمی‌رود؟

- `ZERO_COST_MODE=true`
- فقط ارائه‌دهندگان `free_eligible` انتخاب می‌شوند (تست دارد).
- سقف‌های `DAILY_AI_REQUEST_LIMIT` و `DAILY_INPUT/OUTPUT_TOKEN_LIMIT` را نگه دار.
- در داشبورد بودجه را روزانه چک کن.
