// ============================================================================
// Agent orchestrator — receives events, decides, generates (when allowed),
// validates, executes allowlisted actions, and updates persistent state.
//
// Pipeline (hot path, no artificial delays):
//   parse → gates → signals → deterministic score → (optional) AI → validate
//   → execute → persist side-effects
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb, MemoryVisibility } from '../database/repo';
import type { AIRouter } from '../ai/router';
import type { BudgetManager } from '../ai/budget';
import type { PersonalityStore } from '../personality/dna';
import type { EmotionStore } from '../personality/emotions';
import type { ActionExecutor } from '../telegram/sender';
import type { AgentEvent } from '../telegram/events';
import type { Decision, EventSignals } from './decision';
import { decide, detectQuestion, DEFAULT_WEIGHTS, type DecisionContext } from './decision';
import { buildConversationMessages, buildSystemPrompt } from '../ai/prompts';
import { parseStructuredOutput, replyTargetAllowed, postProcessOutgoing, stripForbiddenPhrases, isAllowedAction } from '../ai/validation';
import { retrieveMemories, NullSemanticIndex, type SemanticIndex } from '../memory/retrieval';
import { buildVisibilityForUser, isPrivacyEligible, sanitizeForStorage, scopeFor } from '../memory/privacy';
import { RateLimiter, DEFAULT_CHAT_LIMIT, DEFAULT_GLOBAL_LIMIT } from '../security/ratelimit';
import { scanInjection } from '../security/injection';
import { selectSticker, parseStickerIntent, categorizeEmoji, emotionTagsFor, type StickerCategory } from '../stickers/matcher';
import { sanitizeOutgoing, tokenSimilarity, tokenize } from '../utils/persian';
import { clamp, newId, pickRandom } from '../utils/text';
import { now } from '../utils/time';
import type { Logger } from '../observability/logs';
import { createLogger } from '../observability/logs';

export interface OrchestratorDeps {
  db: AppDb;
  config: AppConfig;
  router: AIRouter;
  budget: BudgetManager;
  personality: PersonalityStore;
  emotions: EmotionStore;
  executor: ActionExecutor;
  semantic?: SemanticIndex;
  limiter?: RateLimiter;
  rng?: () => number;
  nowFn?: () => number;
  logger?: Logger;
}

export interface OrchestratorResult {
  handled: boolean;
  action: string;
  reason: string;
  score?: number;
  aiUsed?: boolean;
}

/** Deterministic fallback replies for SURVIVAL/OFFLINE and AI failure. */
const FALLBACK_REPLIES = [
  'نمی‌دونم 😅',
  'جدی میگی؟',
  'باز شروع شد 😂',
  'صبر کن ببینم…',
  'خب که چی',
  'این یکی رو قبول ندارم 😂',
  'چه ربطی داشت الان',
];

const SERIOUS_RE =
  /فوت|مرگ|بیماری|سرطان|طلاق|احساسی|افسردگ|خودکش|مشکل مالی|بدهی|تصادف|درد|غصه|ناراحتی شدید|استرس شدید/;

const EXPLICIT_REMEMBER_RE = /یادت باش|یادت نره|به یاد بسپار|remember|فراموش نکن|ذخیره کن/i;

const GREETING_RE = /^(سلام|سلامت باش|سلا|درود|هی|هلو|سلام بخیر|شب بخیر|صبح بخیر)\b/i;

export class Orchestrator {
  private readonly limiter: RateLimiter;
  private readonly rng: () => number;
  private readonly nowFn: () => number;
  private readonly logger: Logger;

  constructor(private readonly deps: OrchestratorDeps) {
    this.limiter = deps.limiter ?? new RateLimiter(deps.db);
    this.rng = deps.rng ?? Math.random;
    this.nowFn = deps.nowFn ?? now;
    this.logger = deps.logger ?? createLogger(deps.config.logLevel);
  }

