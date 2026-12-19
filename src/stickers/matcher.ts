// ============================================================================
// Sticker intelligence: categorization, emotion matching, anti-repetition.
// Reuses Telegram file_id for sending; file_unique_id for identity.
// ============================================================================

import type { StickerRow } from '../database/types';
import { clamp01, type Rng, defaultRng } from '../utils/text';

export const STICKER_CATEGORIES = [
  'LAUGH',
  'FACEPALM',
  'SHOCK',
  'CONFUSION',
  'ANGER',
  'SADNESS',
  'EXCITEMENT',
  'DISBELIEF',
  'APPROVAL',
  'DISAPPROVAL',
  'SARCASM',
  'CELEBRATION',
  'AWKWARD',
  'BOREDOM',
  'GREETING',
  'GOODBYE',
  'THINKING',
  'TROLL',
  'CUTE',
  'RANDOM',
] as const;
export type StickerCategory = (typeof STICKER_CATEGORIES)[number];

/** Emoji → category heuristics (first match wins). */
const EMOJI_RULES: Array<[RegExp, StickerCategory]> = [
  [/😂|🤣|😆|😹|🤭|😄|😁/, 'LAUGH'],
  [/🤦|😑|🥴|🙄/, 'FACEPALM'],
  [/😱|😳|😮|🤯|❗/, 'SHOCK'],
  [/🤔|🧐|😕|❓/, 'CONFUSION'],
  [/😠|😡|🤬|💢/, 'ANGER'],
  [/😢|😭|😔|💔|🥹/, 'SADNESS'],
  [/🎉|🥳|🎊|🎆|🔥/, 'CELEBRATION'],
  [/😮‍💨|😒|🫤|🙃/, 'SARCASM'],
  [/👍|✅|🤝|💪|👌/, 'APPROVAL'],
  [/👎|❌|🚫/, 'DISAPPROVAL'],
  [/😅|😬|🫣|😳/, 'AWKWARD'],
  [/🥱|😴|💤/, 'BOREDOM'],
  [/👋|🤝|🙋|🌺/, 'GREETING'],
  [/🚪|🫡|✌️/, 'GOODBYE'],
  [/🤯|💡|🧠/, 'THINKING'],
  [/😈|🤡|🤪|👽/, 'TROLL'],
  [/🥰|😍|😻|🐰|🐱|🐶/, 'CUTE'],
  [/⭐|✨|🌙|🍀/, 'RANDOM'],
];

export function categorizeEmoji(emoji: string | null | undefined): StickerCategory {
  if (!emoji) return 'RANDOM';
  for (const [re, cat] of EMOJI_RULES) {
    if (re.test(emoji)) return cat;
  }
  return 'RANDOM';
}

export interface StickerIntent {
  category?: StickerCategory;
  /** Emotional tags to prefer (e.g. from emotion state). */
  emotionTags?: string[];
}

export interface MatchOptions {
  recentIds?: number[];
  rng?: Rng;
  /** 0..1 — group's sticker appetite; scales jitter and acceptance. */
  stickerFrequency?: number;
}

/**
 * Score and pick a sticker. Returns null when nothing fits
 * (caller should fall back to text or silence).
 */
export function selectSticker(
  pool: StickerRow[],
  intent: StickerIntent,
  opts: MatchOptions = {},
): StickerRow | null {
  const rng = opts.rng ?? defaultRng;
  const recent = new Set(opts.recentIds ?? []);
  if (pool.length === 0) return null;

  const candidates = pool.filter((s) => !recent.has(s.id));
  if (candidates.length === 0) return null;

  const freq = clamp01((opts.stickerFrequency ?? 70) / 100);

  interface Scored {
    sticker: StickerRow;
    score: number;
  }
  const scored: Scored[] = candidates.map((s) => {
    let score = 0;
    if (intent.category && s.category === intent.category) score += 0.5;
    if (intent.category && s.category === 'RANDOM') score += 0.1;
    if (intent.emotionTags && intent.emotionTags.length > 0) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(s.emotion_tags) as string[];
      } catch {
        tags = [];
      }
      const overlap = tags.filter((t) => intent.emotionTags!.includes(t));
      if (overlap.length > 0) score += 0.25;
    }
    score += Math.min(0.15, s.usage_count / 100) * (0.5 + freq * 0.5);
    score += clamp01(s.feedback_score) * 0.1;
    score += rng() * 0.2; // bounded randomness
    return { sticker: s, score };
  });

  scored.sort((a, b) => b.score - a.score);
  // Weighted pick among the top 3 to avoid mechanical repetition of #1.
  const top = scored.slice(0, 3);
  const total = top.reduce((sum, t) => sum + Math.max(0.01, t.score), 0);
  let r = rng() * total;
  for (const t of top) {
    r -= Math.max(0.01, t.score);
    if (r <= 0) return t.sticker;
  }
  return top[0]?.sticker ?? null;
}

/** Map a detected intent string (from the model) to a category safely. */
export function parseStickerIntent(raw: string | null | undefined): StickerCategory | null {
  if (!raw) return null;
  const up = raw.toUpperCase().trim();
  return (STICKER_CATEGORIES as readonly string[]).includes(up) ? (up as StickerCategory) : null;
}

/** Choose emotion tags reflecting the current emotional state. */
export function emotionTagsFor(emotions: { happiness: number; playfulness: number; stress: number; boredom: number }): string[] {
  const tags: string[] = [];
  if (emotions.happiness > 65) tags.push('happy');
  if (emotions.playfulness > 65) tags.push('playful');
  if (emotions.stress > 55) tags.push('stressed');
  if (emotions.boredom > 55) tags.push('bored');
  return tags;
}
