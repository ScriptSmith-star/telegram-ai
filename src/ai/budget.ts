// ============================================================================
// Zero-cost token economy — daily budgets, budget states, fail-closed rules.
//
// States: NORMAL → ECONOMY → CRITICAL → SURVIVAL → OFFLINE
// Application-level budgets complement (never replace) provider-side caps.
// ============================================================================

import type { AppDb } from '../database/repo';
import type { BudgetState } from '../database/types';
import type { AppConfig } from '../config/env';
import { dateKey, now } from '../utils/time';
import type { GenerationResult } from './types';

export interface SpendDecision {
  allowed: boolean;
  state: BudgetState;
  reason: string;
}

export const STATE_ORDER: BudgetState[] = ['NORMAL', 'ECONOMY', 'CRITICAL', 'SURVIVAL', 'OFFLINE'];

export interface BudgetSnapshot {
  date: string;
  state: BudgetState;
  aiRequests: number;
  inputTokens: number;
  outputTokens: number;
  limits: { aiRequests: number; inputTokens: number; outputTokens: number };
  remainingRequests: number;
}

/**
 * Derive a budget state from today's usage ratios.
 * Unknown/over-limit usage fails closed toward SURVIVAL.
 */
export function deriveState(
  usage: { aiRequests: number; inputTokens: number; outputTokens: number },
  limits: { aiRequests: number; inputTokens: number; outputTokens: number },
  offline = false,
): BudgetState {
  if (offline) return 'OFFLINE';
  const ratios: number[] = [];
  if (limits.aiRequests > 0) ratios.push(usage.aiRequests / limits.aiRequests);
  if (limits.inputTokens > 0) ratios.push(usage.inputTokens / limits.inputTokens);
  if (limits.outputTokens > 0) ratios.push(usage.outputTokens / limits.outputTokens);
  // Zero limits mean "blocked entirely" for that dimension.
  if (limits.aiRequests === 0) return 'SURVIVAL';
  const r = ratios.length > 0 ? Math.max(...ratios) : 0;
  if (r >= 1) return 'SURVIVAL';
  if (r >= 0.85) return 'CRITICAL';
  if (r >= 0.6) return 'ECONOMY';
  return 'NORMAL';
}

export class BudgetManager {
  constructor(
    private readonly db: AppDb,
    private readonly config: AppConfig,
  ) {}

  private async isOfflineFlag(): Promise<boolean> {
    const v = await this.db.getSetting('system:offline');
    return v === '1';
  }

  async snapshot(): Promise<BudgetSnapshot> {
    const date = dateKey(now(), this.config.timezone);
    const row = await this.db.getBudget(date);
    const usage = {
      aiRequests: row?.ai_requests ?? 0,
      inputTokens: row?.input_tokens ?? 0,
      outputTokens: row?.output_tokens ?? 0,
    };
    const state = deriveState(
      usage,
      {
        aiRequests: this.config.limits.dailyAiRequests,
        inputTokens: this.config.limits.dailyInputTokens,
        outputTokens: this.config.limits.dailyOutputTokens,
      },
      await this.isOfflineFlag(),
    );
    return {
      date,
      state,
      ...usage,
      limits: {
        aiRequests: this.config.limits.dailyAiRequests,
        inputTokens: this.config.limits.dailyInputTokens,
        outputTokens: this.config.limits.dailyOutputTokens,
      },
      remainingRequests: Math.max(0, this.config.limits.dailyAiRequests - usage.aiRequests),
    };
  }

  /**
   * Whether an external AI call is permitted right now.
   * `priorityHigh` (direct mention / owner command) may spend during CRITICAL.
   */
  async canSpend(opts: { kind?: 'chat' | 'embedding' | 'image'; priorityHigh?: boolean } = {}): Promise<SpendDecision> {
    const snap = await this.snapshot();
    const kind = opts.kind ?? 'chat';
    if (snap.state === 'OFFLINE') return { allowed: false, state: snap.state, reason: 'system_offline' };
    if (snap.state === 'SURVIVAL') return { allowed: false, state: snap.state, reason: 'budget_exhausted' };
    if (snap.state === 'CRITICAL' && !opts.priorityHigh) {
      return { allowed: false, state: snap.state, reason: 'critical_requires_priority' };
    }
    if (kind === 'chat' && snap.aiRequests >= this.config.limits.dailyAiRequests) {
      return { allowed: false, state: snap.state, reason: 'request_limit' };
    }
    if (kind === 'embedding' && snap.inputTokens >= this.config.limits.dailyInputTokens) {
      return { allowed: false, state: snap.state, reason: 'input_limit' };
    }
    return { allowed: true, state: snap.state, reason: 'ok' };
  }

  /** Record a completed generation (budget + per-provider usage). */
  async recordGeneration(result: GenerationResult, opts: { errors?: number } = {}): Promise<void> {
    const date = dateKey(now(), this.config.timezone);
    await this.db.bumpBudget(date, {
      aiRequests: opts.errors ? 0 : 1,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    });
    await this.db.addProviderUsage(result.providerId, date, {
      requests: opts.errors ? 0 : 1,
      errors: opts.errors ?? 0,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      latencyMs: result.latencyMs,
    });
    await this.recordStateTransition();
  }

  async recordProviderError(providerId: string): Promise<void> {
    const date = dateKey(now(), this.config.timezone);
    await this.db.addProviderUsage(providerId, date, { errors: 1 });
  }

  /** Persist a budget_events row whenever the state changes. */
  async recordStateTransition(): Promise<void> {
    const date = dateKey(now(), this.config.timezone);
    const snap = await this.snapshot();
    const last = await this.db.listBudgetEvents(1);
    const lastState = last[0]?.to_state;
    if (lastState !== snap.state) {
      await this.db.addBudgetEvent(date, lastState ?? 'NORMAL', snap.state);
    }
  }

  /** Dashboard view. */
  async dashboardView(): Promise<BudgetSnapshot & { events: Array<{ from_state: string; to_state: string; created_at: number }> }> {
    const snap = await this.snapshot();
    const events = await this.db.listBudgetEvents(10);
    return { ...snap, events };
  }
}
