// ============================================================================
// Decision engine — lightweight deterministic participation scoring.
// Runs BEFORE any AI call; silence (IGNORE) is a first-class outcome.
// ============================================================================

import type { BudgetState } from '../database/types';
import type { EmotionVector } from '../personality/emotions';
import { emotionInfluence } from '../personality/emotions';
import { clamp01, type Rng, defaultRng } from '../utils/text';
import { isWithinQuietHours, type HourRange, now } from '../utils/time';

/** Operational reason codes — short, privacy-safe, no chain-of-thought. */
export type ReasonCode =
  | 'DIRECT_REPLY'
  | 'DIRECT_MENTION'
  | 'PRIVATE_MESSAGE'
  | 'EXPLICIT_QUESTION'
  | 'BOT_NAME_USAGE'
  | 'TOPIC_CONTINUITY'
  | 'MEMORY_HIT'
  | 'AMBIENT_CONVERSATION'
  | 'PEER_CONVERSATION'
  | 'SERIOUS_CONVERSATION'
  | 'COOLDOWN_ACTIVE'
  | 'QUIET_HOURS'
  | 'USER_PAUSED'
  | 'GROUP_DISABLED'
  | 'BUDGET_SURVIVAL'
  | 'DUPLICATE_RISK'
  | 'RATE_LIMITED'
  | 'SPAM_SUSPECTED'
  | 'RANDOM_SKIP'
  | 'BOT_LOOP_GUARD';

export type Priority = 'HIGH' | 'NORMAL' | 'LOW';
export type ResponseStyle = 'casual' | 'short' | 'detailed' | 'supportive' | 'minimal';

export interface Decision {
  action: 'IGNORE' | 'REPLY_TO_MESSAGE' | 'SEND_MESSAGE' | 'SEND_STICKER' | 'ASK_QUESTION';
  score: number;
  confidence: number;
  priority: Priority;
  requiresAI: boolean;
  memoryScopes: string[];
  responseStyle: ResponseStyle;
  delaySeconds: number;
  reasonCode: ReasonCode;
}

/** Configurable weights (all additive contributions to a 0..1 score). */
export interface DecisionWeights {
  directReply: number;
  directMention: number;
  privateMessage: number;
  explicitQuestion: number;
  botNameUsage: number;
  topicContinuity: number;
  memoryHit: number;
  conversationContinuity: number;
  moodBoost: number;
  groupActivity: number;
  botQuietBonus: number;
  recentBotPenalty: number;
  repetitivePenalty: number;
  seriousPenalty: number;
  randomJitter: number;
}

export const DEFAULT_WEIGHTS: DecisionWeights = {
  directReply: 0.45,
  directMention: 0.5,
  privateMessage: 0.55,
  explicitQuestion: 0.22,
  botNameUsage: 0.4,
  topicContinuity: 0.1,
  memoryHit: 0.12,
  conversationContinuity: 0.1,
  moodBoost: 0.05,
  groupActivity: 0.06,
  botQuietBonus: 0.1,
  recentBotPenalty: 0.12,
  repetitivePenalty: 0.3,
  seriousPenalty: 0.15,
  randomJitter: 0.06,
};

export interface EventSignals {
  /** True when the message directly replies to the bot. */
  isReplyToBot: boolean;
  /** True when the bot is @mentioned or its name appears. */
  isMention: boolean;
  /** True for private chats. */
  isPrivate: boolean;
  /** Message explicitly asks a question (deterministic detector). */
  isQuestion: boolean;
  /** Bot name (or nickname) used in the text. */
  usesBotName: boolean;
  /** Text overlaps the current topic / recent vocabulary. */
  topicRelevance: number; // 0..1
  /** At least one relevant memory matched this message. */
  memoryHit: boolean;
  /** The sender is continuing an active thread (reply chain / recent participant). */
  conversationContinuity: number; // 0..1
  /** Message looks repetitive (near-duplicate of a recent message). */
  isRepetitive: boolean;
  /** Conversation detected as serious/sensitive. */
  isSerious: boolean;
  /** Spam heuristics tripped (flood, repeated content). */
  isSpam: boolean;
  /** Last bot message in this chat (epoch ms), null if never. */
  lastBotMessageAt: number | null;
  /** Bot messages in this chat within the last 10 minutes. */
  recentBotMessageCount: number;
  /** Group messages within the last 10 minutes. */
  recentGroupActivity: number;
  /** Number of distinct participants active in the last 10 minutes. */
  activeParticipants: number;
}

