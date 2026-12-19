// ============================================================================
// Memory privacy: namespace construction, opt-out enforcement, redaction.
// ============================================================================

import type { MemoryVisibility } from '../database/repo';
import type { AppConfig } from '../config/env';
import { looksSensitive, redactPii } from '../security/injection';

export interface PrivacyContext {
  config: AppConfig;
  /** null for private chats; chat id for groups. */
  chatId: string | null;
  isPrivateChat: boolean;
  /** true when the user has NOT opted out of personal memory. */
  userAllowsPersonalMemory: boolean;
  /** Group admin has activated learning (consent). */
  groupConsent: boolean;
}

/**
 * Build the visibility set for a retrieval/insertion operation.
 * - Private chats never expose GROUP namespaces.
 * - Group reads never expose PRIVATE_USER namespaces of other users.
 * - Personal memory requires feature flag + user opt-in + group consent.
 */
export function buildVisibilityForUser(
  ctx: PrivacyContext & { userId: string | null },
): MemoryVisibility {
  const groupIds: string[] = [];
  if (!ctx.isPrivateChat && ctx.chatId && ctx.groupConsent) {
    groupIds.push(ctx.chatId);
  }
  const personalOk =
    ctx.config.features.memory &&
    ctx.config.features.personalMemory &&
    ctx.userAllowsPersonalMemory &&
    ctx.userId !== null &&
    (ctx.groupConsent || ctx.isPrivateChat);
  return {
    groupIds,
    userId: personalOk ? ctx.userId : null,
    includeGlobal: true,
    includeTemporary: true,
  };
}

/** Scope for storing a NEW memory derived from a message. */
export function scopeFor(
  ctx: PrivacyContext & { userId: string | null },
): 'GROUP' | 'GROUP_USER' | 'PRIVATE_USER' | null {
  if (ctx.isPrivateChat) {
    if (!ctx.config.features.memory || !ctx.userAllowsPersonalMemory || !ctx.userId) return null;
    return 'PRIVATE_USER';
  }
  if (!ctx.groupConsent) return null;
  if (ctx.userAllowsPersonalMemory && ctx.config.features.personalMemory && ctx.userId) {
    return 'GROUP_USER';
  }
  return 'GROUP';
}

/** Privacy eligibility for a piece of text (pre-AI extraction gate). */
export function isPrivacyEligible(text: string): boolean {
  if (looksSensitive(text)) return false;
  return true;
}

/**
 * Prepare text for storage: redact PII. Content that is fundamentally
 * sensitive is rejected earlier by isPrivacyEligible.
 */
export function sanitizeForStorage(text: string): string {
  return redactPii(text).slice(0, 1000);
}

/** Prepare text for outbound AI requests (best-effort redaction). */
export function sanitizeForProvider(text: string): string {
  return redactPii(text);
}
