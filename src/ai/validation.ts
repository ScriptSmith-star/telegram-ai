// ============================================================================
// Structured output validation & action allowlisting.
// The model never decides permissions — deterministic code does.
// ============================================================================

import { z } from 'zod';

/** The exact set of actions the agent loop may ever execute. */
export const ALLOWED_ACTIONS = [
  'IGNORE',
  'SEND_MESSAGE',
  'REPLY_TO_MESSAGE',
  'SEND_STICKER',
  'SEND_GIF',
  'ADD_REACTION',
  'SEND_MEDIA',
  'ASK_QUESTION',
  'START_CONVERSATION',
  'STORE_MEMORY',
  'UPDATE_MEMORY',
  'FORGET_MEMORY',
  'UPDATE_EMOTIONAL_STATE',
  'UPDATE_RELATIONSHIP',
  'UPDATE_PERSONALITY',
  'SUMMARIZE_CONVERSATION',
  'SCHEDULE_ACTION',
  'CANCEL_ACTION',
  'ENTER_QUIET_MODE',
] as const;

export type AllowedAction = (typeof ALLOWED_ACTIONS)[number];

const actionEnum = z.enum(ALLOWED_ACTIONS);

export const structuredOutputSchema = z.object({
  action: actionEnum,
  text: z.string().max(4000).nullable().optional(),
  replyTarget: z.number().nullable().optional(),
  stickerIntent: z.string().nullable().optional(),
  reaction: z.string().nullable().optional(),
  emotionDelta: z.record(z.number()).nullable().optional(),
  memoryCandidates: z.array(z.string()).max(10).nullable().optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
});

export type StructuredOutput = z.infer<typeof structuredOutputSchema>;

export interface ParseResult {
  ok: boolean;
  value?: StructuredOutput;
  error?: string;
}

/** Extract the first balanced JSON object from model text. */
export function extractJsonObject(raw: string): string | null {
  let text = raw.trim();
  // Strip ```json fences if present.
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence?.[1]) text = fence[1].trim();
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      continue;
    }
    if (ch === '"') inString = !inString;
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Parse + validate model output into a StructuredOutput. */
export function parseStructuredOutput(raw: string): ParseResult {
  const json = extractJsonObject(raw);
  if (!json) return { ok: false, error: 'no_json_object' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  const res = structuredOutputSchema.safeParse(parsed);
  if (!res.success) {
    return { ok: false, error: `schema:${res.error.issues[0]?.message ?? 'invalid'}` };
  }
  return { ok: true, value: res.data };
}

/** Actions that never require model output validation (deterministic paths). */
export function isAllowedAction(action: string): action is AllowedAction {
  return (ALLOWED_ACTIONS as readonly string[]).includes(action);
}

/**
 * Reply targets must belong to the current conversation.
 * Allowed: the triggering message id, or any recent message id in this chat.
 */
export function replyTargetAllowed(
  replyTarget: number | null | undefined,
  triggerMessageId: number,
  recentMessageIds: readonly number[],
): boolean {
  if (replyTarget === null || replyTarget === undefined) return true;
  if (!Number.isInteger(replyTarget)) return false;
  if (replyTarget === triggerMessageId) return true;
  return recentMessageIds.includes(replyTarget);
}

/** Basic content policy for outgoing text: length + emoji storm guard. */
export function postProcessOutgoing(
  text: string,
  opts: { maxChars: number; maxEmoji?: number },
): { text: string; trimmed: boolean } {
  let out = text.trim();
  let trimmed = false;
  if (out.length > opts.maxChars) {
    out = out.slice(0, Math.max(1, opts.maxChars - 1)).trimEnd() + '…';
    trimmed = true;
  }
  const maxEmoji = opts.maxEmoji ?? 4;
  const emojiMatches = out.match(/[\p{Extended_Pictographic}]/gu) ?? [];
  if (emojiMatches.length > maxEmoji) {
    // Keep the first occurrences, drop the rest.
    let seen = 0;
    out = out.replace(/[\p{Extended_Pictographic}]/gu, (m) => {
      seen++;
      return seen <= maxEmoji ? m : '';
    });
    out = out.replace(/\s{2,}/g, ' ').trim();
    trimmed = true;
  }
  return { text: out, trimmed };
}

/** Banned assistant-sounding Persian openers (see spec §13). */
export const FORBIDDEN_PHRASES = [
  '\u062D\u062A\u0645\u0627\u064B \u062F\u0648\u0633\u062A \u0639\u0632\u06CC\u0632',
  '\u0633\u0648\u0623\u0627\u0644 \u0628\u0633\u06CC\u0627\u0631 \u062E\u0648\u0628\u06CC \u067E\u0631\u0633\u06CC\u062F\u06CC',
  '\u062E\u0648\u0634\u062D\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u0645 \u06A9\u0647 \u06A9\u0645\u06A9\u062A \u0631\u0627 \u0628\u06A9\u0646\u0645',
  '\u0628\u0647 \u0639\u0646\u0648\u0627\u0646 \u06CC\u06A9 \u0645\u062F\u0644 \u0647\u0648\u0634 \u0645\u0635\u0646\u0648\u0639\u06CC',
  '\u0627\u06AF\u0631 \u0633\u0648\u0622\u0644 \u062F\u06CC\u06AF\u0631\u06CC \u062F\u0627\u0634\u062A\u06CC \u062F\u0631 \u062E\u062F\u0645\u062A\u0645',
  '\u0627\u0645\u06CC\u062F\u0648\u0627\u0631\u0645 \u0627\u06CC\u0646 \u067E\u0627\u0633\u062E \u0628\u0631\u0627\u06CC\u062A \u0645\u0641\u06CC\u062F \u0628\u0627\u0634\u062F',
];

/** Strip banned opener phrases from outgoing text. */
export function stripForbiddenPhrases(text: string): string {
  let out = text;
  for (const p of FORBIDDEN_PHRASES) {
    if (out.startsWith(p)) {
      out = out.slice(p.length).replace(/^[:,،:\s]+/, '');
    }
  }
  return out.trim();
}
