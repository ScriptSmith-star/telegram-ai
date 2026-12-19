import { describe, it, expect } from 'vitest';
import {
  normalizeForSearch,
  normalizeForMatch,
  collapseRepeats,
  tokenize,
  tokenSimilarity,
  toLatinDigits,
  toPersianDigits,
  sanitizeOutgoing,
  containsPersian,
} from '../src/utils/persian';

describe('Persian normalization', () => {
  it('folds Arabic Yeh and Kaf to Persian forms', () => {
    expect(normalizeForSearch('كتاب يك')).toContain('کتاب');
    expect(normalizeForSearch('كتاب يك')).toContain('یک');
    expect(normalizeForSearch('علي')).toBe('علی');
  });

  it('converts Persian and Arabic digits to Latin', () => {
    expect(toLatinDigits('۱۲۳')).toBe('123');
    expect(toLatinDigits('٤٥٦')).toBe('456');
    expect(toPersianDigits('123')).toBe('۱۲۳');
  });

  it('removes ZWNJ, diacritics and punctuation for matching', () => {
    expect(normalizeForSearch('می\u200Cروم!؟')).toBe('میروم');
    expect(normalizeForSearch('قُرآن')).toBe('قران');
  });

  it('collapses informal character repetition', () => {
    expect(collapseRepeats('عااااالی')).toBe('عالی');
    expect(collapseRepeats('خییییییلی')).toBe('خیلی');
    // short runs (double letters) are preserved
    expect(collapseRepeats('خوب')).toBe('خوب');
  });

  it('tokenizes into unique Persian words', () => {
    const tokens = tokenize('سلام سلام، خوبی؟ من خوبم');
    expect(tokens).toContain('سلام');
    expect(tokens).toContain('خوبی');
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('computes token similarity for deduplication', () => {
    expect(tokenSimilarity('من امروز می‌روم خانه', 'امروز می‌روم خانه')).toBeGreaterThan(0.5);
    expect(tokenSimilarity('این یک جمله کاملاً متفاوت است', 'بازی فوتبال دیروز')).toBeLessThan(0.3);
  });

  it('sanitizes control characters from outgoing text', () => {
    const dirty = 'سلام\u0000\u0007 دنیا\u202E';
    const clean = sanitizeOutgoing(dirty);
    expect(clean).toBe('سلام دنیا');
  });

  it('detects Persian script', () => {
    expect(containsPersian('سلام')).toBe(true);
    expect(containsPersian('hello')).toBe(false);
  });

  it('normalized match form is stable for mixed Finglish', () => {
    const a = normalizeForMatch('ممنون ازت!');
    const b = normalizeForMatch('ممنون ازت');
    expect(a).toBe(b);
  });
});
