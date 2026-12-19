import { describe, it, expect } from 'vitest';
import {
  categorizeEmoji,
  selectSticker,
  parseStickerIntent,
  emotionTagsFor,
  STICKER_CATEGORIES,
} from '../src/stickers/matcher';
import type { StickerRow } from '../src/database/types';
import { createTestDb } from './helpers/testDb';

function sticker(id: number, over: Partial<StickerRow> = {}): StickerRow {
  return {
    id,
    file_id: `FILE_${id}`,
    file_unique_id: `U_${id}`,
    set_name: 'pack',
    emoji: '😂',
    sticker_type: 'static',
    category: 'LAUGH',
    emotion_tags: '["happy"]',
    semantic_tags: '[]',
    usage_count: 0,
    last_used_at: null,
    group_scope: '',
    feedback_score: 0,
    confidence: 0.5,
    created_at: 1,
    ...over,
  };
}

describe('sticker categorization', () => {
  it('maps emojis to categories', () => {
    expect(categorizeEmoji('😂')).toBe('LAUGH');
    expect(categorizeEmoji('🤦')).toBe('FACEPALM');
    expect(categorizeEmoji('😱')).toBe('SHOCK');
    expect(categorizeEmoji('🎉')).toBe('CELEBRATION');
    expect(categorizeEmoji('👍')).toBe('APPROVAL');
    expect(categorizeEmoji(null)).toBe('RANDOM');
    expect(categorizeEmoji('🌊')).toBe('RANDOM');
  });

  it('parses model sticker intents safely', () => {
    expect(parseStickerIntent('LAUGH')).toBe('LAUGH');
    expect(parseStickerIntent('laugh')).toBe('LAUGH');
    expect(parseStickerIntent('NOT_A_CATEGORY')).toBeNull();
    expect(parseStickerIntent(null)).toBeNull();
    expect(STICKER_CATEGORIES).toHaveLength(20);
  });
});

describe('sticker selection', () => {
  it('returns null for an empty pool', () => {
    expect(selectSticker([], { category: 'LAUGH' })).toBeNull();
  });

  it('prefers the matching category', () => {
    const pool = [sticker(1, { category: 'SADNESS' }), sticker(2, { category: 'LAUGH' })];
    const picked = selectSticker(pool, { category: 'LAUGH' }, { rng: () => 0.0 });
    expect(picked?.id).toBe(2);
  });

  it('never repeats recently used stickers', () => {
    const pool = [sticker(1), sticker(2), sticker(3)];
    const picked = selectSticker(pool, { category: 'LAUGH' }, { recentIds: [1, 2, 3], rng: () => 0.5 });
    expect(picked).toBeNull();
    const picked2 = selectSticker(pool, { category: 'LAUGH' }, { recentIds: [1], rng: () => 0.5 });
    expect([2, 3]).toContain(picked2?.id);
  });

  it('honors emotion tags', () => {
    const pool = [sticker(1, { emotion_tags: '["bored"]' }), sticker(2, { emotion_tags: '["happy"]' })];
    const picked = selectSticker(pool, { emotionTags: ['happy'] }, { rng: () => 0.1 });
    expect(picked?.id).toBe(2);
  });

  it('applies bounded randomness across top candidates', () => {
    const pool = [sticker(1), sticker(2), sticker(3)];
    const seen = new Set<number>();
    for (const r of [0.0, 0.34, 0.67, 0.99]) {
      const p = selectSticker(pool, {}, { rng: () => r });
      if (p) seen.add(p.id);
    }
    expect(seen.size).toBeGreaterThan(0);
  });

  it('derives emotion tags from the emotional state', () => {
    const tags = emotionTagsFor({ happiness: 90, playfulness: 80, stress: 10, boredom: 5 });
    expect(tags).toContain('happy');
    expect(tags).toContain('playful');
    const stressed = emotionTagsFor({ happiness: 20, playfulness: 10, stress: 80, boredom: 70 });
    expect(stressed).toContain('stressed');
    expect(stressed).toContain('bored');
  });
});

describe('sticker storage (real SQL)', () => {
  it('dedupes by file_unique_id + scope and refreshes file_id', async () => {
    const db = createTestDb();
    const id1 = await db.insertSticker({ fileId: 'F1', fileUniqueId: 'U1', groupScope: 'g1', category: 'LAUGH' });
    const id2 = await db.insertSticker({ fileId: 'F1-new', fileUniqueId: 'U1', groupScope: 'g1' });
    expect(id2).toBe(id1);
    const row = await db.getSticker(id1);
    expect(row?.file_id).toBe('F1-new'); // refreshed for reuse
  });

  it('tracks usage and recents per group', async () => {
    const db = createTestDb();
    const id = await db.insertSticker({ fileId: 'F', fileUniqueId: 'U', groupScope: '' });
    await db.recordStickerUse(id, 'g1', Date.now() - 1000);
    await db.recordStickerUse(id, 'g1', Date.now());
    expect(await db.recentStickerIds('g1', 5)).toEqual([id]);
    const row = await db.getSticker(id);
    expect(row?.usage_count).toBe(2);
  });

  it('isolates sticker scopes', async () => {
    const db = createTestDb();
    await db.insertSticker({ fileId: 'FA', fileUniqueId: 'UA', groupScope: 'gA' });
    const inB = await db.listStickers({ groupScope: 'gB' });
    expect(inB).toHaveLength(0);
    const inA = await db.listStickers({ groupScope: 'gA' });
    expect(inA).toHaveLength(1);
  });
});
