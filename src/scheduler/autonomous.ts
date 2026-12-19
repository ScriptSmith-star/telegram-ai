// ============================================================================
// Autonomous behavior — bounded, consent-gated, budget-aware group activity.
// Never sends private messages; never interrupts quiet hours; at most one
// autonomous message per group per AUTONOMOUS_COOLDOWN_MS.
// ============================================================================

import type { SchedulerDeps } from './jobs';
import { buildSystemPrompt, buildConversationMessages } from '../ai/prompts';
import { parseStructuredOutput, postProcessOutgoing, stripForbiddenPhrases, isAllowedAction } from '../ai/validation';
import { sanitizeOutgoing } from '../utils/persian';
import { isWithinQuietHours, now } from '../utils/time';
import type { HourRange } from '../utils/time';

export const AUTONOMOUS_COOLDOWN_MS = 6 * 3600_000;
/** Minimum gap since the last bot message before we may self-start. */
export const MIN_SINCE_LAST_BOT_MS = 2 * 3600_000;

const OPENERS = [
  'یه سؤال ذهنم رو درگیر کرده… نظر شماها چیه؟',
  'یه چیزی تو گذشته یادم مونده بود بگم:',
  'هوا خوبه، حوصله یه بحث سبک ندارید؟ 😄',
];

export async function autonomousCheck(deps: SchedulerDeps): Promise<void> {
  const { db, config, budget, router, emotions, personality, logger } = deps;
  if (!config.features.autonomous) return;

  const ts = now();
  const groups = await db.listActiveGroupIds();

  for (const groupId of groups.slice(0, 20)) {
    const group = await db.getGroup(groupId);
    if (!group || group.autonomous_enabled !== 1 || group.enabled !== 1 || group.consent !== 1) continue;

    // Per-group cooldown + gap since last bot message.
    if ((await db.getCooldown('auto', groupId)) !== null) continue;
    const recent = await db.getRecentMessages(groupId, 30);
    let lastBotAt: number | null = null;
    let recentHuman = 0;
    for (const m of recent) {
      if (m.is_bot === 1) lastBotAt = Math.max(lastBotAt ?? 0, m.created_at);
      else if (ts - m.created_at < 6 * 3600_000) recentHuman++;
    }
    if (lastBotAt !== null && ts - lastBotAt < MIN_SINCE_LAST_BOT_MS) continue;
    // Do not poke dead groups: require some activity in the last 48h.
    const activity = await db.countMessagesSince(groupId, ts - 48 * 3600_000);
    if (activity < 5) continue;

    const snap = await budget.snapshot();
    if (snap.state !== 'NORMAL' && snap.state !== 'ECONOMY') continue;

    const culture = await db.getCulture(groupId);
    const quiet: HourRange[] = culture ? JSON.parse(culture.quiet_hours || '[]') : [];
    if (isWithinQuietHours(quiet, ts, group.timezone)) continue;

    // Bounded randomness: ~30% of eligible checks per group.
    if (Math.random() > 0.3) {
      await db.setCooldown('auto', groupId, ts + 30 * 60_000);
      continue;
    }

    // Build a light context and try to generate an opener.
    const { dna, mode } = await personality.load();
    const emo = (await emotions.load()).emotions;
    const turns = recent
      .slice()
      .reverse()
      .slice(0, 10)
      .map((m) => ({ author: m.user_id ?? '؟', text: m.content, isBot: m.is_bot === 1 }));

    const system = buildSystemPrompt({
      botName: config.botName,
      nickname: dna.nickname,
      dna,
      mode,
      emotions: emo,
      ...(culture
        ? {
            culture: {
              formality: culture.formality,
              humorLevel: culture.humor_level,
              sarcasmLevel: culture.sarcasm_level,
              commonExpressions: JSON.parse(culture.common_expressions || '[]') as string[],
              insideJokes: JSON.parse(culture.inside_jokes || '[]') as string[],
            },
          }
        : {}),
      budgetState: snap.state,
      responseStyle: 'casual',
      maxResponseChars: 300,
    });

    const outcome = await router.generate(
      {
        task: 'CREATIVE_CHAT',
        messages: [
          { role: 'system', content: system },
          ...buildConversationMessages({
            turns,
            memories: [],
            objective:
              'این گروه مدتی ساکت بوده و حالا فرصت مناسبی برای شروع یک گفتگوی کوتاه و طبیعی است. ' +
              'یک جمله کوتاه و جالب برای شروع بحث بنویس، یا اگر مناسب نیست اقدام IGNORE بده.',
            responseStyle: 'casual',
            availableActions: ['SEND_MESSAGE', 'IGNORE'],
          }),
        ],
        maxTokens: 120,
        temperature: 0.9,
        wantJson: true,
      },
      { priorityHigh: false },
    );

    // Always set the cooldown to avoid loops, even on failure.
    await db.setCooldown('auto', groupId, ts + AUTONOMOUS_COOLDOWN_MS);

    if (!outcome.ok) continue;

    const parsed = parseStructuredOutput(outcome.result.text);
    if (!parsed.ok || !parsed.value || !isAllowedAction(parsed.value.action)) continue;
    if (parsed.value.action !== 'SEND_MESSAGE' && parsed.value.action !== 'START_CONVERSATION') continue;

    let text = (parsed.value.text ?? '').trim();
    if (!text) text = OPENERS[Math.floor(Math.random() * OPENERS.length)]!;
    text = stripForbiddenPhrases(sanitizeOutgoing(text));
    const processed = postProcessOutgoing(text, { maxChars: 400, maxEmoji: 3 });
    if (!processed.text) continue;

    try {
      await deps.executor.sendText(groupId, processed.text);
      await db.insertMessage({
        chatId: groupId,
        messageId: Math.floor(Math.random() * 1_000_000_000) + 1_000_000_000,
        userId: null,
        role: 'bot',
        content: processed.text,
        isBot: true,
        at: ts,
      });
      await db.addAudit({ action: 'autonomous_message', target: groupId });
    } catch (err) {
      logger?.warn('autonomous_send_failed', { groupId, error: String(err) });
    }
  }
}