  /** Main entry: handle one parsed event. */
  async handleEvent(ev: AgentEvent): Promise<OrchestratorResult> {
    const ignore = (reason: string): OrchestratorResult => ({ handled: false, action: 'IGNORE', reason });

    try {
      if (ev.type === 'REACTION' || ev.type === 'MEMBER_LEFT') return ignore(ev.type);

      // The bot never reacts to its own traffic in a loop.
      if (ev.isBot && ev.type !== 'MEMBER_JOINED') {
        return ignore('BOT_LOOP_GUARD');
      }

      const { db, config } = this.deps;
      const isGroup = ev.chatType === 'private' ? false : true;
      const ts = this.nowFn();

      // ------------------------------------------------------------ group gate
      let groupEnabled = true;
      let groupConsent = false;
      let culture: Awaited<ReturnType<AppDb['getCulture']>> | undefined;
      if (isGroup) {
        let group = await db.getGroup(ev.chatId);
        if (!group) {
          await db.upsertGroup({ id: ev.chatId, joined_at: ts, last_activity_at: ts });
          group = await db.getGroup(ev.chatId);
        } else {
          await db.touchGroupActivity(ev.chatId, ts);
        }
        groupEnabled = group?.enabled === 1;
        groupConsent = group?.consent === 1;
        culture = await db.getCulture(ev.chatId);
      }

      // ---------------------------------------------------------- rate limits
      const globalOk = await this.limiter.allow('global', DEFAULT_GLOBAL_LIMIT, ts);
      if (!globalOk) return ignore('RATE_LIMITED');
      const chatOk = await this.limiter.allow(`chat:${ev.chatId}`, DEFAULT_CHAT_LIMIT, ts);
      if (!chatOk) return ignore('RATE_LIMITED');

      // -------------------------------------------------------------- persistence
      if (config.features.memory && ev.text) {
        await db.insertMessage({
          chatId: ev.chatId,
          messageId: ev.messageId,
          userId: ev.from ? String(ev.from.id) : null,
          role: ev.isBot ? 'bot' : 'user',
          content: ev.text.slice(0, 2000),
          isBot: ev.isBot,
          at: ev.timestamp,
        });
      }
      if (ev.from && !ev.from.is_bot) {
        await db.upsertUser({
          id: String(ev.from.id),
          username: ev.from.username ?? null,
          firstName: ev.from.first_name ?? null,
        });
        if (isGroup) {
          await db.upsertMember(ev.chatId, String(ev.from.id));
          await db.bumpMemberMessage(ev.chatId, String(ev.from.id));
        }
      }

      // -------------------------------------------------------- user privacy
      const userId = ev.from && !ev.from.is_bot ? String(ev.from.id) : null;
      const privacy = userId ? await db.getPrivacy(userId) : undefined;
      const userPaused = privacy?.paused === 1;
      const userAllowsPersonalMemory = privacy ? privacy.memory_opt_out !== 1 : true;

      if (ev.type === 'MEMBER_JOINED') {
        return await this.onMemberJoined(ev, groupConsent);
      }

      // Bot messages are recorded but never scored for a reply.
      if (ev.isBot) return ignore('BOT_MESSAGE');

      // ------------------------------------------------------------ signals
      const signals = await this.buildSignals(ev, ts);
      const emotions = (await this.deps.emotions.load()).emotions;

      const quietHours = parseQuietHours(culture?.quiet_hours);
      const activityLevel = culture?.engagement_level ?? this.deps.config.defaults.activityLevel;

      // Cooldown checks.
      const cooldownActive =
        (await db.getCooldown('group', ev.chatId)) !== null ||
        (userId ? (await db.getCooldown('user', userId)) !== null : false) ||
        (await db.getCooldown('global', 'bot')) !== null;

      // Memory hit (also warms retrieval for the AI path).
      const visibility = buildVisibilityForUser({
        config,
        chatId: isGroup ? ev.chatId : null,
        isPrivateChat: !isGroup,
        userAllowsPersonalMemory,
        groupConsent,
        userId,
      });
      const { memories, memoryHit } = await this.collectMemories(visibility, ev.text, config.limits.maxRetrievedMemories);

      const budgetSnap = await this.deps.budget.snapshot();
      signals.memoryHit = signals.memoryHit || memoryHit;
      signals.isQuestion = signals.isQuestion || detectQuestion(ev.text);

      const ctx: DecisionContext = {
        signals,
        emotions,
        budgetState: budgetSnap.state,
        activityLevel,
        quietHours,
        userPaused,
        groupEnabled,
        now: ts,
        weights: DEFAULT_WEIGHTS,
        rng: this.rng,
        cooldownActive,
        rateLimited: false,
      };

      const decision = decide(ctx);

      // Explicit remember requests are stored even when we choose silence —
      // they are deterministic, cheap, and the user asked for it.
      if (EXPLICIT_REMEMBER_RE.test(ev.text) && userId) {
        await this.storeExplicitMemory(ev, visibility, userId, groupConsent, userAllowsPersonalMemory, isGroup);
      }

      if (decision.action === 'IGNORE') {
        this.logger.debug('ignore', { chat: ev.chatId, reason: decision.reasonCode, score: decision.score });
        return { handled: true, action: 'IGNORE', reason: decision.reasonCode, score: decision.score };
      }

      // -------------------------------------------------------- generation
      let sent = false;
      let aiUsed = false;
      let reason: string = decision.reasonCode;

      if (decision.requiresAI) {
        const outcome = await this.generateReply({
          ev,
          decision,
          memories,
          visibility,
          priorityHigh: decision.priority === 'HIGH',
          emotions,
          culture,
        });
        aiUsed = outcome.usedAi;
        if (outcome.kind === 'text') {
          await this.deps.executor.sendText(ev.chatId, outcome.text, ev.messageId);
          sent = true;
          reason = outcome.reason;
        } else if (outcome.kind === 'sticker') {
          await this.sendStickerOutcome(ev, outcome.category, emotions, culture);
          sent = true;
          reason = 'STICKER';
        } else {
          // AI unavailable → deterministic fallback (never spam API errors).
          const fallback = this.deterministicReply(ev, decision, emotions);
          if (fallback) {
            await this.deps.executor.sendText(ev.chatId, fallback, ev.messageId);
            sent = true;
            reason = 'FALLBACK_' + outcome.reason;
          } else {
            reason = 'FALLBACK_SILENCE';
          }
        }
      } else {
        // Non-AI path: sticker/reaction/silence depending on decision.
        if (config.features.stickers && this.rng() < 0.06 + emotions.playfulness / 500 && decision.priority !== 'LOW') {
          const category = signals.isSerious ? null : 'LAUGH';
          await this.sendStickerOutcome(ev, category, emotions, culture);
          sent = true;
          reason = 'STICKER_PROBABILISTIC';
        } else if (decision.priority === 'HIGH') {
          const fallback = this.deterministicReply(ev, decision, emotions);
          if (fallback) {
            await this.deps.executor.sendText(ev.chatId, fallback, ev.messageId);
            sent = true;
            reason = 'DETERMINISTIC';
          }
        }
      }

      if (sent) {
        await this.applySideEffects(ev, decision, emotions, isGroup, userId);
      }

      return { handled: true, action: sent ? decision.action : 'IGNORE', reason, score: decision.score, aiUsed };
    } catch (err) {
      this.logger.error('orchestrator_error', { chat: ev.chatId, error: String(err) });
      return { handled: true, action: 'IGNORE', reason: 'INTERNAL_ERROR' };
    }
  }

