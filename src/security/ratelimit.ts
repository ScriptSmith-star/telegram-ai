// ============================================================================
// Token-bucket rate limiting backed by D1 (survives restarts, works across
// concurrent isolates with last-writer-wins semantics — good enough as a
// soft limit; hard per-update dedup is handled separately).
// ============================================================================

import type { AppDb } from '../database/repo';

export interface BucketConfig {
  capacity: number;
  refillPerSecond: number;
}

export const DEFAULT_CHAT_LIMIT: BucketConfig = { capacity: 12, refillPerSecond: 0.25 };
export const DEFAULT_GLOBAL_LIMIT: BucketConfig = { capacity: 60, refillPerSecond: 1 };

export class RateLimiter {
  constructor(private readonly db: AppDb) {}

  /**
   * Consume one token from the bucket.
   * Returns true when the action is allowed.
   */
  async allow(key: string, cfg: BucketConfig, now = Date.now()): Promise<boolean> {
    const row = await this.db.getBucket(key);
    const elapsedSec = row ? Math.max(0, (now - row.updated_at) / 1000) : cfg.capacity / cfg.refillPerSecond;
    const current = row ? Math.min(cfg.capacity, row.tokens + elapsedSec * cfg.refillPerSecond) : cfg.capacity;
    if (current < 1) {
      if (row) await this.db.setBucket(key, current);
      else await this.db.setBucket(key, 0);
      return false;
    }
    await this.db.setBucket(key, current - 1);
    return true;
  }

  /** Non-consuming peek. */
  async peek(key: string, cfg: BucketConfig, now = Date.now()): Promise<number> {
    const row = await this.db.getBucket(key);
    if (!row) return cfg.capacity;
    const elapsedSec = Math.max(0, (now - row.updated_at) / 1000);
    return Math.min(cfg.capacity, row.tokens + elapsedSec * cfg.refillPerSecond);
  }
}
