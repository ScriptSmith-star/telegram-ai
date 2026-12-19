import { describe, it, expect } from 'vitest';
import {
  parseStructuredOutput,
  extractJsonObject,
  replyTargetAllowed,
  postProcessOutgoing,
  stripForbiddenPhrases,
  isAllowedAction,
  ALLOWED_ACTIONS,
  FORBIDDEN_PHRASES,
} from '../src/ai/validation';

describe('structured output parsing', () => {
  it('parses a valid JSON object', () => {
    const res = parseStructuredOutput('{"action":"REPLY_TO_MESSAGE","text":"سلام","confidence":0.9}');
    expect(res.ok).toBe(true);
    expect(res.value?.action).toBe('REPLY_TO_MESSAGE');
    expect(res.value?.text).toBe('سلام');
  });

  it('parses fenced JSON', () => {
    const res = parseStructuredOutput('```json\n{"action":"IGNORE"}\n```');
    expect(res.ok).toBe(true);
    expect(res.value?.action).toBe('IGNORE');
  });

  it('extracts JSON embedded in prose', () => {
    const res = parseStructuredOutput('این پاسخ من است: {"action":"SEND_STICKER","stickerIntent":"LAUGH"} ممنون');
    expect(res.ok).toBe(true);
    expect(res.value?.action).toBe('SEND_STICKER');
  });

  it('rejects garbage (provider returning invalid JSON)', () => {
    expect(parseStructuredOutput('این متن اصلاً جیسون نیست').ok).toBe(false);
    expect(parseStructuredOutput('{broken').ok).toBe(false);
  });

  it('rejects actions outside the allowlist', () => {
    const res = parseStructuredOutput('{"action":"EXEC_SQL"}');
    expect(res.ok).toBe(false);
  });

  it('rejects out-of-range confidence', () => {
    const res = parseStructuredOutput('{"action":"IGNORE","confidence":5}');
    expect(res.ok).toBe(false);
  });

  it('keeps braces inside strings balanced', () => {
    const raw = 'x {"action":"SEND_MESSAGE","text":"بیایم {اینطوری} بگیم"} y';
    expect(extractJsonObject(raw)).toContain('اینطوری');
    const res = parseStructuredOutput(raw);
    expect(res.ok).toBe(true);
    expect(res.value?.text).toContain('{اینطوری}');
  });

  it('allowlist contains every spec action (sample)', () => {
    for (const a of ['IGNORE', 'SEND_MESSAGE', 'REPLY_TO_MESSAGE', 'SEND_STICKER', 'STORE_MEMORY', 'ENTER_QUIET_MODE']) {
      expect(isAllowedAction(a)).toBe(true);
      expect(ALLOWED_ACTIONS).toContain(a);
    }
    expect(isAllowedAction('DROP_TABLE')).toBe(false);
    expect(isAllowedAction('run_shell')).toBe(false);
  });
});

describe('reply target validation', () => {
  it('allows the trigger message and recent chat messages only', () => {
    expect(replyTargetAllowed(null, 100, [90, 91])).toBe(true);
    expect(replyTargetAllowed(100, 100, [])).toBe(true);
    expect(replyTargetAllowed(91, 100, [90, 91])).toBe(true);
    // belongs to another conversation → rejected
    expect(replyTargetAllowed(555, 100, [90, 91])).toBe(false);
    expect(replyTargetAllowed(1.5, 100, [90])).toBe(false);
  });
});

describe('outgoing post-processing', () => {
  it('enforces length limits', () => {
    const long = 'متن '.repeat(500);
    const res = postProcessOutgoing(long, { maxChars: 100 });
    expect(res.text.length).toBeLessThanOrEqual(100);
    expect(res.trimmed).toBe(true);
  });

  it('caps emoji storms', () => {
    const storm = 'سلام 😂😂😂😂😂😂😂 خوبی؟';
    const res = postProcessOutgoing(storm, { maxChars: 500, maxEmoji: 3 });
    const emojis = res.text.match(/\p{Extended_Pictographic}/gu) ?? [];
    expect(emojis.length).toBeLessThanOrEqual(3);
  });

  it('strips forbidden assistant-style openers', () => {
    const text = `${FORBIDDEN_PHRASES[0]} دوست عزیز، در خدمتم`;
    const out = stripForbiddenPhrases(text);
    expect(out.startsWith(FORBIDDEN_PHRASES[0])).toBe(false);
  });
});
