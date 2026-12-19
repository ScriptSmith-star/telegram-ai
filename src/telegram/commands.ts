// ============================================================================
// Telegram command surface (Persian descriptions, ID-based permissions,
// two-step confirmation for destructive actions).
// ============================================================================

import type { Api } from 'grammy';
import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import type { PersonalityStore, CommunicationMode } from '../personality/dna';
import { COMMUNICATION_MODES } from '../personality/dna';
import type { EmotionStore, EmotionVector } from '../personality/emotions';
import { EMOTION_DIMENSIONS } from '../personality/emotions';
import type { BudgetManager } from '../ai/budget';
import type { AgentEvent } from './events';
import type { ActionExecutor } from './sender';
import { PermissionError, isOwner, resolveRole, requireRole, type ActorRole } from '../security/permissions';
import { categorizeEmoji, STICKER_CATEGORIES } from '../stickers/matcher';
import { toPersianDigits } from '../utils/persian';
import { now } from '../utils/time';
import type { Logger } from '../observability/logs';

export type CommandEvent = AgentEvent & { type: 'COMMAND'; command: string; args: string };

export interface CommandDeps {
  db: AppDb;
  config: AppConfig;
  personality: PersonalityStore;
  emotions: EmotionStore;
  budget: BudgetManager;
  executor: ActionExecutor;
  api?: Api;
  logger?: Logger;
}

const CONFIRM_TTL_MS = 5 * 60_000;

/** Persian labels for personality traits. */
const TRAIT_FA: Record<string, string> = {
  humor: 'طنز',
  sarcasm: 'کنایه',
  curiosity: 'کنجکاوی',
  confidence: 'اعتماد',
  friendliness: 'صمیمیت',
  creativity: 'خلاقیت',
  patience: 'صبر',
  directness: 'صراحت',
  playfulness: 'بازیگوشی',
  introversion: 'درون‌گرایی',
  independence: 'استقلال',
  chaos: 'آشوب',
  empathy: 'همدلی',
  formality: 'رسمیت',
};

async function reply(deps: CommandDeps, ev: CommandEvent, text: string): Promise<void> {
  await deps.executor.sendText(ev.chatId, text, ev.messageId);
}

async function liveTelegramAdmin(deps: CommandDeps, ev: CommandEvent): Promise<boolean> {
  if (ev.chatType === 'private') return false;
  if (!deps.api || !ev.from) return false;
  try {
    const admins = await deps.api.getChatAdministrators(ev.chatId);
    const hit = admins.some((a) => a.user.id === ev.from!.id);
    if (hit && ev.from) {
      await deps.db.setSetting(`admin_cache:${ev.chatId}:${ev.from.id}`, String(now()));
    }
    return hit;
  } catch {
    return false;
  }
}

async function roleFor(deps: CommandDeps, ev: CommandEvent): Promise<ActorRole> {
  if (!ev.from) return 'member';
  const telegramAdmin = await liveTelegramAdmin(deps, ev);
  return resolveRole(deps.db, deps.config, ev.from.id, {
    chatId: ev.chatId,
    telegramIsAdmin: telegramAdmin,
  });
}

/** Two-step confirmation for destructive commands. */
async function confirmGate(deps: CommandDeps, ev: CommandEvent, action: string): Promise<'confirmed' | 'pending' | 'denied'> {
  const key = `confirm:${ev.from?.id ?? '0'}:${action}`;
  const pendingRaw = await deps.db.getSetting(key);
  const ts = now();
  if (ev.args.trim() === 'confirm' && pendingRaw) {
    const expires = Number(pendingRaw);
    if (Number.isFinite(expires) && expires > ts) {
      await deps.db.setSetting(key, '');
      return 'confirmed';
    }
  }
  await deps.db.setSetting(key, String(ts + CONFIRM_TTL_MS));
  return 'pending';
}

