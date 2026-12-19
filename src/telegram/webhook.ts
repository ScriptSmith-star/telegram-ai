// ============================================================================
// Webhook endpoint: secret validation, size limits, atomic update dedup,
// dispatch to commands / orchestrator. Always answers Telegram quickly.
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import { timingSafeEqualStr } from '../utils/text';
import { parseUpdate, type AgentEvent } from './events';

export const MAX_BODY_BYTES = 1_000_000;
export const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

export interface WebhookDeps {
  db: AppDb;
  config: AppConfig;
  onEvent: (ev: AgentEvent) => Promise<void>;
  onCallback?: (cb: CallbackUpdate) => Promise<void>;
}

export interface CallbackUpdate {
  updateId: number;
  callbackData: string;
  fromId: number;
  messageId: number;
  chatId: string;
}

/** Timing-safe secret comparison against the configured webhook secret. */
export function validateSecret(request: Request, secret: string): boolean {
  if (!secret) return false; // fail closed when secret is not configured
  const provided = request.headers.get(SECRET_HEADER) ?? '';
  return timingSafeEqualStr(provided, secret);
}

/** Read and parse the update body with a hard size cap. */
export async function readUpdate(request: Request): Promise<unknown> {
  const len = request.headers.get('content-length');
  if (len && Number(len) > MAX_BODY_BYTES) {
    throw new BodyError('payload too large');
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new BodyError('payload too large');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyError('invalid json');
  }
}

export class BodyError extends Error {}

/** Claim an update id; returns false when it was already processed. */
export async function claimUpdate(db: AppDb, updateId: number): Promise<boolean> {
  return db.markUpdateProcessed(updateId);
}

/** Release a claim so Telegram's retry can reprocess a failed update. */
export async function releaseUpdate(db: AppDb, updateId: number): Promise<void> {
  await db.releaseUpdate(updateId);
}

/**
 * Full webhook handler.
 * Returns HTTP responses; never throws for expected failures.
 */
export async function handleWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 });
  }
  if (!validateSecret(request, deps.config.webhookSecret)) {
    return new Response('unauthorized', { status: 401 });
  }

  let update: unknown;
  try {
    update = await readUpdate(request);
  } catch (err) {
    if (err instanceof BodyError) return new Response(err.message, { status: 400 });
    return new Response('bad request', { status: 400 });
  }

  const updateId = extractUpdateId(update);
  if (updateId === null) {
    // Nothing actionable — ack so Telegram stops retrying.
    return new Response('ok', { status: 200 });
  }

  const claimed = await claimUpdate(deps.db, updateId);
  if (!claimed) {
    // Duplicate delivery — ack without reprocessing (test case #12).
    return new Response('ok', { status: 200 });
  }

  try {
    const cb = parseCallbackUpdate(update);
    if (cb) {
      if (deps.onCallback) await deps.onCallback(cb);
      return new Response('ok', { status: 200 });
    }

    const ev = parseUpdate(update, [deps.config.botName, '\u0622\u0646\u06CC\u0645\u0627']);
    if (ev) {
      await deps.onEvent(ev);
    }
    return new Response('ok', { status: 200 });
  } catch (err) {
    // Release the claim so Telegram may retry this update.
    await releaseUpdate(deps.db, updateId);
    return new Response('internal error', { status: 500 });
  }
}

export function extractUpdateId(update: unknown): number | null {
  if (update && typeof update === 'object' && typeof (update as { update_id?: unknown }).update_id === 'number') {
    return (update as { update_id: number }).update_id;
  }
  return null;
}

export function parseCallbackUpdate(update: unknown): CallbackUpdate | null {
  if (!update || typeof update !== 'object') return null;
  const u = update as Record<string, unknown>;
  const cq = u.callback_query as Record<string, unknown> | undefined;
  if (!cq || typeof u.update_id !== 'number') return null;
  const data = cq.data;
  const from = cq.from as Record<string, unknown> | undefined;
  const msg = cq.message as Record<string, unknown> | undefined;
  const chat = msg?.chat as Record<string, unknown> | undefined;
  if (typeof data !== 'string' || !from || typeof from.id !== 'number') return null;
  if (!msg || typeof msg.message_id !== 'number' || !chat || typeof chat.id !== 'number') return null;
  return {
    updateId: u.update_id,
    callbackData: data,
    fromId: from.id,
    messageId: msg.message_id,
    chatId: String(chat.id),
  };
}
