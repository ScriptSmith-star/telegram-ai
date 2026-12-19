import { describe, it, expect } from 'vitest';
import {
  decide,
  detectQuestion,
  participationThreshold,
  DEFAULT_WEIGHTS,
  type DecisionContext,
  type EventSignals,
} from '../src/agent/decision';
import { defaultEmotions } from '../src/personality/emotions';

function baseSignals(overrides: Partial<EventSignals> = {}): EventSignals {
  return {
    isReplyToBot: false,
    isMention: false,
    isPrivate: false,
    isQuestion: false,
    usesBotName: false,
    topicRelevance: 0,
    memoryHit: false,
    conversationContinuity: 0,
    isRepetitive: false,
    isSerious: false,
    isSpam: false,
    lastBotMessageAt: null,
    recentBotMessageCount: 0,
    recentGroupActivity: 0,
    activeParticipants: 0,
    ...overrides,
  };
}

function baseCtx(overrides: Partial<DecisionContext> = {}): DecisionContext {
  return {
    signals: baseSignals(),
    emotions: defaultEmotions(),
    budgetState: 'NORMAL',
    activityLevel: 15,
    quietHours: [],
    userPaused: false,
    groupEnabled: true,
    now: 1_700_000_000_000,
    weights: DEFAULT_WEIGHTS,
    rng: () => 0.5,
    cooldownActive: false,
    rateLimited: false,
    ...overrides,
  };
}

describe('question detection', () => {
  it('detects Persian questions', () => {
    expect(detectQuestion('آنیما چیکار میکنی؟')).toBe(true);
    expect(detectQuestion('چرا نمیاد؟')).toBe(true);
    expect(detectQuestion('نظرت چیه')).toBe(true);
    expect(detectQuestion('سلام خوبی')).toBe(false);
  });
});

describe('participation scoring', () => {
  it('replies to direct replies (DIRECT_REPLY)', () => {
    const d = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true }) }));
    expect(d.action).not.toBe('IGNORE');
    expect(d.reasonCode).toBe('DIRECT_REPLY');
    expect(d.priority).toBe('HIGH');
    expect(d.requiresAI).toBe(true);
  });

  it('prioritizes direct mentions over ambient chat', () => {
    const mention = decide(baseCtx({ signals: baseSignals({ isMention: true }) }));
    const ambient = decide(baseCtx({ signals: baseSignals({ recentGroupActivity: 5, activeParticipants: 2 }) }));
    expect(mention.action).not.toBe('IGNORE');
    expect(mention.score).toBeGreaterThan(ambient.score);
  });

  it('ignores a conversation between other users (low activity)', () => {
    const d = decide(
      baseCtx({
        signals: baseSignals({ recentGroupActivity: 3, activeParticipants: 2 }),
      }),
    );
    expect(d.action).toBe('IGNORE');
    expect(d.score).toBeLessThan(participationThreshold(15));
  });

  it('gates on hard conditions before scoring', () => {
    expect(decide(baseCtx({ groupEnabled: false })).reasonCode).toBe('GROUP_DISABLED');
    expect(decide(baseCtx({ userPaused: true })).reasonCode).toBe('USER_PAUSED');
    expect(decide(baseCtx({ cooldownActive: true })).reasonCode).toBe('COOLDOWN_ACTIVE');
    expect(decide(baseCtx({ rateLimited: true })).reasonCode).toBe('RATE_LIMITED');
    expect(decide(baseCtx({ signals: baseSignals({ isSpam: true }) })).reasonCode).toBe('SPAM_SUSPECTED');
  });

  it('stays silent during quiet hours unless directly addressed', () => {
    const quiet = [{ start: 23, end: 7 }];
    // 02:00 Tehran time inside the window: use ts such that hour is 2.
    const ts = Date.UTC(2026, 0, 1, 22, 0); // 01:30 or 02:00 Tehran (UTC+3:30)
    const ambient = decide(baseCtx({ quietHours: quiet, now: ts, signals: baseSignals({ recentGroupActivity: 4 }) }));
    expect(ambient.reasonCode).toBe('QUIET_HOURS');
    const mention = decide(baseCtx({ quietHours: quiet, now: ts, signals: baseSignals({ isMention: true }) }));
    expect(mention.action).not.toBe('IGNORE');
  });

  it('SURVIVAL budget only allows direct addressing', () => {
    const ambient = decide(baseCtx({ budgetState: 'SURVIVAL', signals: baseSignals({ recentGroupActivity: 4 }) }));
    expect(ambient.reasonCode).toBe('BUDGET_SURVIVAL');
    const direct = decide(baseCtx({ budgetState: 'SURVIVAL', signals: baseSignals({ isMention: true }) }));
    expect(direct.action).not.toBe('IGNORE');
  });

  it('CRITICAL budget lowers scores but direct reply still wins', () => {
    const d = decide(baseCtx({ budgetState: 'CRITICAL', signals: baseSignals({ isReplyToBot: true }) }));
    expect(d.action).not.toBe('IGNORE');
    const normal = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true }) }));
    expect(d.score).toBeLessThan(normal.score);
  });

  it('serious conversations get a supportive style and humor penalty', () => {
    const serious = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true, isSerious: true }) }));
    const funny = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true, isSerious: false }) }));
    expect(serious.responseStyle).toBe('supportive');
    expect(serious.score).toBeLessThan(funny.score);
  });

  it('repetitive content is penalized', () => {
    const rep = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true, isRepetitive: true }) }));
    const clean = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true }) }));
    expect(rep.score).toBeLessThan(clean.score);
  });

  it('recent bot chatter reduces participation', () => {
    const chatty = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true, recentBotMessageCount: 3 }) }));
    const fresh = decide(baseCtx({ signals: baseSignals({ isReplyToBot: true, recentBotMessageCount: 0 }) }));
    expect(chatty.score).toBeLessThan(fresh.score);
  });

  it('loop guard kicks in after too many recent bot messages', () => {
    const d = decide(baseCtx({ signals: baseSignals({ recentBotMessageCount: 7 }) }));
    expect(d.reasonCode).toBe('BOT_LOOP_GUARD');
  });

  it('threshold rises with activity level', () => {
    expect(participationThreshold(0)).toBeLessThan(participationThreshold(50));
    expect(participationThreshold(100)).toBeLessThanOrEqual(0.85);
  });

  it('random jitter stays within configured bounds', () => {
    const low = decide(baseCtx({ rng: () => 0 }));
    const high = decide(baseCtx({ rng: () => 0.999 }));
    const jitterRange = DEFAULT_WEIGHTS.randomJitter * 2;
    expect(Math.abs(high.score - low.score)).toBeLessThanOrEqual(jitterRange + 1e-9);
  });

  it('never stores chain-of-thought — only operational reason codes', () => {
    const d = decide(baseCtx({ signals: baseSignals({ isMention: true }) }));
    const keys = Object.keys(d);
    expect(keys).not.toContain('thought');
    expect(keys).not.toContain('reasoning');
    expect(keys).toContain('reasonCode');
  });
});