export interface DecisionContext {
  signals: EventSignals;
  emotions: EmotionVector;
  budgetState: BudgetState;
  activityLevel: number; // 0..100 group/global engagement preference
  quietHours: HourRange[];
  /** User has paused personalized interaction. */
  userPaused: boolean;
  /** Group disabled / no consent for participation. */
  groupEnabled: boolean;
  now?: number;
  weights?: DecisionWeights;
  rng?: Rng;
  /** Global/group cooldowns already active (checked by the caller). */
  cooldownActive?: boolean;
  /** Token-bucket rate limit exceeded (checked by the caller). */
  rateLimited?: boolean;
}

const QUESTION_RE = /[?؟]|آیا|چرا|چطور|چجور|کی|کدوم|کدام|میشه|می‌شه|نظرت|فکر میکنی|فکر می‌کنی/;

/** Deterministic question detection (cheap, no AI). */
export function detectQuestion(text: string): boolean {
  return QUESTION_RE.test(text);
}

/** Threshold mapping: activityLevel 0..100 → 0..0.85 participation threshold. */
export function participationThreshold(activityLevel: number): number {
  const a = Math.min(100, Math.max(0, activityLevel));
  return 0.15 + (a / 100) * 0.7;
}

/**
 * Score an event and produce a Decision.
 * Pure function — all inputs explicit; deterministic except injected rng.
 */