  // ------------------------------------------------------------------ signals
  private async buildSignals(ev: AgentEvent, ts: number): Promise<EventSignals> {
    const { db, config } = this.deps;
    const recent = await db.getRecentMessages(ev.chatId, 25);
    const windowMs = 10 * 60_000;

    let lastBotMessageAt: number | null = null;
    let recentBotMessageCount = 0;
    let recentGroupActivity = 0;
    const participants = new Set<string>();
    for (const m of recent) {
      if (m.is_bot === 1) {
        if (lastBotMessageAt === null || m.created_at > lastBotMessageAt) lastBotMessageAt = m.created_at;
        if (ts - m.created_at <= windowMs) recentBotMessageCount++;
      } else if (ts - m.created_at <= windowMs) {
        recentGroupActivity++;
        if (m.user_id) participants.add(m.user_id);
      }
    }

    const text = ev.text;
    const tokens = tokenize(text, 12);

    // Repetitive content check against recent peer messages.
    let isRepetitive = false;
    for (const m of recent.slice(0, 6)) {
      if (m.is_bot === 1) continue;
      if (tokenSimilarity(m.content, text) > 0.85) {
        isRepetitive = true;
        break;
      }
    }

    // Topic relevance: overlap with the group's learned vocabulary.
    let topicRelevance = 0;
    if (tokens.length > 0) {
      const vocab = await db.topVocabulary(ev.chatId, 60);
      const vocabSet = new Set(vocab.map((v) => v.term));
      const hits = tokens.filter((t) => vocabSet.has(t)).length;
      topicRelevance = clamp(hits / Math.max(3, tokens.length), 0, 1);
    }

    const botNames = [config.botName, '\u0622\u0646\u06CC\u0645\u0627', config.botName.toLowerCase()];
    const usesBotName = botNames.some((n) => n && text.toLowerCase().includes(n.toLowerCase()));

    const isPrivate = ev.chatType === 'private';
    const isReplyToBot = ev.replyToMessageId !== null && ev.type === 'REPLY_TO_BOT';
    const isMention = ev.type === 'MENTION' || (ev.mentionedUserIds.length > 0 && ev.type !== 'PRIVATE_MESSAGE');

    return {
      isReplyToBot,
      isMention: isMention && !isPrivate,
      isPrivate,
      isQuestion: detectQuestion(text),
      usesBotName,
      topicRelevance,
      memoryHit: false, // filled by collectMemories
      conversationContinuity: ev.replyToMessageId !== null ? 1 : 0,
      isRepetitive,
      isSerious: SERIOUS_RE.test(text),
      isSpam: false,
      lastBotMessageAt,
      recentBotMessageCount,
      recentGroupActivity,
      activeParticipants: participants.size,
    };
  }

