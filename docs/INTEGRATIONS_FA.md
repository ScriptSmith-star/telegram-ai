# یکپارچه‌سازی‌ها (ساخت حساب، کلیدها و ارائه‌دهندگان)

همهٔ این سرویس‌ها **رایگان** شروع می‌شوند. فقط اگر سطح بالاتری خواستی، پولی می‌شوند.

## ۱) تلگرام (BotFather)

| مورد | آدرس |
|---|---|
| ساخت ربات | @BotFather در تلگرام → `/newbot` |
| کلید | همان پیام اولیه: `123...:AA...` |
| نمایش پیام‌های گروه | `/setprivacy` → Disable |
| آدرس webhook | `https://<your-worker>/webhook` با `secret_token`

اگر کلید را گم کردی: `/mybots` → ربات → API Token → Revoke.

## ۲) Cloudflare Workers

- ساخت حساب: <https://dash.cloudflare.com/signup>
- سقف رایگان (طبق مستندات رسمی، برای تأیید به
  <https://developers.cloudflare.com/workers/platform/limits> مراجعه کن):
  - تعداد درخواست روزانه محدود (۱۰۰٬۰۰۰ در طرح رایگان طبق آخرین اعلام — **نیازمند تأیید**)
  - D1: حجم و تعداد درخواست محدود (رایگان)
  - برای این ربات با ترافیک معمولی گروه‌های کوچک، طرح رایگان کافی است.

## ۳) ارائه‌دهندگان AI

### Groq (پیشنهادی برای Zero Cost)

- ساخت حساب: <https://console.groq.com>
- کلید: API Keys → Create API Key
- متغیر: `GROQ_API_KEY`
- مدل پیش‌فرض: `llama-3.3-70b-versatile`
- پشتیبان: `llama-3.1-8b-instant` (اگر دسترسی نداشتی)
- **کوئوتا: نیازمند تأیید مستندات رسمی** — در <https://console.groq.com/docs/rate-limits>

### OpenRouter (مدل‌های رایگان)

- ساخت حساب: <https://openrouter.ai>
- کلید: Keys → Create Key
- متغیرها: `OPENROUTER_API_KEY` + `OPENROUTER_MODEL` (مثلاً `meta-llama/llama-3.3-70b-instruct:free`)
- هزینه: مدل‌های `:free` رایگان‌اند؛ بقیه پولی.
- **مستندات**: <https://openrouter.ai/docs>

### Gemini

- ساخت حساب: <https://aistudio.google.com> → Get API key
- متغیرها: `GEMINI_API_KEY` + `GEMINI_MODEL`
- **نیازمند تأیید**: نرخ و مدل‌ها از <https://ai.google.dev/gemini-api/docs>

### سلام (سازمانی)

- برای سازمان‌هایی با توافق‌نامهٔ سرویس سلام.
- متغیرها: `SALAM_API_KEY` + `SALAM_BASE_URL` + `SALAM_MODEL`
- وضعیت: **نیازمند تأیید توافق‌نامه و مستندات رسمی** (ایندپوینت و پارامترها).

### Workers AI (کلودفلر)

- در پنل Cloudflare: Workers AI → Get API Token.
- متغیرها: `CF_ACCOUNT_ID` + `CF_API_TOKEN`
- **نیازمند تأیید** مدل‌ها و نرخ از مستندات رسمی.

## ۴) انتخاب ارائه‌دهنده در عمل

- با `ZERO_COST_MODE=true` فقط موارد `free_eligible` (Groq، مدل‌های `:free` OpenRouter
  و Workers AI در حالت رایگان) انتخاب می‌شوند.
- سلام و Gemini در حالت Zero Cost کنار گذاشته می‌شوند مگر صریحاً مجاز شوند.
- اگر هیچ ارائه‌دهنده‌ای نباشد: `no_providers` در لاگ + پاسخ پشتیبان قطعی.
  **هیچ هزینه‌ای پرداخت نمی‌شود.**

## ۵) چند ارائه‌دهنده هم‌زمان

کلیدها را با هم بگذار؛ روتر خودش به ترتیب تلاش می‌کند و بعد از ۳ شکست متوالی،
ارائه‌دهنده موقتاً کنار می‌رود (سیکت‌بریکر) و به بعدی می‌رود.

## ۶) وب‌هوک دوم (اختیاری)

اگر خواستی ربات را در چند کارگر نگه داری، webhook را با
`npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` روی هر کارگر تنظیم کن.
هرگز دو کارگر همزمان با یک کلید ربات را به‌روز نکن (تلگرام فقط یک webhook می‌پذیرد).