export function decide(ctx: DecisionContext): Decision {
  const w = ctx.weights ?? DEFAULT_WEIGHTS;
  const rng = ctx.rng ?? defaultRng;
  const ts = ctx.now ?? now();
  const s = ctx.signals;

  const base: Decision = {
    action: 'IGNORE',
    score: 0,
    confidence: 0,
    priority: 'LOW',
    requiresAI: false,
    memoryScopes: [],
    responseStyle: 'casual',
    delaySeconds: 0,
    reasonCode: 'AMBIENT_CONVERSATION',
  };

  // Hard gates — deterministic, no scoring needed.
  if (!ctx.groupEnabled) return { ...base, reasonCode: 'GROUP_DISABLED' };
  if (ctx.userPaused) return { ...base, reasonCode: 'USER_PAUSED' };
  if (s.isSpam) return { ...base, reasonCode: 'SPAM_SUSPECTED' };
  if (ctx.rateLimited) return { ...base, reasonCode: 'RATE_LIMITED' };
  if (ctx.cooldownActive) return { ...base, reasonCode: 'COOLDOWN_ACTIVE' };
  if (ctx.quietHours.length > 0 && isWithinQuietHours(ctx.quietHours, ts, 'Asia/Tehran')) {
    // Direct mentions may still pierce quiet hours only if explicitly enabled;
    // default: silence everywhere during quiet hours.
    if (!s.isMention && !s.isPrivate) {
      return { ...base, reasonCode: 'QUIET_HOURS' };
    }
    if (!s.isMention && !s.isReplyToBot && !s.isPrivate) {
      return { ...base, reasonCode: 'QUIET_HOURS' };
    }
  }
  if (ctx.budgetState === 'SURVIVAL' || ctx.budgetState === 'OFFLINE') {
    // Survival: only direct address gets a (non-AI) chance.
    if (!(s.isMention || s.isReplyToBot || s.isPrivate)) {
      return { ...base, reasonCode: 'BUDGET_SURVIVAL' };
    }
  }
  // Bot-to-bot loop prevention: never respond to the bot's own messages.
  if (s.recentBotMessageCount > 6) {
    return { ...base, reasonCode: 'BOT_LOOP_GUARD' };
  }

  // ------------------------------------------------------------- scoring
  let score = 0;
  const contributions: Array<[ReasonCode, number]> = [];

  if (s.isReplyToBot) contributions.push(['DIRECT_REPLY', w.directReply]);
  if (s.isMention) contributions.push(['DIRECT_MENTION', w.directMention]);
  if (s.isPrivate) contributions.push(['PRIVATE_MESSAGE', w.privateMessage]);
  if (s.isQuestion && (s.isReplyToBot || s.isMention || s.isPrivate || s.topicRelevance > 0.3)) {
    contributions.push(['EXPLICIT_QUESTION', w.explicitQuestion]);
  }
  if (s.usesBotName) contributions.push(['BOT_NAME_USAGE', w.botNameUsage]);
  if (s.topicRelevance > 0) contributions.push(['TOPIC_CONTINUITY', w.topicContinuity * s.topicRelevance]);
  if (s.memoryHit) contributions.push(['MEMORY_HIT', w.memoryHit]);
  if (s.conversationContinuity > 0) {
    contributions.push(['TOPIC_CONTINUITY', w.conversationContinuity * s.conversationContinuity]);
  }

  const infl = emotionInfluence(ctx.emotions);
  contributions.push(['AMBIENT_CONVERSATION', infl.participationBias]); // may be negative

  // Group activity: mildly active groups are more interesting than dead ones.
  const activityFactor = clamp01(s.recentGroupActivity / 20) * clamp01(s.activeParticipants / 4);
  contributions.push(['AMBIENT_CONVERSATION', w.groupActivity * activityFactor]);

  // Bot quiet bonus: the longer we stayed silent, the more open we are.
  const quietMs = s.lastBotMessageAt === null ? 24 * 3600_000 : ts - s.lastBotMessageAt;
  const quietFactor = clamp01(quietMs / (2 * 3600_000));
  contributions.push(['AMBIENT_CONVERSATION', w.botQuietBonus * quietFactor]);

  // Penalties.
  if (s.recentBotMessageCount > 0) {
    contributions.push(['DUPLICATE_RISK', -w.recentBotPenalty * Math.min(3, s.recentBotMessageCount)]);
  }
  if (s.isRepetitive) contributions.push(['DUPLICATE_RISK', -w.repetitivePenalty]);
  if (s.isSerious && ctx.emotions.playfulness > 40) {
    contributions.push(['SERIOUS_CONVERSATION', -w.seriousPenalty]);
  }

  // Budget pressure.
  if (ctx.budgetState === 'ECONOMY') contributions.push(['BUDGET_SURVIVAL', -0.08]);
  if (ctx.budgetState === 'CRITICAL') contributions.push(['BUDGET_SURVIVAL', -0.2]);

  // Randomized participation (bounded jitter).
  const jitter = (rng() * 2 - 1) * w.randomJitter;
  contributions.push(['RANDOM_SKIP', jitter]);

  let topReason: ReasonCode = 'AMBIENT_CONVERSATION';
  let topContrib = -Infinity;
  for (const [code, value] of contributions) {
    score += value;
    if (value > topContrib) {
      topContrib = value;
      topReason = code;
    }
  }
  score = clamp01(score);

  // Direct addressing always gets a response (unless hard-gated above).
  const forceReply = s.isReplyToBot || s.isMention || s.isPrivate;
  const threshold = participationThreshold(ctx.activityLevel);

  if (!forceReply && score < threshold) {
    const reason: ReasonCode =
      ctx.budgetState === 'SURVIVAL' || ctx.budgetState === 'CRITICAL' ? 'BUDGET_SURVIVAL' : topReason;
    return { ...base, score, confidence: clamp01(threshold - score + 0.3), reasonCode: reason };
  }

  // ------------------------------------------------------------- outcome
  const priority: Priority = forceReply ? 'HIGH' : score >= threshold + 0.2 ? 'NORMAL' : 'LOW';
  const requiresAI =
    ctx.budgetState !== 'SURVIVAL' && ctx.budgetState !== 'OFFLINE' && (forceReply || score >= threshold + 0.1);

  const style: ResponseStyle = ctx.signals.isSerious
    ? 'supportive'
    : forceReply && !ctx.signals.isQuestion
      ? 'casual'
      : ctx.signals.isQuestion
        ? 'detailed'
        : 'short';

  const scopes: string[] = ['recent', 'group'];
  if (ctx.signals.memoryHit) scopes.push('long_term');

  return {
    action: requiresAI ? 'REPLY_TO_MESSAGE' : 'SEND_MESSAGE',
    score,
    confidence: clamp01(forceReply ? 0.6 + score / 2 : score),
    priority,
    requiresAI,
    memoryScopes: scopes,
    responseStyle: style,
    delaySeconds: 0,
    reasonCode: topReason,
  };
}
