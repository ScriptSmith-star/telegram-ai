// ============================================================================
// Small text / math helpers shared across modules.
// ============================================================================

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Deterministic-friendly random helper; injectable for tests. */
export type Rng = () => number;
export const defaultRng: Rng = () => Math.random();

export function chance(rng: Rng, p: number): boolean {
  return rng() < p;
}

export function pickRandom<T>(items: readonly T[], rng: Rng): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.floor(rng() * items.length) % items.length];
}

/** Linear interpolation helper. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const EMOJI_RE =
  /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{200D}]/u;

/** Count emoji grapheme-ish occurrences (approximate, good enough for limits). */
export function countEmoji(input: string): number {
  const matches = input.match(new RegExp(EMOJI_RE.source, 'gu'));
  return matches ? matches.length : 0;
}

export function truncate(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  return input.slice(0, maxChars - 1).trimEnd() + '…';
}

/** Short random-ish id without external deps (crypto available in Workers & Node). */
export function newId(prefix = ''): string {
  const uuid = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return prefix ? `${prefix}_${uuid}` : uuid;
}

/** Timing-safe string equality for webhook secrets. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) {
    // Still perform a comparison to reduce timing signal on length.
    let diff = ab.length ^ bb.length;
    for (let i = 0; i < Math.max(ab.length, bb.length); i++) {
      diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
    }
    return false;
  }
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i]! ^ bb[i]!;
  return diff === 0;
}

/** JSON parse that never throws. */
export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Parse a JSON array from a DB text column with a fallback. */
export function safeArray(raw: string | null | undefined): string[] {
  const v = safeJson<unknown>(raw, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
