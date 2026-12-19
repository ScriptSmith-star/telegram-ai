# راهنمای استقرار PROJECT ANIMA (قدم‌به‌قدم، برای مبتدی)

هدف: ربات را **رایگان** روی Cloudflare Workers بالا بیاوری.
هر مرحله را همان‌طور که نوشته انجام بده. اگر جایی گیر کردی،
[TROUBLESHOOTING_FA.md](./TROUBLESHOOTING_FA.md) را ببین.

## چه چیزهایی لازم داری؟ (۵ دقیقه)

1. یک حساب Cloudflare رایگان — <https://dash.cloudflare.com/signup>
2. یک اکانت GitHub (برای اتصال کد) — <https://github.com/signup>
3. یک ربات تلگرام از @BotFather — در بخش ۳
4. یک کلید API رایگان (Groq یا OpenRouter یا Gemini) — در بخش ۴

> هیچ کارت اعتباری، VPS، GPU یا دامنهٔ جداگانه لازم نیست.

## ۱) نصب ابزارها روی کامپیوتر

پیش‌نیاز: Node.js نسخه ۲۲ یا بالاتر.

```bash
node -v          # باید v22.x یا بالاتر بدهد
npm install
npx tsc --noEmit # باید بدون خطا تمام شود
npx vitest run   # تست‌ها باید پاس شوند
```

## ۲) ساخت ربات تلگرام

1. در تلگرام به @BotFather برو.
2. دستور `/newbot` را بزن و نام و یوزرنیم را وارد کن.
3. یک کلید مثل `1234567890:AA...` به تو می‌دهد — **آن را نگه دار**.
   - این کلید را هرگز در چت یا گیت‌های عمومی نگذار.

## ۳) فعال‌سازی رویدادها

در @BotFather: دستور `/setprivacy` → رباتت را انتخاب کن → `Disable`
(تا ربات همهٔ پیام‌های گروه را ببیند).

## ۴) ساخت حساب ارائه‌دهنده و کلید (یکی کافی است)

- **Groq (پیشنهادی، رایگان)**: <https://console.groq.com> → API Keys → Create.
  مدل پیش‌فرض: `llama-3.3-70b-versatile`.
  (کوئوتا و مدل‌ها را از مستندات رسمی Groq تأیید کن.)
- **OpenRouter (رایگان‌ها)**: <https://openrouter.ai> → Keys. مدل‌های `:free` را در
  `OPENROUTER_MODEL` بگذار.
- **Gemini**: <https://aistudio.google.com> → Get API key.
  (نیازمند تأیید نرخ و مدل از مستندات رسمی Google.)
- **سلام (اختیاری، پیش‌فرض)**: نیازمند توافق‌نامهٔ سرویس و اتصال سازمانی.

مبلغ $0 ماهانه با هر کدام از گزینه‌های رایگان حفظ می‌شود تا سقف‌های Zero Cost را رد نکنی.

## ۵) ساخت پایگاه‌داده D1

```bash
npx wrangler login
npx wrangler d1 create anima-db
```

خروجی را کپی کن؛ باید بخش `d1_databases` در `wrangler.jsonc` شبیه این شود
(با شناسه‌ای که خودت ساختی):

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "anima-db", "database_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" }
]
```

## ۶) اجرای مهاجرت دیتابیس

```bash
npx wrangler d1 migrations apply anima-db --remote
```

## ۷) تنظیم متغیرها

الف) یک نسخه از نمونه بساز:

```bash
cp .dev.vars.example .dev.vars
```

ب) در داشبورد Cloudflare: Workers & Pages → anima → Settings → Variables and Secrets

متغیرهای **Secret** (در بخش Secrets):

| نام | مقدار |
|---|---|
| `TELEGRAM_BOT_TOKEN` | کلید BotFather |
| `DASHBOARD_TOKEN` | یک رشته تصادفی بلند، مثلاً خروجی: `openssl rand -hex 24` |
| `GROQ_API_KEY` | کلید Groq (یا هر ارائه‌دهندهٔ دیگر) |

متغیرهای **Plain text** (مهم‌ترین‌ها):

| نام | مقدار پیش‌فرض | توضیح |
|---|---|---|
| `OWNER_ID` | شناسهٔ عددی خودت | از @userinfobot |
| `ZERO_COST_MODE` | `true` | فقط ارائه‌دهندگان رایگان |
| `ALLOWED_USERS` | `owner` | دسترسی داشبورد: `owner` یا لیست id با ویرگول |
| `ENVIRONMENT` | `production` | محیط اجرا |

> فهرست کامل متغیرها: `.dev.vars.example` و `DECISIONS.md`.

## ۸) انتشار (Deploy)

```bash
npx wrangler deploy
```

خروجی چیزی مثل این است:

```
✨ Successfully published your Worker configuration:
  https://anima.<your-subdomain>.workers.dev
```

این آدرس را کپی کن.

## ۹) ثبت Webhook در تلگرام

```bash
curl "https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook" \
  -d "url=https://anima.<your-subdomain>.workers.dev/webhook" \
  -d "secret_token=<YOUR_WEBHOOK_SECRET>"
```

`YOUR_WEBHOOK_SECRET` همان `WEBHOOK_SECRET` است که در تنظیمات Worker گذاشته‌ای
(اگر خالی گذاشتی، بهتر است یکی بسازی: `openssl rand -hex 24`).

بررسی:

```bash
curl "https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo"
```

باید `pending_update_count: 0` و بدون `last_error_message` ببینی.

## ۱۰) فعال‌سازی کرون‌ها (زمان‌بندی)

در `wrangler.jsonc` از قبل دو زمان‌بندی هست:

- هر ۵ دقیقه: نگه‌داری (پاک‌سازی و ...)
- ساعت ۰۳:۲۰ به وقت کارگر: موتور رویا (Dream)

برای فعال‌سازی، فقط کافی است یک بار دیگر `npx wrangler deploy` بزنی.

## ۱۱) تست سریع

1. به رباتت `/start` در چت خصوصی بزن → باید جواب فارسی بگیرد.
2. در یک گروه ربات را اضافه کن و `/group_memory on` بزن.
3. حرفی بزن که ربات به آن پاسخ بدهد (مثلاً نامش را صدا کن).
4. داشبورد: `https://anima.<your-subdomain>.workers.dev/dashboard/` را باز کن و
   `Bearer <DASHBOARD_TOKEN>` را وارد کن.

## ۱۲) تنظیم محلی (اختیاری)

```bash
npx wrangler dev          # اجرای محلی
npx wrangler dev --local  # با D1 محلی
```

نکته: webhook تلگرام به آدرس عمومی نیاز دارد؛ برای تست محلی از
`npx cloudflared tunnel --url http://localhost:8787` یا `wrangler dev` با آدرس عمومی استفاده کن.

## به‌روزرسانی بعدی

```bash
git pull
npm install
npx tsc --noEmit && npx vitest run
npx wrangler d1 migrations apply anima-db --remote   # اگر migration جدید بود
npx wrangler deploy
```

## حذف کامل (اگر خواستی)

1. در BotFather: `/deletebot`
2. در داشبورد Cloudflare: Worker و D1 را حذف کن.
3. کلیدهای API را در پنل ارائه‌دهنده revoke کن.