  // ------------------------------------------------------------------ memory
  private async collectMemories(
    visibility: MemoryVisibility,
    text: string,
    limit: number,
  ): Promise<{ memories: string[]; memoryHit: boolean }> {
    const { db, config, semantic } = this.deps;
    if (!config.features.memory || limit <= 0) return { memories: [], memoryHit: false };
    try {
      const hits = await retrieveMemories(db, visibility, {
        query: text,
        limit,
        semantic: semantic ?? new NullSemanticIndex(),
        now: this.nowFn(),
        touch: false,
      });
      const usable = hits.filter((h) => h.score > 0.12).slice(0, limit);
      return {
        memories: usable.map((h) => h.row.content),
        memoryHit: usable.length > 0 && usable[0]!.score > 0.3,
      };
    } catch {
      return { memories: [], memoryHit: false };
    }
  }

  private async storeExplicitMemory(
    ev: AgentEvent,
    visibility: MemoryVisibility,
    userId: string,
    groupConsent: boolean,
    userAllowsPersonalMemory: boolean,
    isGroup: boolean,
  ): Promise<void> {
    const { db, config } = this.deps;
    if (!config.features.memory) return;
    const scope = scopeFor({
      config,
      chatId: isGroup ? ev.chatId : null,
      isPrivateChat: !isGroup,
      userAllowsPersonalMemory,
      groupConsent,
      userId,
    });
    if (!scope) return;
    const cleaned = sanitizeForStorage(ev.text);
    if (!isPrivacyEligible(cleaned)) return;
    await db.insertMemory({
      id: newId('mem'),
      scope,
      groupId: isGroup ? ev.chatId : null,
      userId,
      type: 'long_term',
      content: cleaned.slice(0, 500),
      sourceRef: `${ev.chatId}:${ev.messageId}`,
      sourceChatId: ev.chatId,
      importance: 0.8,
      confidence: 0.9,
      verified: true,
      tags: ['explicit'],
      expiresAt: null,
      at: this.nowFn(),
    });
    if (visibility.userId) {
      // no-op: visibility already computed; kept for clarity of intent
    }
  }

