# راهنمای مستندات PROJECT ANIMA (فارسی)

به پروژهٔ PROJECT ANIMA خوش آمدی! این پوشه همهٔ مستندات را به زبان ساده و فارسی دارد.
اگر تازه‌کار هستی، **از همین صفحه شروع کن**.

## نقشهٔ راه

| فایل | چه چیزی یاد می‌گیری؟ | مناسب چه کسی؟ |
|---|---|---|
| [ARCHITECTURE_FA.md](./ARCHITECTURE_FA.md) | بخش‌های مختلف ربات و نحوهٔ کار آن | همه |
| [DEPLOYMENT_FA.md](./DEPLOYMENT_FA.md) | قدم‌به‌قدم استقرار روی Cloudflare Workers (رایگان) | مبتدی |
| [INTEGRATIONS_FA.md](./INTEGRATIONS_FA.md) | ساخت حساب، گرفتن کلید API و افزودن ارائه‌دهندگان | همه |
| [SECURITY_FA.md](./SECURITY_FA.md) | کلیدهای امن، Webhook امن و محافظت از خود ربات | متوسط |
| [PRIVACY_FA.md](./PRIVACY_FA.md) | چه داده‌ای ذخیره می‌شود، چگونه حذف می‌شود و چه حقوقی داری | همه |
| [DASHBOARD_FA.md](./DASHBOARD_FA.md) | راهنمای داشبورد فارسی RTL | همه |
| [TESTING_FA.md](./TESTING_FA.md) | نحوهٔ اجرای تست‌ها بدون پرداخت هزینه | توسعه‌دهنده |
| [OPERATIONS_FA.md](./OPERATIONS_FA.md) | مشاهدهٔ لاگ‌ها، بودجه و سلامت سرویس | نگه‌داری |
| [TROUBLESHOOTING_FA.md](./TROUBLESHOOTING_FA.md) | رفع مشکلات رایج | همه |
| [ROADMAP_FA.md](./ROADMAP_FA.md) | نقشهٔ راه آینده | همه |

مستندات انگلیسی کوتاه: [DECISIONS.md](../DECISIONS.md)، [API_REFERENCES.md](../API_REFERENCES.md)،
[LIMITATIONS.md](../LIMITATIONS.md)، [ROADMAP.md](../ROADMAP.md)، [CHANGELOG.md](../CHANGELOG.md) و
[CREDITS.md](../CREDITS.md).

## خلاصهٔ یک‌خطی پروژه

رباتی دائمی برای گروه‌ها و چت‌های تلگرام که با فارسی طبیعی صحبت می‌کند، وقتی لازم نباشد ساکت می‌ماند،
حافظهٔ چندلایه دارد، رفتار شخصیتش ثابت است و با حداقل هزینه (پیش‌فرض Zero Cost) روی Workers اجرا می‌شود.

## منابع رسمی موردنیاز (برای تأیید نهایی)

- مستندات Cloudflare Workers: <https://developers.cloudflare.com/workers/>
- مستندات Cloudflare D1: <https://developers.cloudflare.com/d1/>
- مستندات تلگرام Bot API: <https://core.telegram.org/bots/api>
- مستندات grammY: <https://grammy.dev>

> نکته: در این پروژه نسخهٔ بسته‌ها و قراردادهای API از ثبت npm استخراج شده‌اند؛ کوئوتا و مدل‌های
> ارائه‌دهندگان رایگان **نیازمند تأیید مستندات رسمی خودِ ارائه‌دهنده** هستند (به API_REFERENCES.md ببین).
