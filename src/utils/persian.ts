// ============================================================================
// Persian (Farsi) text intelligence — normalization, tokenization, detection.
// Original message text is preserved for conversational style; normalized text
// is used for retrieval, matching and deduplication.
// ============================================================================

/** Arabic Yeh (U+064A) and Alef Maksura (U+0649) → Persian Yeh (U+06CC). */
const ARABIC_YEH = /[\u064A\u0649]/g;
/** Arabic Kaf (U+0643) → Persian Kaf (U+06A9). */
const ARABIC_KAF = /\u0643/g;
/** Harakat / diacritics (fatha, damma, kasra, tanwin, sukun, superscript alef). */
const DIACRITICS = /[\u064B-\u0652\u0670\u0653-\u0655\u0640]/g;
/** Zero-width non-joiner & zero-width joiner. */
const ZWNJ = /[\u200C\u200D]/g;
/** Common Arabic letter variants folded to Persian equivalents. */
const LETTER_FOLDS: Array<[RegExp, string]> = [
  [/\u0622|\u0623|\u0625|\u0671/g, '\u0627'], // آ أ إ ٱ → ا
  [/\u0629/g, '\u0647'], // ة → ه
  [/\u0624/g, '\u0648'], // ؤ → و
  [/\u0626/g, '\u06CC'], // ئ → ی
];
/** Arabic-Indic (U+0660–0669) and Extended Arabic-Indic (U+06F0–06F9) digits. */
const PERSIAN_DIGITS = /[\u06F0-\u06F9]/g;
const ARABIC_DIGITS = /[\u0660-\u0669]/g;
/** Punctuation & symbols commonly used in Persian chat → space for matching. */
const PUNCTUATION = /[!-\/:-@\[-`{-~\u061F\u060C\u061B\u201C\u201D\u2018\u2019\u066A-\u066F\u00B0\u2026\u2014\u2013]+/g;

/** Convert Persian/Arabic digits to Latin digits. */
export function toLatinDigits(input: string): string {
  return input
    .replace(PERSIAN_DIGITS, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** Convert Latin digits to Persian digits (for display). */
export function toPersianDigits(input: string): string {
  return input.replace(/[0-9]/g, (d) => String.fromCharCode(0x06f0 + Number(d)));
}

/**
 * Full search-friendly normalization:
 * lowercase · Persian letter folds · Latin digits · strip diacritics/ZWNJ/punctuation ·
 * collapse whitespace.
 */
export function normalizeForSearch(input: string): string {
  let s = input.toLowerCase();
  s = s.replace(ARABIC_YEH, '\u06CC').replace(ARABIC_KAF, '\u06A9');
  for (const [re, rep] of LETTER_FOLDS) s = s.replace(re, rep);
  s = toLatinDigits(s);
  s = s.replace(DIACRITICS, '');
  s = s.replace(ZWNJ, '');
  s = s.replace(PUNCTUATION, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Light normalization for display-adjacent comparisons (keeps punctuation
 * structure but folds letters and digits).
 */
export function normalizeLight(input: string): string {
  let s = input.toLowerCase();
  s = s.replace(ARABIC_YEH, '\u06CC').replace(ARABIC_KAF, '\u06A9');
  for (const [re, rep] of LETTER_FOLDS) s = s.replace(re, rep);
  s = toLatinDigits(s);
  s = s.replace(DIACRITICS, '');
  return s.trim();
}

/**
 * Collapse informal character repetition ("عااااالی" → "عالی") for matching.
 * Preserves a single character of any run (letters only).
 */
export function collapseRepeats(input: string): string {
  return input.replace(/(\p{L})\1{2,}/gu, '$1');
}

/** Normalize + collapse repeats — the canonical form used for keyword matching. */
export function normalizeForMatch(input: string): string {
  return collapseRepeats(normalizeForSearch(input));
}

/** Split normalized text into unique word tokens (length ≥ 2), capped. */
export function tokenize(input: string, maxTokens = 24): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of normalizeForMatch(input).split(' ')) {
    const w = raw.trim();
    if (w.length < 2 || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= maxTokens) break;
  }
  return out;
}

/** True when the text contains Persian/Arabic script characters. */
export function containsPersian(input: string): boolean {
  return /[\u0600-\u06FF]/.test(input);
}

/**
 * Strip characters that should never appear in outgoing Telegram messages
 * (control chars, bidi overrides) while keeping emoji and Persian text.
 */
export function sanitizeOutgoing(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

/**
 * Crude similarity for deduplication: Jaccard index over token sets.
 * Returns 0..1.
 */
export function tokenSimilarity(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 && tb.size === 0) return 1;
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}