  // ---------------------------------------------------------------- replies
  private async generateReply(args: {
    ev: AgentEvent;
    decision: Decision;
    memories: string[];
    visibility: MemoryVisibility;
    priorityHigh: boolean;
    emotions: import('../personality/emotions').EmotionVector;
    culture: Awaited<ReturnType<AppDb['getCulture']>> | undefined;
  }): Promise<
    | { kind: 'text'; text: string; reason: string; usedAi: boolean }
    | { kind: 'sticker'; category: StickerCategory | null; usedAi: boolean }
    | { kind: 'none'; reason: string; usedAi: boolean }
  > {
    const { db, config, router, personality } = this.deps;
    const { ev } = args;

    const { dna, mode } = await personality.load();
    const recent = await db.getRecentMessages(ev.chatId, config.limits.maxContextMessages);
    const turns = recent
      .slice()
      .reverse()
      .map((m) => ({
        author: m.user_id ?? (m.is_bot ? 'bot' : '؟'),
        text: m.content,
        isBot: m.is_bot === 1,
      }));
    // Ensure the triggering message is the last turn.
    if (ev.text && turns[turns.length - 1]?.text !== ev.text) {
      turns.push({ author: userIdOf(ev), text: ev.text, isBot: false });
    }

    const culture = args.culture
      ? {
          formality: args.culture.formality,
          humorLevel: args.culture.humor_level,
          sarcasmLevel: args.culture.sarcasm_level,
          commonExpressions: safeJsonArray(args.culture.common_expressions),
          insideJokes: safeJsonArray(args.culture.inside_jokes),
        }
      : undefined;

    const budgetSnap = await this.deps.budget.snapshot();
    const system = buildSystemPrompt({
      botName: config.botName,
      nickname: dna.nickname,
      dna,
      mode,
      emotions: args.emotions,
      ...(culture ? { culture } : {}),
      budgetState: budgetSnap.state,
      responseStyle: args.decision.responseStyle,
      maxResponseChars: Math.min(1000, config.limits.maxResponseTokens * 3),
    });

    const objective = buildObjective(args.decision, ev);
    const userMessages = buildConversationMessages({
      turns,
      memories: args.memories,
      objective,
      responseStyle: args.decision.responseStyle,
      availableActions: ['REPLY_TO_MESSAGE', 'SEND_STICKER', 'ADD_REACTION', 'IGNORE'],
    });

    const outcome = await router.generate(
      {
        task: args.decision.responseStyle === 'detailed' || args.decision.priority === 'HIGH' ? 'CREATIVE_CHAT' : 'FAST_CHAT',
        messages: [{ role: 'system', content: system }, ...userMessages],
        maxTokens: config.limits.maxResponseTokens,
        temperature: 0.85,
        wantJson: true,
      },
      { priorityHigh: args.priorityHigh },
    );

    if (!outcome.ok) {
      return { kind: 'none', reason: outcome.reason, usedAi: false };
    }

    const parsed = parseStructuredOutput(outcome.result.text);
    if (!parsed.ok || !parsed.value) {
      // Provider returned non-JSON: treat as plain text if it looks like speech,
      // otherwise drop to fallback.
      const plain = outcome.result.text.trim();
      if (plain && plain.length <= 2000 && !plain.startsWith('{')) {
        const processed = this.cleanOutgoing(plain, config);
        if (processed) return { kind: 'text', text: processed, reason: 'PLAIN_TEXT', usedAi: true };
      }
      return { kind: 'none', reason: 'invalid_output', usedAi: true };
    }

    const value = parsed.value;

    // --- action validation (allowlist + scope) ---
    if (!isAllowedAction(value.action)) {
      return { kind: 'none', reason: 'action_not_allowed', usedAi: true };
    }
    const recentIds = recent.map((m) => m.message_id);
    if (!replyTargetAllowed(value.replyTarget, ev.messageId, recentIds)) {
      // Invalid target → fall back to replying to the trigger message only.
      value.replyTarget = ev.messageId;
    }

    // Emotion update from the model (bounded by EmotionStore/applyDelta).
    if (value.emotionDelta && typeof value.emotionDelta === 'object') {
      try {
        await this.deps.emotions.applyDelta(
          value.emotionDelta as Partial<import('../personality/emotions').EmotionVector>,
        );
      } catch {
        /* ignore invalid deltas */
      }
    }

    // Reaction.
    if (value.reaction && config.features.reactions) {
      const emoji = value.reaction.trim().slice(0, 8);
      if (emoji && /[\p{Extended_Pictographic}]/u.test(emoji)) {
        try {
          await this.deps.executor.addReaction(ev.chatId, ev.messageId, emoji);
        } catch {
          /* reactions may be unsupported in some chats */
        }
      }
    }

    // Sticker-only reply.
    if (value.action === 'SEND_STICKER' && config.features.stickers) {
      const cat = parseStickerIntent(value.stickerIntent) ?? categorizeEmoji(value.text ?? '');
      await this.sendStickerOutcome(ev, cat, args.emotions, args.culture ?? undefined);
      return { kind: 'sticker', category: cat, usedAi: true };
    }

    if (value.action === 'IGNORE') {
      return { kind: 'none', reason: 'model_chose_ignore', usedAi: true };
    }

    const text = typeof value.text === 'string' && value.text.trim() ? value.text : '';
    if (!text) {
      // Text-less non-sticker actions degrade to silence.
      return { kind: 'none', reason: 'empty_text', usedAi: true };
    }
    const processed = this.cleanOutgoing(text, config);
    if (!processed) return { kind: 'none', reason: 'blocked_output', usedAi: true };

    return {
      kind: 'text',
      text: processed,
      reason: value.action === 'ASK_QUESTION' ? 'ASK_QUESTION' : 'AI_REPLY',
      usedAi: true,
    };
  }