function numArg(args: string): number | null {
  const m = /(-?\d+)/.exec(args.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

// ===========================================================================

export async function handleCommand(ev: CommandEvent, deps: CommandDeps): Promise<boolean> {
  const cmd = ev.command.toLowerCase();
  try {
    switch (cmd) {
      // ------------------------------------------------------- general
      case 'start':
      case 'help':
        await reply(deps, ev, HELP_TEXT);
        return true;
      case 'about':
        await reply(
          deps,
          ev,
          `من ${deps.config.botName} هستم؛ یک عضو دیجیتالی گروه‌ها با حافظه و شخصیت مستمر. ` +
            'رباتم، آدم نیستم — ولی سعی می‌کنم طبیعی باشم. برای جزئیات /help را بزن.',
        );
        return true;
      case 'status': {
        const snap = await deps.budget.snapshot();
        const groups = await deps.db.listGroups();
        await reply(
          deps,
          ev,
          `وضعیت ${deps.config.botName}\n` +
            `گروه‌ها: ${toPersianDigits(String(groups.length))}\n` +
            `حالت بودجه: ${snap.state}\n` +
            `درخواست امروز: ${toPersianDigits(String(snap.aiRequests))}/${toPersianDigits(String(snap.limits.aiRequests))}\n` +
            `باقی‌مانده: ${toPersianDigits(String(snap.remainingRequests))}`,
        );
        return true;
      }
      case 'personality': {
        const { dna, mode } = await deps.personality.load();
        const traits = Object.entries(dna.traits)
          .map(([k, v]) => `${TRAIT_FA[k] ?? k}: ${toPersianDigits(String(v))}`)
          .join(' · ');
        await reply(
          deps,
          ev,
          `شخصیت ${dna.nickname} (نسخه ${toPersianDigits(String(dna.version))}) — حالت ${mode}\n${traits}` +
            (dna.interests.length ? `\nعلاقه‌مندی‌ها: ${dna.interests.join('، ')}` : ''),
        );
        return true;
      }
      case 'mood': {
        const { emotions } = await deps.emotions.load();
        const parts = EMOTION_DIMENSIONS.slice(0, 8).map((d) => `${d}: ${toPersianDigits(String(Math.round(emotions[d])))}`);
        await reply(deps, ev, `حال درونی:\n${parts.join(' · ')}`);
        return true;
      }
      case 'energy': {
        const { emotions } = await deps.emotions.load();
        await reply(
          deps,
          ev,
          `انرژی: ${toPersianDigits(String(Math.round(emotions.energy)))} — شارژ اجتماعی: ${toPersianDigits(String(Math.round(emotions.socialBattery)))}`,
        );
        return true;
      }
      case 'interests': {
        const { dna } = await deps.personality.load();
        await reply(
          deps,
          ev,
          dna.interests.length ? `الان به اینا فکر می‌کنم:\n${dna.interests.map((i) => `• ${i}`).join('\n')}` : 'فعلاً چیز خاصی تو ذهنم نیست.',
        );
        return true;
      }
      case 'settings': {
        const flags = await deps.db.getAllFlags();
        const f = deps.config.features;
        await reply(
          deps,
          ev,
          'قابلیت‌های فعال:\n' +
            `حافظه: ${f.memory ? 'بله' : 'خیر'} — حافظه شخصی: ${f.personalMemory ? 'بله' : 'خیر'}\n` +
            `استیکر: ${f.stickers ? 'بله' : 'خیر'} — ری‌اکشن: ${f.reactions ? 'بله' : 'خیر'}\n` +
            `خودمختار: ${f.autonomous ? 'بله' : 'خیر'} — بازی: ${f.games ? 'بله' : 'خیر'}\n` +
            (Object.keys(flags).length ? `پرچم‌های اضافه: ${Object.entries(flags).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join('، ')}` : ''),
        );
        return true;
      }

      // ------------------------------------------------------- privacy
      case 'privacy': {
        const uid = ev.from ? String(ev.from.id) : '0';
        const p = await deps.db.getPrivacy(uid);
        await reply(
          deps,
          ev,
          'حریم خصوصی تو:\n' +
            `حافظه شخصی: ${p && p.memory_opt_out === 1 ? 'خاموش' : 'روشن'}\n` +
            `توقف موقت: ${p && p.paused === 1 ? 'فعال' : 'غیرفعال'}\n\n` +
            'دستورات: /memory_on · /memory_off · /pause_me · /resume_me · /my_memories · /export_me · /forget_me',
        );
        return true;
      }
      case 'memory_status': {
        const uid = ev.from ? String(ev.from.id) : null;
        const total = await deps.db.countMemories();
        const mine = uid ? await deps.db.countMemories({ userId: uid }) : 0;
        await reply(
          deps,
          ev,
          `کل خاطره‌ها: ${toPersianDigits(String(total))}\nخاطره‌های مرتبط با تو: ${toPersianDigits(String(mine))}\n` +
            `حافظه خاموش/روشن: ${deps.config.features.memory ? 'فعال' : 'غیرفعال'}`,
        );
        return true;
      }
      case 'my_memories': {
        const uid = ev.from ? String(ev.from.id) : null;
        if (!uid) {
          await reply(deps, ev, 'برای این دستور پیام مستقیم بده.');
          return true;
        }
        const rows = await deps.db.listMemories({ userId: uid, limit: 10 });
        if (rows.length === 0) {
          await reply(deps, ev, 'فعلاً چیزی از تو ذخیره نکردم.');
          return true;
        }
        await reply(deps, ev, rows.map((r, i) => `${toPersianDigits(String(i + 1))}. ${r.content}`).join('\n'));
        return true;
      }
      case 'remember': {
        const uid = ev.from ? String(ev.from.id) : null;
        const text = ev.args.trim();
        if (!uid || !text) {
          await reply(deps, ev, 'مثال: /remember فردا جلسه دارم');
          return true;
        }
        const isPrivate = ev.chatType === 'private';
        await deps.db.insertMemory({
          id: `mem_cmd_${now()}_${uid.slice(-4)}`,
          scope: isPrivate ? 'PRIVATE_USER' : 'GROUP_USER',
          groupId: isPrivate ? null : ev.chatId,
          userId: uid,
          type: 'long_term',
          content: text.slice(0, 500),
          sourceRef: `cmd:${ev.chatId}:${ev.messageId}`,
          sourceChatId: ev.chatId,
          importance: 0.85,
          confidence: 1,
          verified: true,
          tags: ['explicit'],
          expiresAt: null,
        });
        await reply(deps, ev, 'ثبت شد؛ فراموشش نمی‌کنم ✅');
        return true;
      }
      case 'forget': {
        const uid = ev.from ? String(ev.from.id) : null;
        const q = ev.args.trim().toLowerCase();
        if (!uid || !q) {
          await reply(deps, ev, 'مثال: /forget جلسه فردا');
          return true;
        }
        const rows = await deps.db.listMemories({ userId: uid, limit: 100 });
        let deleted = 0;
        for (const r of rows) {
          if (r.content.toLowerCase().includes(q)) {
            await deps.db.deleteMemory(r.id);
            deleted++;
          }
        }
        await reply(
          deps,
          ev,
          deleted > 0
            ? `${toPersianDigits(String(deleted))} مورد پاک شد.`
            : 'چیزی با این عبارت پیدا نکردم.',
        );
        return true;
      }
      case 'forget_me': {
        const gate = await confirmGate(deps, ev, 'forget_me');
        if (gate === 'pending') {
          await reply(deps, ev, 'مطمئنی؟ برای حذف همهٔ داده‌های خودت: /forget_me confirm');
          return true;
        }
        if (gate === 'denied') return true;
        const uid = ev.from ? String(ev.from.id) : null;
        if (!uid) return true;
        const n = await deps.db.deleteMemoriesOfUser(uid);
        await deps.db.addDeletionJob('user', uid);
        await deps.db.addAudit({ actorId: uid, actorKind: 'user', action: 'forget_me', detail: `deleted=${n}` });
        await reply(deps, ev, `همهٔ خاطره‌هایت پاک شد (${toPersianDigits(String(n))} مورد) 🧹`);
        return true;
      }
      case 'export_me': {
        const uid = ev.from ? String(ev.from.id) : null;
        if (!uid) return true;
        const memories = await deps.db.listMemories({ userId: uid, limit: 100 });
        const privacy = await deps.db.getPrivacy(uid);
        const payload = {
          userId: uid,
          exportedAt: new Date(now()).toISOString(),
          privacy: privacy ?? null,
          memories: memories.map((m) => ({
            id: m.id,
            scope: m.scope,
            type: m.type,
            content: m.content,
            createdAt: m.created_at,
          })),
        };
        const json = JSON.stringify(payload, null, 2);
        await reply(deps, ev, json.length > 3500 ? json.slice(0, 3500) + '\n…' : json);
        return true;
      }
      case 'memory_on':
      case 'memory_off': {
        const uid = ev.from ? String(ev.from.id) : null;
        if (!uid) return true;
        const optOut = cmd === 'memory_off' ? 1 : 0;
        await deps.db.setPrivacy(uid, { memory_opt_out: optOut });
        await reply(deps, ev, optOut ? 'حافظه شخصی‌ات خاموش شد.' : 'حافظه شخصی‌ات روشن شد.');
        return true;
      }
      case 'pause_me':
      case 'resume_me': {
        const uid = ev.from ? String(ev.from.id) : null;
        if (!uid) return true;
        const paused = cmd === 'pause_me' ? 1 : 0;
        await deps.db.setPrivacy(uid, { paused });
        await reply(deps, ev, paused ? 'باشه، فعلاً بهت کاری ندارم 👋' : 'برگشتم.');
        return true;
      }
      case 'feedback': {
        const n = numArg(ev.args);
        if (n === null || n < 1 || n > 5) {
          await reply(deps, ev, 'مثال: /feedback 4');
          return true;
        }
        await deps.db.addAudit({
          actorId: ev.from ? String(ev.from.id) : null,
          actorKind: 'user',
          action: 'feedback',
          detail: String(n),
        });
        await reply(deps, ev, 'مرسی! ثبت شد 🙏');
        return true;
      }
      case 'game':
      case 'stopgame':
        await handleGame(ev, deps, cmd);
        return true;

      // --------------------------------------------------------- admin
      case 'setup':
      case 'enable':
      case 'disable':
      case 'quiet':
      case 'resume':
      case 'activity':
      case 'personality_mode':
      case 'humor':
      case 'sarcasm':
      case 'directness':
      case 'stickers':
      case 'reactions':
      case 'autonomous':
      case 'quiet_hours':
      case 'group_memory':
      case 'reset_group_memory':
      case 'stats':
      case 'budget':
      case 'language':
      case 'group_settings':
      case 'add_sticker':
      case 'remove_sticker':
      case 'tag_sticker':
        await handleAdminCommand(ev, deps, cmd);
        return true;

      // ---------------------------------------------------------- owner
      case 'owner':
      case 'health':
      case 'providers':
      case 'provider_status':
      case 'usage':
      case 'system_status':
      case 'maintenance':
      case 'feature_flags':
      case 'personality_backup':
      case 'personality_restore':
      case 'reset_personality':
      case 'cache_clear':
      case 'diagnostics':
        await handleOwnerCommand(ev, deps, cmd);
        return true;

      default:
        // Unknown command — stay silent in groups, helpful in private.
        if (ev.chatType === 'private') {
          await reply(deps, ev, 'دستور ناشناخته است؛ /help را ببین.');
        }
        return true;
    }
  } catch (err) {
    if (err instanceof PermissionError) {
      await reply(deps, ev, 'این دستور برای تو مجاز نیست ❌');
      return true;
    }
    deps.logger?.error('command_error', { cmd, error: String(err) });
    await reply(deps, ev, 'یه مشکلی پیش اومد؛ بعداً دوباره امتحان کن.');
    return true;
  }
}

// ------------------------------------------------------------------- admin

async function handleAdminCommand(ev: CommandEvent, deps: CommandDeps, cmd: string): Promise<void> {
  const role = await roleFor(deps, ev);
  requireRole(role, 'admin');
  const { db } = deps;
  const isPrivate = ev.chatType === 'private';

  switch (cmd) {
    case 'setup': {
      if (isPrivate) throw new PermissionError('group only', 'admin');
      await db.upsertGroup({ id: ev.chatId, consent: 1, enabled: 1, last_activity_at: now() });
      await db.addConsent(ev.chatId, ev.from ? String(ev.from.id) : '0', 'setup');
      await db.addAudit({ actorId: ev.from ? String(ev.from.id) : null, action: 'group_setup', target: ev.chatId });
      await reply(deps, ev, 'گروه تنظیم شد ✅\nیادگیری فعال است؛ اعضا می‌توانند با /privacy وضعیت خودشان را ببینند.');
      return;
    }
    case 'group_settings': {
      const g = await db.getGroup(ev.chatId);
      const c = await db.getCulture(ev.chatId);
      await reply(
        deps,
        ev,
        'تنظیمات گروه:\n' +
          `فعال: ${g?.enabled ? 'بله' : 'خیر'} — یادگیری: ${g?.consent ? 'بله' : 'خیر'} — خودمختار: ${g?.autonomous_enabled ? 'بله' : 'خیر'}\n` +
          (c
            ? `طنز: ${toPersianDigits(String(c.humor_level))} — کنایه: ${toPersianDigits(String(c.sarcasm_level))} — مشارکت: ${toPersianDigits(String(c.engagement_level))}`
            : 'فرهنگ گروه هنوز ساخته نشده.'),
      );
      return;
    }
    case 'enable':
    case 'quiet': {
      await db.upsertGroup({ id: ev.chatId, enabled: 1, last_activity_at: now() });
      await reply(deps, ev, 'دوباره فعال شدم.');
      return;
    }
    case 'disable': {
      await db.upsertGroup({ id: ev.chatId, enabled: 0 });
      await reply(deps, ev, 'خاموش شدم؛ پیام‌ها را نادیده می‌گیرم.');
      return;
    }
    case 'resume': {
      await db.upsertGroup({ id: ev.chatId, enabled: 1 });
      await reply(deps, ev, 'ادامه می‌دم.');
      return;
    }
    case 'activity': {
      const n = numArg(ev.args);
      if (n === null || n < 0 || n > 100) {
        await reply(deps, ev, 'مثال: /activity 30 (بین ۰ تا ۱۰۰)');
        return;
      }
      const c = (await db.getCulture(ev.chatId)) ?? defaultCulture(ev.chatId);
      c.engagement_level = n;
      c.updated_at = now();
      await db.saveCulture(c);
      await reply(deps, ev, `سطح مشارکت روی ${toPersianDigits(String(n))} تنظیم شد.`);
      return;
    }
    case 'personality_mode': {
      const mode = ev.args.trim().toUpperCase() as CommunicationMode;
      if (!(COMMUNICATION_MODES as readonly string[]).includes(mode)) {
        await reply(deps, ev, `حالت‌ها: ${COMMUNICATION_MODES.join('، ')}`);
        return;
      }
      await deps.personality.setMode(mode);
      await db.addAudit({ actorId: ev.from ? String(ev.from.id) : null, action: 'personality_mode', detail: mode });
      await reply(deps, ev, `حالت ارتباطی روی ${mode} رفت.`);
      return;
    }
    case 'humor':
    case 'sarcasm': {
      const n = numArg(ev.args);
      if (n === null || n < 0 || n > 100) {
        await reply(deps, ev, 'مقدار بین ۰ تا ۱۰۰.');
        return;
      }
      const c = (await db.getCulture(ev.chatId)) ?? defaultCulture(ev.chatId);
      if (cmd === 'humor') c.humor_level = n;
      else c.sarcasm_level = n;
      c.updated_at = now();
      await db.saveCulture(c);
      await reply(deps, ev, 'تنظیم شد.');
      return;
    }
    case 'directness': {
      const n = numArg(ev.args);
      if (n === null || n < 0 || n > 100) {
        await reply(deps, ev, 'مقدار بین ۰ تا ۱۰۰.');
        return;
      }
      await deps.personality.setTraitValue('directness', n, 'admin_directness');
      await reply(deps, ev, 'صراحت شخصیت تنظیم شد.');
      return;
    }
    case 'stickers':
    case 'reactions': {
      const val = ev.args.trim().toLowerCase();
      if (!['on', 'off', '1', '0'].includes(val)) {
        await reply(deps, ev, `مثال: /${cmd} on`);
        return;
      }
      const on = val === 'on' || val === '1' ? '1' : '0';
      await db.setGroupSetting(ev.chatId, cmd, on);
      await reply(deps, ev, `${cmd === 'stickers' ? 'استیکر' : 'ری‌اکشن'}: ${on === '1' ? 'فعال' : 'غیرفعال'}`);
      return;
    }
    case 'autonomous': {
      const val = ev.args.trim().toLowerCase();
      const on = val === 'on' || val === '1';
      if (!['on', 'off', '1', '0'].includes(val)) {
        await reply(deps, ev, 'مثال: /autonomous on');
        return;
      }
      await db.upsertGroup({ id: ev.chatId, autonomous_enabled: on ? 1 : 0 });
      await reply(deps, ev, on ? 'فعالیت خودمختار روشن شد.' : 'فعالیت خودمختار خاموش شد.');
      return;
    }
    case 'quiet_hours': {
      const m = /(\d{1,2})\s*[-–]\s*(\d{1,2})/.exec(ev.args);
      if (!m) {
        await reply(deps, ev, 'مثال: /quiet_hours 23-7');
        return;
      }
      const start = Number(m[1]);
      const end = Number(m[2]);
      const c = (await db.getCulture(ev.chatId)) ?? defaultCulture(ev.chatId);
      c.quiet_hours = JSON.stringify([{ start, end }]);
      c.updated_at = now();
      await db.saveCulture(c);
      await reply(deps, ev, `ساعت سکوت: ${toPersianDigits(String(start))} تا ${toPersianDigits(String(end))}`);
      return;
    }
    case 'group_memory': {
      const val = ev.args.trim().toLowerCase();
      const on = val === 'on' || val === '1';
      if (!['on', 'off', '1', '0'].includes(val)) {
        await reply(deps, ev, 'مثال: /group_memory on');
        return;
      }
      await db.upsertGroup({ id: ev.chatId, consent: on ? 1 : 0 });
      await db.addConsent(
        ev.chatId,
        ev.from ? String(ev.from.id) : '0',
        on ? 'memory_enabled' : 'memory_disabled',
      );
      await db.addAudit({
        actorId: ev.from ? String(ev.from.id) : null,
        action: 'group_memory',
        target: ev.chatId,
        detail: on ? 'on' : 'off',
      });
      await reply(deps, ev, on ? 'یادگیری گروه فعال شد.' : 'یادگیری گروه متوقف شد؛ خاطره‌های قبلی باقی می‌مانند.');
      return;
    }
    case 'reset_group_memory': {
      const gate = await confirmGate(deps, ev, 'reset_group_memory');
      if (gate === 'pending') {
        await reply(deps, ev, 'همهٔ خاطره‌های این گروه پاک می‌شود. برای ادامه: /reset_group_memory confirm');
        return;
      }
      const n = await db.deleteMemoriesOfGroup(ev.chatId);
      await db.addAudit({
        actorId: ev.from ? String(ev.from.id) : null,
        action: 'reset_group_memory',
        target: ev.chatId,
        detail: `deleted=${n}`,
      });
      await reply(deps, ev, `${toPersianDigits(String(n))} خاطره از این گروه پاک شد.`);
      return;
    }
    case 'stats': {
      const since = now() - 24 * 3600_000;
      const msgCount = await db.countMessagesSince(ev.chatId, since);
      const memCount = await db.countMemories({ groupId: ev.chatId });
      const stickers = await db.listStickers({ groupScope: ev.chatId, limit: 1000 });
      await reply(
        deps,
        ev,
        `آمار گروه (۲۴ ساعت اخیر)\nپیام‌ها: ${toPersianDigits(String(msgCount))}\n` +
          `خاطره‌ها: ${toPersianDigits(String(memCount))}\nاستیکرهای گروه: ${toPersianDigits(String(stickers.length))}`,
      );
      return;
    }
    case 'budget': {
      const view = await deps.budget.dashboardView();
      await reply(
        deps,
        ev,
        `بودجه امروز (${view.date})\nحالت: ${view.state}\n` +
          `درخواست: ${toPersianDigits(String(view.aiRequests))}/${toPersianDigits(String(view.limits.aiRequests))}\n` +
          `توکن ورود: ${toPersianDigits(String(view.inputTokens))} — خروج: ${toPersianDigits(String(view.outputTokens))}`,
      );
      return;
    }
    case 'language': {
      const lang = ev.args.trim() || 'fa';
      await db.upsertGroup({ id: ev.chatId, language: lang.slice(0, 10) });
      await reply(deps, ev, `زبان گروه روی ${lang} تنظیم شد (فعلاً پشتیبانی اصلی: فارسی).`);
      return;
    }
    case 'add_sticker': {
      const sticker = ev.replySticker;
      if (!sticker) {
        await reply(deps, ev, 'روی یک استیکر ریپلای کن و دستور را بزن.');
        return;
      }
      const parts = ev.args.trim().split(/\s+/);
      const cat = (parts[0]?.toUpperCase() ?? categorizeEmoji(sticker.emoji)) as (typeof STICKER_CATEGORIES)[number];
      const category = (STICKER_CATEGORIES as readonly string[]).includes(cat) ? cat : 'RANDOM';
      const id = await db.insertSticker({
        fileId: sticker.fileId,
        fileUniqueId: sticker.fileUniqueId,
        setName: sticker.setName ?? null,
        emoji: sticker.emoji ?? null,
        stickerType: sticker.type ?? 'static',
        category,
        groupScope: ev.chatId,
        confidence: 1,
      });
      await reply(deps, ev, `ثبت شد (شناسه ${toPersianDigits(String(id))}، دسته ${category}).`);
      return;
    }
    case 'remove_sticker': {
      const id = numArg(ev.args);
      if (id === null) {
        await reply(deps, ev, 'مثال: /remove_sticker 12');
        return;
      }
      const s = await db.getSticker(id);
      if (!s || (s.group_scope !== '' && s.group_scope !== ev.chatId)) {
        await reply(deps, ev, 'استیکر پیدا نشد یا متعلق به گروه دیگری است.');
        return;
      }
      await db.deleteSticker(id);
      await reply(deps, ev, 'پاک شد.');
      return;
    }
    case 'tag_sticker': {
      const m = /^(\d+)\s+([A-Za-z_]+)$/.exec(ev.args.trim());
      if (!m) {
        await reply(deps, ev, 'مثال: /tag_sticker 12 SARCASM');
        return;
      }
      const id = Number(m[1]);
      const cat = m[2].toUpperCase();
      const s = await db.getSticker(id);
      if (!s || (s.group_scope !== '' && s.group_scope !== ev.chatId)) {
        await reply(deps, ev, 'استیکر پیدا نشد.');
        return;
      }
      if (!(STICKER_CATEGORIES as readonly string[]).includes(cat)) {
        await reply(deps, ev, `دسته‌ها: ${STICKER_CATEGORIES.join('، ')}`);
        return;
      }
      await db.updateStickerCategory(id, cat);
      await reply(deps, ev, `دسته به ${cat} تغییر کرد.`);
      return;
    }
    default:
      await reply(deps, ev, 'دستور ادمین ناشناخته.');
  }
}

// -------------------------------------------------------------------- owner

async function handleOwnerCommand(ev: CommandEvent, deps: CommandDeps, cmd: string): Promise<void> {
  const role = await roleFor(deps, ev);
  requireRole(role, 'owner');
  const { db, config } = deps;

  switch (cmd) {
    case 'owner':
      await reply(deps, ev, `مالک ربات: ${config.ownerId !== null ? toPersianDigits(String(config.ownerId)) : 'تنظیم نشده'} (با شناسه عددی)`);
      return;
    case 'health': {
      const providers = await db.listProviders();
      const healths = await Promise.all(providers.map((p) => db.getProviderHealth(p.id)));
      const lines = providers.map((p, i) => {
        const h = healths[i];
        const open = h && (h.circuit_open_until ?? 0) > now();
        return `• ${p.id}: ${p.enabled ? 'فعال' : 'غیرفعال'}${open ? ' (مدار باز)' : ''} — شکست‌ها: ${h?.consecutive_failures ?? 0}`;
      });
      const snap = await deps.budget.snapshot();
      await reply(deps, ev, `سلامت سیستم\nبودجه: ${snap.state}\nارائه‌دهندگان:\n${lines.length ? lines.join('\n') : 'هیچ‌کدام پیکربندی نشده'}`);
      return;
    }
    case 'providers': {
      const providers = await db.listProviders();
      if (providers.length === 0) {
        await reply(deps, ev, 'هنوز provider‌ای ثبت نشده. کلیدها را تنظیم کنید تا خودکار اضافه شوند.');
        return;
      }
      await reply(
        deps,
        ev,
        providers
          .map(
            (p) =>
              `• ${p.id} — ${p.enabled ? 'فعال' : 'غیرفعال'} — اولویت ${toPersianDigits(String(p.priority))} — ` +
              `رایگان: ${p.free_eligible ? 'تأییدشده' : 'نیاز به تأیید'} — مدل: ${p.model ?? '—'}`,
          )
          .join('\n'),
      );
      return;
    }
    case 'provider_status': {
      const providers = await db.listProviders();
      const lines: string[] = [];
      for (const p of providers) {
        const h = await db.getProviderHealth(p.id);
        lines.push(
          `• ${p.id}: شکست متوالی ${toPersianDigits(String(h?.consecutive_failures ?? 0))}، ` +
            `تأخیر میانگین ${toPersianDigits(String(Math.round(h?.avg_latency_ms ?? 0)))}ms` +
            ((h?.circuit_open_until ?? 0) > now() ? '، مدار باز' : ''),
        );
      }
      await reply(deps, ev, lines.length ? lines.join('\n') : 'داده‌ای نیست.');
      return;
    }
    case 'usage': {
      const view = await deps.budget.dashboardView();
      const usage = await db.listProviderUsage(view.date);
      const lines = usage.map(
        (u) =>
          `• ${u.provider_id}: ${toPersianDigits(String(u.requests))} درخواست، ` +
          `${toPersianDigits(String(u.input_tokens))}+${toPersianDigits(String(u.output_tokens))} توکن، ` +
          `${toPersianDigits(String(u.errors))} خطا`,
      );
      await reply(
        deps,
        ev,
        `مصرف امروز (${view.date}) — حالت ${view.state}\n${lines.length ? lines.join('\n') : 'هنوز مصرفی نشده.'}`,
      );
      return;
    }
    case 'system_status': {
      const offline = (await db.getSetting('system:offline')) === '1';
      const processed = await db.countProcessedUpdates();
      const messages = await db.countAllMessages();
      const flags = await db.getAllFlags();
      await reply(
        deps,
        ev,
        'وضعیت سیستم:\n' +
          `آفلاین: ${offline ? 'بله' : 'خیر'} — Zero Cost: ${config.zeroCostMode ? 'فعال' : 'غیرفعال'}\n` +
          `آپدیت‌های پردازش‌شده: ${toPersianDigits(String(processed))} — پیام‌های ذخیره‌شده: ${toPersianDigits(String(messages))}\n` +
          `پرچم‌ها: ${Object.entries(flags).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join('، ') || '—'}`,
      );
      return;
    }
    case 'maintenance': {
      const val = ev.args.trim().toLowerCase();
      if (!['on', 'off'].includes(val)) {
        await reply(deps, ev, 'مثال: /maintenance on');
        return;
      }
      await db.setSetting('system:offline', val === 'on' ? '1' : '0');
      await db.addAudit({ actorId: ev.from ? String(ev.from.id) : null, action: 'maintenance', detail: val });
      await reply(deps, ev, val === 'on' ? 'حالت تعمیرات: پردازش AI خاموش شد.' : 'سیستم برگشت به حالت عادی.');
      return;
    }
    case 'feature_flags': {
      const parts = ev.args.trim().split(/\s+/);
      if (parts.length === 2 && parts[0]) {
        const name = parts[0];
        const val = parts[1].toLowerCase();
        if (!['on', 'off'].includes(val)) {
          await reply(deps, ev, 'مثال: /feature_flags games off');
          return;
        }
        await db.setFlag(name, val === 'on');
        await db.addAudit({ actorId: ev.from ? String(ev.from.id) : null, action: 'feature_flag', target: name, detail: val });
        await reply(deps, ev, `پرچم ${name} روی ${val} رفت.`);
        return;
      }
      const flags = await db.getAllFlags();
      await reply(
        deps,
        ev,
        Object.keys(flags).length
          ? Object.entries(flags).map(([k, v]) => `${k}: ${v ? 'on' : 'off'}`).join('\n')
          : 'پرچم سفارشی‌ای ثبت نشده (پرچم‌های پیش‌فرض از env می‌آیند).',
      );
      return;
    }
    case 'personality_backup': {
      const { dna, mode } = await deps.personality.load();
      await deps.personality.snapshot('manual_backup');
      await reply(deps, ev, `نسخهٔ فعلی شخصیت (v${toPersianDigits(String(dna.version))}، حالت ${mode}) پشتیبان گرفته شد.`);
      return;
    }
    case 'personality_restore': {
      const n = numArg(ev.args);
      if (n === null) {
        await reply(deps, ev, 'مثال: /personality_restore 3');
        return;
      }
      const ok = await deps.personality.rollback(n);
      await reply(deps, ev, ok ? `به نسخه ${toPersianDigits(String(n))} برگشت.` : 'آن نسخه پیدا نشد.');
      return;
    }
    case 'reset_personality': {
      const gate = await confirmGate(deps, ev, 'reset_personality');
      if (gate === 'pending') {
        await reply(deps, ev, 'شخصیت به حالت اولیه برمی‌گردد. برای ادامه: /reset_personality confirm');
        return;
      }
      const dna = await deps.personality.reset();
      await db.addAudit({ actorId: ev.from ? String(ev.from.id) : null, action: 'reset_personality' });
      await reply(deps, ev, `ریست شد (v${toPersianDigits(String(dna.version))}).`);
      return;
    }
    case 'cache_clear': {
      await db.setSetting('telegram:bot_info', '');
      await db.purgeCooldowns();
      await reply(deps, ev, 'کش‌ها پاک شدند.');
      return;
    }
    case 'diagnostics': {
      const [memories, stickers, groups] = await Promise.all([
        db.countMemories(),
        db.listStickers({ limit: 1000 }),
        db.listGroups(),
      ]);
      await reply(
        deps,
        ev,
        'تشخیصی:\n' +
          `خاطره‌ها: ${toPersianDigits(String(memories))} — استیکرها: ${toPersianDigits(String(stickers.length))} — گروه‌ها: ${toPersianDigits(String(groups.length))}\n` +
          `نسخه پروژه: ${deps.config.environment}`,
      );
      return;
    }
    default:
      await reply(deps, ev, 'دستور مالک ناشناخته.');
  }
}

// -------------------------------------------------------------------- games

const RIDDLES: Array<{ q: string; a: string }> = [
  { q: 'چیزی است که هرچه بیشتر برداری، بزرگ‌تر می‌شود؟', a: 'گودال' },
  { q: 'کدام حیوان ۲ حرف دارد و در خانه نگه‌اش می‌داریم؟', a: 'گربه' },
  { q: 'چیزی است که هیچ‌وقت نمی‌شکند، ولی همیشه شکسته می‌شود؟', a: 'سکوت' },
  { q: 'یکی از اینا فرق داره: سیب، موز، خیار. کدوم؟', a: 'خیار' },
];

async function handleGame(ev: CommandEvent, deps: CommandDeps, cmd: string): Promise<void> {
  const { db, config } = deps;
  if (!config.features.games) {
    await reply(deps, ev, 'بازی‌ها خاموش‌اند.');
    return;
  }
  if (cmd === 'stopgame') {
    await db.closeGameSession(ev.chatId);
    await reply(deps, ev, 'بازی تمام شد.');
    return;
  }
  const existing = await db.getGameSession(ev.chatId);
  if (existing && existing.expires_at > now()) {
    await reply(deps, ev, 'یک بازی دیگر در جریان است؛ برای پایان: /stopgame');
    return;
  }
  const riddle = RIDDLES[Math.floor(Math.random() * RIDDLES.length)]!;
  await db.upsertGameSession({
    groupId: ev.chatId,
    kind: 'riddle',
    state: JSON.stringify({ answer: riddle.a.toLowerCase(), q: riddle.q }),
    score: '{}',
    hostUserId: ev.from ? String(ev.from.id) : null,
    expiresInMs: 15 * 60_000,
  });
  await reply(deps, ev, `معما 🧩\n${riddle.q}\n(جوابت را بفرست؛ /stopgame برای پایان)`);
}

/** Called for plain messages when a game session is active. Returns handled?. */
export async function tryGameAnswer(ev: AgentEvent, deps: CommandDeps): Promise<boolean> {
  if (!ev.text || ev.chatType === 'private') return false;
  const { db } = deps;
  const session = await db.getGameSession(ev.chatId);
  if (!session || session.expires_at <= now()) return false;
  if (!ev.from || ev.isBot) return false;
  let state: { answer?: string };
  try {
    state = JSON.parse(session.state) as { answer?: string };
  } catch {
    return false;
  }
  if (!state.answer) return false;
  const given = ev.text.trim().toLowerCase();
  if (given === state.answer || state.answer.includes(given) && given.length > 2) {
    await db.addGameScore(ev.chatId, String(ev.from.id), 'riddle', 1);
    await db.closeGameSession(ev.chatId);
    await deps.executor.sendText(ev.chatId, `آفرین! درست بود 🎉 ${ev.from.first_name ?? ''}`, ev.messageId);
    return true;
  }
  return false;
}

// -------------------------------------------------------------------- utils

function defaultCulture(groupId: string) {
  return {
    group_id: groupId,
    formality: 10,
    humor_level: 75,
    sarcasm_level: 60,
    sticker_frequency: 70,
    avg_message_length: 24,
    engagement_level: 25,
    active_hours: '[]',
    common_expressions: '[]',
    inside_jokes: '[]',
    preferred_topics: '[]',
    quiet_hours: '[]',
    updated_at: now(),
  };
}

export const HELP_TEXT =
  'دستورات من:\n\n' +
  'عام:\n' +
  '/start · /help · /about · /status\n' +
  '/personality · /mood · /energy · /interests · /settings\n' +
  '/privacy · /memory_status · /my_memories\n' +
  '/remember متن · /forget عبارت · /forget_me · /export_me\n' +
  '/memory_on · /memory_off · /pause_me · /resume_me\n' +
  '/feedback 1..5 · /game · /stopgame\n\n' +
  'ادمین گروه:\n' +
  '/setup · /group_settings · /enable · /disable · /quiet · /resume\n' +
  '/activity 0..100 · /personality_mode · /humor · /sarcasm · /directness\n' +
  '/stickers on|off · /reactions on|off · /autonomous on|off\n' +
  '/quiet_hours 23-7 · /group_memory on|off · /reset_group_memory\n' +
  '/stats · /budget · /language · /add_sticker · /remove_sticker · /tag_sticker\n\n' +
  'مالک:\n' +
  '/owner · /health · /providers · /provider_status · /usage · /system_status\n' +
  '/maintenance on|off · /feature_flags · /personality_backup\n' +
  '/personality_restore n · /reset_personality · /cache_clear · /diagnostics';

export type { EmotionVector };
