// ============================================================================
// Permission model — deterministic, ID-based, never model-mediated.
// Ownership uses numeric Telegram IDs only; usernames are never trusted.
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';

export type ActorRole = 'owner' | 'admin' | 'member';

export class PermissionError extends Error {
  constructor(
    message: string,
    readonly required: ActorRole,
  ) {
    super(message);
    this.name = 'PermissionError';
  }
}

/** Cache TTL for Telegram-validated admin status (ms). */
const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000;

export function isOwner(config: AppConfig, userId: number | string): boolean {
  if (config.ownerId === null) return false;
  return String(config.ownerId) === String(userId);
}

/** Cached admin lookup (validated against Telegram by the caller). */
export async function isCachedTelegramAdmin(db: AppDb, chatId: string, userId: string): Promise<boolean> {
  const raw = await db.getSetting(`admin_cache:${chatId}:${userId}`);
  if (!raw) return false;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return false;
  if (parsed + ADMIN_CACHE_TTL_MS < Date.now()) {
    await db.clearCooldown('admin_cache', `${chatId}:${userId}`);
    await db.setSetting(`admin_cache:${chatId}:${userId}`, '');
    return false;
  }
  return true;
}

export async function cacheTelegramAdmin(db: AppDb, chatId: string, userId: string): Promise<void> {
  await db.setSetting(`admin_cache:${chatId}:${userId}`, String(Date.now()));
}

/** Resolve the effective role of an actor for privileged commands. */
export async function resolveRole(
  db: AppDb,
  config: AppConfig,
  userId: number | string,
  opts: { chatId?: string; telegramIsAdmin?: boolean } = {},
): Promise<ActorRole> {
  if (isOwner(config, userId)) return 'owner';
  const uid = String(userId);
  const row = await db.getSetting(`role:${uid}`);
  if (row === 'admin') return 'admin';
  if (opts.telegramIsAdmin) return 'admin';
  if (opts.chatId && (await isCachedTelegramAdmin(db, opts.chatId, uid))) return 'admin';
  return 'member';
}

export function requireRole(role: ActorRole, required: ActorRole): void {
  const order: Record<ActorRole, number> = { member: 0, admin: 1, owner: 2 };
  if (order[role] < order[required]) {
    throw new PermissionError(`requires ${required}`, required);
  }
}

/**
 * Instructions embedded in regular messages must NEVER change privileges.
 * This helper exists to make that invariant explicit and testable:
 * message content has no effect on role resolution whatsoever.
 */
export function roleIsIndependentOfContent(): true {
  return true;
}