  private cleanOutgoing(text: string, config: AppConfig): string | null {
    const scan = scanInjection(text);
    // Outgoing text containing injection patterns is dropped (defense in depth).
    if (scan.suspicious) return null;
    let t = stripForbiddenPhrases(text);
    t = sanitizeOutgoing(t);
    const maxChars = Math.min(4000, config.limits.maxResponseTokens * 3);
    const res = postProcessOutgoing(t, { maxChars, maxEmoji: 4 });
    t = res.text;
    if (!t) return null;
    return t;
  }

  // ---------------------------------------------------------------- stickers
  private async sendStickerOutcome(
    ev: AgentEvent,
    category: StickerCategory | null,
    emotions: import('../personality/emotions').EmotionVector,
    culture: Awaited<ReturnType<AppDb['getCulture']>> | undefined,
  ): Promise<void> {
    const { db, config } = this.deps;
    if (!config.features.stickers) return;
    try {
      const pool = [
        ...(await db.listStickers({ groupScope: ev.chatId, limit: 50 })),
        ...(await db.listStickers({ groupScope: '', limit: 50 })),
      ];
      const recentIds = await db.recentStickerIds(ev.chatId, 5);
      const intent: { category?: StickerCategory; emotionTags?: string[] } = {};
      if (category) intent.category = category;
      const tags = emotionTagsFor(emotions);
      if (tags.length) intent.emotionTags = tags;
      const sticker = selectSticker(pool, intent, {
        recentIds,
        rng: this.rng,
        stickerFrequency: culture?.sticker_frequency ?? 70,
      });
      if (!sticker) return;
      await db.recordStickerUse(sticker.id, ev.chatId, this.nowFn());
      await this.deps.executor.sendSticker(ev.chatId, sticker.file_id, ev.messageId);
    } catch (err) {
      this.logger.warn('sticker_send_failed', { error: String(err) });
    }
  }

  // ----------------------------------------------------------- deterministic
  private deterministicReply(
    ev: AgentEvent,
    decision: Decision,
    emotions: import('../personality/emotions').EmotionVector,
  ): string | null {
    if (SERIOUS_RE.test(ev.text)) return 'دوست دارم کمکت کنم، بگو چی شده 💙';
    if (GREETING_RE.test(ev.text)) return pickRandom(['سلام! 🌤', 'هی! خوبی؟', 'سلام، چه خبر؟'], this.rng) ?? 'سلام';
    if (decision.requiresAI === false && decision.priority === 'HIGH' && detectQuestion(ev.text)) {
      return 'راستش مطمئن نیستم، ولی اگه بیشتر بگی شاید بتونم کمکت کنم.';
    }
    if (emotions.boredom > 60 && this.rng() < 0.4) {
      return pickRandom(['خب… بگید چیکار کنیم 😄', 'منم اینجام، حوصلم سر رفته 😅'], this.rng) ?? null;
    }
    return pickRandom(FALLBACK_REPLIES, this.rng) ?? null;
  }

