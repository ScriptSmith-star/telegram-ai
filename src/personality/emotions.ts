// ============================================================================
// Simulated emotional state — persistent, clamped, smoothly decaying toward
// per-dimension baselines. Influences response style, sticker use, and
// participation probability. Explicitly NOT used for manipulation: deltas are
// small, bounded, and explainable via stored event reasons.
// ============================================================================

import type { AppDb } from '../database/repo';
import { clamp } from '../utils/text';
import { decayToward, now } from '../utils/time';

export const EMOTION_DIMENSIONS = [
  'happiness',
  'anger',
  'energy',
  'curiosity',
  'confidence',
  'boredom',
  'socialBattery',
  'stress',
  'excitement',
  'calmness',
  'playfulness',
  'motivation',
  'attention',
  'surprise',
] as const;

export type EmotionDimension = (typeof EMOTION_DIMENSIONS)[number];
export type EmotionVector = Record<EmotionDimension, number>;

export const EMOTION_MIN = 0;
export const EMOTION_MAX = 100;
/** Half-life of deviation from baseline (3 hours). */
export const DECAY_HALF_LIFE_MS = 3 * 60 * 60 * 1000;
/** Largest single-event change per dimension (smoothness guard). */
export const MAX_EVENT_STEP = 12;

export function clampEmotion(v: number): number {
  return Math.round(clamp(v, EMOTION_MIN, EMOTION_MAX) * 10) / 10;
}

export function defaultEmotions(): EmotionVector {
  return {
    happiness: 60,
    anger: 5,
    energy: 55,
    curiosity: 65,
    confidence: 60,
    boredom: 20,
    socialBattery: 70,
    stress: 10,
    excitement: 45,
    calmness: 60,
    playfulness: 65,
    motivation: 55,
    attention: 55,
    surprise: 15,
  };
}

export function clampVector(v: Partial<EmotionVector>): EmotionVector {
  const out = defaultEmotions();
  for (const d of EMOTION_DIMENSIONS) {
    if (typeof v[d] === 'number' && Number.isFinite(v[d])) out[d] = clampEmotion(v[d]);
  }
  return out;
}

/** Apply a bounded delta: each dimension steps by at most ±MAX_EVENT_STEP. */
export function applyDelta(current: EmotionVector, delta: Partial<EmotionVector>): EmotionVector {
  const out = { ...current };
  for (const d of EMOTION_DIMENSIONS) {
    const raw = delta[d];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const bounded = clamp(raw, -MAX_EVENT_STEP, MAX_EVENT_STEP);
    out[d] = clampEmotion(current[d] + bounded);
  }
  return out;
}

/** Exponential decay of every dimension toward baseline. */
export function decayVector(
  current: EmotionVector,
  baseline: EmotionVector,
  elapsedMs: number,
  halfLifeMs = DECAY_HALF_LIFE_MS,
): EmotionVector {
  if (elapsedMs <= 0) return current;
  const out = { ...current };
  for (const d of EMOTION_DIMENSIONS) {
    out[d] = clampEmotion(decayToward(current[d], baseline[d], elapsedMs, halfLifeMs));
  }
  return out;
}

export interface EmotionInfluence {
  /** Multiplier for response length (0.6 – 1.4). */
  lengthMultiplier: number;
  /** Bias toward humor/stickers (0 – 1). */
  playfulnessBias: number;
  /** Bias toward participating at all (−0.15 – +0.15 added to score). */
  participationBias: number;
  /** Bias toward asking questions (0 – 1). */
  questionBias: number;
}

/** Map the emotional vector to concrete behavioral biases. */
export function emotionInfluence(e: EmotionVector): EmotionInfluence {
  const playful = (e.playfulness + e.happiness + e.energy) / 300; // 0..1
  const social = e.socialBattery / 100;
  const tired = (e.boredom + e.stress) / 200;
  return {
    lengthMultiplier: clamp(0.7 + (e.energy + e.motivation) / 400 - tired * 0.3, 0.6, 1.4),
    playfulnessBias: clamp(playful - tired * 0.4, 0, 1),
    participationBias: clamp((social - 0.5) * 0.2 + (e.energy - 50) / 500, -0.15, 0.15),
    questionBias: clamp(e.curiosity / 100, 0, 1),
  };
}

const GLOBAL_SCOPE = 'global';

export class EmotionStore {
  constructor(private readonly db: AppDb) {}

  /**
   * Load (and lazily decay) the emotional state for a scope.
   * Persisting only happens when decay actually moved values — update-on-read.
   */
  async load(scope = GLOBAL_SCOPE): Promise<{ emotions: EmotionVector; baseline: EmotionVector }> {
    const row = await this.db.getEmotion(scope);
    if (!row) {
      const emotions = defaultEmotions();
      const baseline = defaultEmotions();
      await this.db.saveEmotion(scope, JSON.stringify(emotions), JSON.stringify(baseline), now());
      return { emotions, baseline };
    }
    let emotions: EmotionVector;
    let baseline: EmotionVector;
    try {
      emotions = clampVector(JSON.parse(row.data) as Partial<EmotionVector>);
    } catch {
      emotions = defaultEmotions();
    }
    try {
      baseline = clampVector(JSON.parse(row.baseline) as Partial<EmotionVector>);
    } catch {
      baseline = defaultEmotions();
    }
    const elapsed = now() - row.last_decay_at;
    if (elapsed > 60_000) {
      const decayed = decayVector(emotions, baseline, elapsed);
      const moved = EMOTION_DIMENSIONS.some((d) => Math.abs(decayed[d] - emotions[d]) >= 0.5);
      if (moved) {
        await this.db.saveEmotion(scope, JSON.stringify(decayed), JSON.stringify(baseline), now());
      } else {
        // Even when values barely move, advance the clock to bound write frequency.
        await this.db.saveEmotion(scope, JSON.stringify(emotions), JSON.stringify(baseline), now());
      }
      return { emotions: decayed, baseline };
    }
    return { emotions, baseline };
  }

  async applyDelta(delta: Partial<EmotionVector>, scope = GLOBAL_SCOPE): Promise<EmotionVector> {
    const { emotions, baseline } = await this.load(scope);
    const next = applyDelta(emotions, delta);
    await this.db.saveEmotion(scope, JSON.stringify(next), JSON.stringify(baseline), now());
    return next;
  }

  async setBaseline(baseline: Partial<EmotionVector>, scope = GLOBAL_SCOPE): Promise<void> {
    const row = await this.db.getEmotion(scope);
    const current = row ? await this.load(scope) : { emotions: defaultEmotions(), baseline: defaultEmotions() };
    const nextBaseline = clampVector({ ...current.baseline, ...baseline });
    await this.db.saveEmotion(scope, JSON.stringify(current.emotions), JSON.stringify(nextBaseline), now());
  }

  /** Scheduled decay pass — returns true when a write happened. */
  async decayPass(scope = GLOBAL_SCOPE): Promise<boolean> {
    const row = await this.db.getEmotion(scope);
    if (!row) return false;
    const emotions = clampVector(JSON.parse(row.data) as Partial<EmotionVector>);
    const baseline = clampVector(JSON.parse(row.baseline) as Partial<EmotionVector>);
    const elapsed = now() - row.last_decay_at;
    if (elapsed < 5 * 60_000) return false;
    const decayed = decayVector(emotions, baseline, elapsed);
    await this.db.saveEmotion(scope, JSON.stringify(decayed), JSON.stringify(baseline), now());
    return true;
  }
}
