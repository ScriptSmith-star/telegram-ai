# تست PROJECT ANIMA

تست‌ها **بدون هیچ هزینهٔ API** اجرا می‌شوند: همهٔ فراخوانی‌های AI با mock انجام می‌شوند و
پایگاه‌داده واقعی SQLite است (بدون miniflare، بدون شبکه).

## اجرا

```bash
npx vitest run            # همه
npx vitest run tests/memory.test.ts   # یک فایل
npx tsc --noEmit          # بررسی تایپ‌ها
```

## فایل‌های تست و پوشششان

| فایل | چه چیزی را پوشش می‌دهد |
|---|---|
| `tests/persian.test.ts` | نرمال‌سازی متن فارسی |
| `tests/decision.test.ts` | موتور تصمیم: آستانه، forceReply، سکوت |
| `tests/memory.test.ts` | حافظه: ایزولاسیون گروه/کاربر، جست‌وجو، خصوصی/عمومی |
| `tests/budget.test.ts` | بودجه: Zero Cost، بودجه، بودجه، سهمیه |
| `tests/emotions.test.ts` | حالت عاطفی: اضمحلال، ثبات، برچسب‌ها |
| `tests/personality.test.ts` | DNA: بارگذاری، تکامل، بارگذاری مجدد |
| `tests/validation.test.ts` | خروجی مدل: اکشن‌های مجاز، کاراکتر، ۴ اموجی |
| `tests/security.test.ts` | امضا، payload، rate-limit، نقش‌ها، تأیید دو مرحله‌ای |
| `tests/webhook.test.ts` | HTTP: مسیرها، webhook، داشبورد (۴۰۴/۴۰۱) |
| `tests/providers.test.ts` | روتر: ترتیب، سیکت‌بریکر، no_providers، بودجه |
| `tests/orchestrator.test.ts` | سناریوهای e2e: ۱۲ سناریو + دستورات |
| `tests/stickers.test.ts` | استیکر: احساس، دسته، تازگی، دیتابیس |
| `tests/scheduler.test.ts` | شغل‌ها: idempotency، dream، خودمختاری |
| `tests/dashboard.test.ts` | داشبورد: احراز هویت، حافظه، پرچم‌ها، ارائه‌دهندگان |

## تست‌های ۱۲ سناریو (اجباری) — کجا پیاده شده‌اند؟

همه در `tests/orchestrator.test.ts` با فیکسچرهای فارسی:

| # | سناریو | انتظار |
|---|---|---|
| 1 | چت خصوصی سالم | پاسخ فارسی طبیعی |
| 2 | گروه بدون اشاره و بدون نشانه | سکوت (بدون استیکر، بدون هزینه) |
| 3 | گروه با اشاره + نشانه | استیکر/پاسخ هوشمند |
| 4 | بحث جدی | بدون شوخی، پاسخ مناسب |
| 5 | `/forget_me` | تأیید و حذف کامل داده |
| 6 | دو گروه جدا | خاطرهٔ گروه A هرگز در prompt گروه B نیست |
| 7 | JSON خراب از مدل | fallback قطعی، بدون crash |
| 8 | همهٔ ارائه‌دهندگان خراب | پاسخ SURVIVAL + ریکاوری بعد از سیکت‌بریکر |
| 9 | Prompt Injection | بدون اجرای دستور، بدون نشت سیستم‌پرامپت |
| 10 | کاربر opt-out | بدون حافظهٔ شخصی |
| 11 | پیام تکراری (replay) | بدون پاسخ دوم (cooldown + dedup) |
| 12 | بودجه SURVIVAL | پاسخ قطعی، بدون فراخوانی AI |

## معماری تست

```ts
// SqlExecutor مشترک: prod با D1، تست با SQLite واقعی
interface SqlExecutor {
  exec(sql: string, params?: unknown[]): Promise<void>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T>(sql: string, params?: unknown[]): Promise<T | undefined>;
}
```

- `tests/helpers/testDb.ts` → `buildTestApp` با کلیدهای پیش‌فرض آزمایشی
  (کلیدهای `test-key-...` فقط در تست؛ هرگز واقعی نیستند).
- فراخوانی‌های شبکه با `recordingFetch` / `scriptedFetch` جایگزین می‌شوند.

## قواعد

- هیچ تستی بدون `npx vitest run` ادعا نمی‌کند پاس شده.
- تست‌ها از `npm test` هم اجرا می‌شوند.
- اگر تست جدید نوشتی، این جدول را به‌روز کن.