  // ----------------------------------------------------------- side effects
  private async applySideEffects(
    ev: AgentEvent,
    decision: Decision,
    emotions: import('../personality/emotions').EmotionVector,
    isGroup: boolean,
    userId: string | null,
  ): Promise<void> {
    const { db } = this.deps;
    const ts = this.nowFn();

    // Cooldowns: group + global (randomized, anti-spam).
    const groupCooldownMs = 20_000 + Math.floor(this.rng() * 20_000);
    await db.setCooldown('group', ev.chatId, ts + groupCooldownMs);
    await db.setCooldown('global', 'bot', ts + 10_000);
    if (userId) await db.setCooldown('user', userId, ts + 25_000);

    // Relationship growth (gradual, bounded).
    if (isGroup && userId) {
      const rel = (await db.getRelationship(ev.chatId, userId)) ?? {
        group_id: ev.chatId,
        user_id: userId,
        familiarity: 0,
        interaction_count: 0,
        humor_compatibility: 0.5,
        continuity: 0,
        preferred_style: null,
        nickname: null,
        last_interaction_at: null,
        updated_at: ts,
      };
      rel.interaction_count += 1;
      rel.familiarity = Math.min(1, rel.familiarity + 0.01);
      rel.continuity = Math.min(1, rel.continuity * 0.9 + 0.1);
      rel.last_interaction_at = ts;
      rel.updated_at = ts;
      await db.saveRelationship(rel);
    }

    // Vocabulary learning (cheap, local).
    if (isGroup && ev.text) {
      const tokens = tokenize(ev.text, 8);
      for (const t of tokens) {
        if (t.length >= 3) await db.upsertVocabulary(ev.chatId, t, ts);
      }
    }

    // Mood micro-shift after an interaction (bounded).
    if (decision.priority === 'HIGH') {
      await this.deps.emotions.applyDelta({ attention: 2, energy: 1 });
    } else {
      await this.deps.emotions.applyDelta({ attention: 1 });
    }
  }

  private async onMemberJoined(ev: AgentEvent, groupConsent: boolean): Promise<OrchestratorResult> {
    const { db, config } = this.deps;

    // A human member joined: just record them, never spam.
    if (!ev.isBot && ev.from) {
      await db.upsertUser({
        id: String(ev.from.id),
        username: ev.from.username ?? null,
        firstName: ev.from.first_name ?? null,
      });
      await db.upsertMember(ev.chatId, String(ev.from.id));
      return { handled: true, action: 'IGNORE', reason: 'MEMBER_JOINED' };
    }

    // The BOT joined a group: send the privacy disclosure exactly once.
    await db.setGroupDisclosureSent(ev.chatId);
    let disclosure =
      `سلام! من ${config.botName} هستم، یک ربات هوش مصنوعی. 🤖\n` +
      'این گروه را می‌بینم و پیام‌ها را برای شرکت در بحث‌ها پردازش می‌کنم.\n' +
      'اگر یادگیری از گروه فعال شود، نکات مهم گفتگو ذخیره می‌شود؛ اطلاعات خصوصی و رمزها ذخیره نمی‌شوند.\n' +
      'برای حذف داده‌های خودت از /forget_me و برای وضعیت حریم خصوصی از /privacy استفاده کن.';
    if (!groupConsent) {
      disclosure += '\n(ادمین گروه می‌تواند با /group_memory یادگیری را فعال کند.)';
    }
    try {
      await this.deps.executor.sendText(ev.chatId, disclosure);
    } catch {
      /* ignore */
    }
    return { handled: true, action: 'SEND_MESSAGE', reason: 'PRIVACY_DISCLOSURE' };
  }
}

// ---------------------------------------------------------------------- utils

function userIdOf(ev: AgentEvent): string {
  return ev.from ? String(ev.from.id) : '؟';
}

function parseQuietHours(raw: string | undefined): import('../utils/time').HourRange[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Array<{ start: number; end: number }>;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r) =>
        r &&
        typeof r.start === 'number' &&
        typeof r.end === 'number' &&
        r.start >= 0 &&
        r.start <= 23 &&
        r.end >= 0 &&
        r.end <= 24,
    );
  } catch {
    return [];
  }
}

function safeJsonArray(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function buildObjective(decision: Decision, ev: AgentEvent): string {
  const base =
    ev.chatType === 'private'
      ? 'این گفتگوی خصوصی است؛ طبیعی و صمیمی جواب بده.'
      : 'در گفتگوی گروهی شرکت کن؛ فقط وقتی حرفی برای گفتن داری جواب بده.';
  if (decision.responseStyle === 'supportive') {
    return `${base} موضوع جدی/حساس است؛ کوتاه و همدلانه باش.`;
  }
  if (ev.text && detectQuestion(ev.text)) {
    return `${base} به پیام اخیر که سؤال دارد جواب بده.`;
  }
  return `${base} به آخرین پیام مرتبط جواب بده یا اگر حرف تازه‌ای نداری، اقدام IGNORE را انتخاب کن.`;
}
