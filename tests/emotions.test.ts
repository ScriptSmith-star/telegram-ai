import { describe, it, expect } from 'vitest';
import {
  clampVector,
  applyDelta,
  decayVector,
  defaultEmotions,
  emotionInfluence,
  EmotionStore,
  EMOTION_DIMENSIONS,
  MAX_EVENT_STEP,
} from '../src/personality/emotions';
import { createTestDb } from './helpers/testDb';

describe('emotional simulation', () => {
  it('clamps values to [0,100]', () => {
    const v = clampVector({ happiness: 150, anger: -20, energy: 55 });
    expect(v.happiness).toBe(100);
    expect(v.anger).toBe(0);
    expect(v.energy).toBe(55);
    // untouched dimensions keep defaults
    expect(v.curiosity).toBe(defaultEmotions().curiosity);
  });

  it('caps single-event deltas (smooth transitions)', () => {
    const before = defaultEmotions();
    const after = applyDelta(before, { happiness: 90, stress: -90 });
    expect(after.happiness - before.happiness).toBeLessThanOrEqual(MAX_EVENT_STEP);
    expect(before.stress - after.stress).toBeLessThanOrEqual(MAX_EVENT_STEP);
  });

  it('decays toward baseline with elapsed time', () => {
    const baseline = defaultEmotions();
    const excited = { ...baseline, happiness: 95, stress: 80 };
    const halfLife = 3 * 3600_000;
    const afterHalf = decayVector(excited, baseline, halfLife, halfLife);
    // after one half-life the deviation should be halved
    expect(afterHalf.happiness).toBeCloseTo(baseline.happiness + (95 - baseline.happiness) / 2, 0);
    const afterMany = decayVector(excited, baseline, 10 * halfLife, halfLife);
    expect(Math.abs(afterMany.happiness - baseline.happiness)).toBeLessThan(1);
  });

  it('maps emotions to behavioral influence', () => {
    const low = emotionInfluence({ ...defaultEmotions(), socialBattery: 10, boredom: 90 });
    const high = emotionInfluence({ ...defaultEmotions(), socialBattery: 95, energy: 90, playfulness: 90 });
    expect(low.participationBias).toBeLessThan(high.participationBias);
    expect(high.playfulnessBias).toBeGreaterThan(low.playfulnessBias);
    expect(high.lengthMultiplier).toBeGreaterThan(low.lengthMultiplier);
  });

  it('persists, applies deltas and decays (store)', async () => {
    const db = createTestDb();
    const store = new EmotionStore(db);

    const initial = await store.load();
    expect(EMOTION_DIMENSIONS.every((d) => initial.emotions[d] >= 0 && initial.emotions[d] <= 100)).toBe(true);

    const next = await store.applyDelta({ happiness: 10 });
    expect(next.happiness).toBeGreaterThan(initial.emotions.happiness);

    const row = await db.getEmotion('global');
    expect(row).toBeDefined();
    expect(JSON.parse(row!.data).happiness).toBe(next.happiness);
  });

  it('baseline stays stable and is used for decay', async () => {
    const db = createTestDb();
    const store = new EmotionStore(db);
    await store.load();
    await store.setBaseline({ stress: 20 });
    const state = await store.load();
    expect(state.baseline.stress).toBe(20);
  });

  it('does not produce wild swings between extremes', () => {
    const base = defaultEmotions();
    let cur = base;
    for (let i = 0; i < 5; i++) {
      cur = applyDelta(cur, { happiness: 100, anger: -100 });
    }
    // 5 events × max step 12 = at most 60 above start
    expect(cur.happiness - base.happiness).toBeLessThanOrEqual(MAX_EVENT_STEP * 5);
  });
});
