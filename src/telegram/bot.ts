// ============================================================================
// grammY wiring: Bot/Api construction (webhook mode, no long polling).
// Bot info is cached in D1 to avoid a getMe call on every isolate.
// ============================================================================

import { Bot } from 'grammy';
import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';

export interface BotHandle {
  bot: Bot;
  username: string;
}

const BOT_INFO_CACHE_KEY = 'telegram:bot_info';

type BotOptions = NonNullable<ConstructorParameters<typeof Bot>[1]>;
type BotInfo = NonNullable<BotOptions['botInfo']>;

export async function createBotHandle(config: AppConfig, db: AppDb): Promise<BotHandle | null> {
  if (!config.telegramBotToken) return null;

  let botInfo: BotInfo | undefined;
  try {
    const raw = await db.getSetting(BOT_INFO_CACHE_KEY);
    if (raw && raw.length > 2) botInfo = JSON.parse(raw) as BotInfo;
  } catch {
    botInfo = undefined;
  }

  const bot = new Bot(config.telegramBotToken, botInfo ? { botInfo } : {});
  let username: string = botInfo?.username ?? '';

  if (!username) {
    try {
      await bot.init();
      const me = bot.botInfo;
      username = me.username ?? '';
      // Persist the full bot info (all fields) for future isolates.
      await db.setSetting(BOT_INFO_CACHE_KEY, JSON.stringify(me));
    } catch {
      // Offline/dev without token reachability: mention detection based on
      // the username degrades gracefully; id-based logic still works.
      username = '';
    }
  }

  return { bot, username };
}
