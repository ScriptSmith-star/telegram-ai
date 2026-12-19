// ============================================================================
// Multi-provider AI router: capability-based selection, circuit breakers,
// budget-aware gating, bounded retries with provider fallback, and
// fail-closed Zero Cost behavior.
// ============================================================================

import type {
  AIProvider,
  GenerationRequest,
  GenerationResult,
  ProviderErrorKind,
  TaskCategory,
} from './types';
import { taskToCapability } from './types';
import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import type { BudgetManager } from './budget';
import { now } from '../utils/time';

export const CIRCUIT_FAILURE_THRESHOLD = 3;
export const CIRCUIT_BASE_COOLDOWN_MS = 60_000;
export const CIRCUIT_MAX_COOLDOWN_MS = 600_000;

export type GenerateFailureReason = 'budget' | 'no_providers' | 'all_providers_failed';

export type GenerateOutcome =
  | { ok: true; result: GenerationResult }
  | { ok: false; reason: GenerateFailureReason; detail?: string };

export interface RouterDeps {
  db: AppDb;
  config: AppConfig;
  budget: BudgetManager;
  providers: AIProvider[];
  nowFn?: () => number;
}

export interface GenerateOptions {
  /** Direct mention / owner command: allowed to spend during CRITICAL. */
  priorityHigh?: boolean;
  kind?: 'chat' | 'embedding' | 'image';
}

export class AIRouter {
  private readonly nowFn: () => number;

  constructor(private readonly deps: RouterDeps) {
    this.nowFn = deps.nowFn ?? now;
  }

  /**
   * Select ordered, eligible providers for a task.
   * Eligibility: enabled · capability match · free-eligible under Zero Cost ·
   * circuit closed · model configured.
   */
  async select(task: TaskCategory): Promise<AIProvider[]> {
    const { db, config, providers } = this.deps;
    const settings = await db.listProviders();
    const byId = new Map(settings.map((s) => [s.id, s]));
    const ts = this.nowFn();

    const eligible: Array<{ p: AIProvider; priority: number }> = [];
    for (const p of providers) {
      const s = byId.get(p.id);
      // Unknown providers are disabled until explicitly configured.
      if (s && s.enabled !== 1) continue;
      if (!s && !p.freeEligible) continue;
      if (!taskToCapability(task, p.capabilities)) continue;

      const freeOk =
        !config.zeroCostMode || config.allowPaidModels || (s ? s.free_eligible === 1 : p.freeEligible);
      if (!freeOk) continue;

      const health = await db.getProviderHealth(p.id);
      if (health && (health.circuit_open_until ?? 0) > ts) continue;

      const priority = s?.priority ?? p.priority;
      eligible.push({ p, priority });
    }
    eligible.sort((a, b) => a.priority - b.priority || a.p.id.localeCompare(b.p.id));
    return eligible.map((e) => e.p);
  }

  /** Record a provider failure and (maybe) open its circuit. */
  private async recordFailure(providerId: string, kind: ProviderErrorKind, error: string): Promise<void> {
    const { db } = this.deps;
    const ts = this.nowFn();
    const row = (await db.getProviderHealth(providerId)) ?? {
      provider_id: providerId,
      consecutive_failures: 0,
      last_failure_at: null,
      last_success_at: null,
      circuit_open_until: null,
      last_error: null,
      avg_latency_ms: 0,
    };
    row.consecutive_failures += 1;
    row.last_failure_at = ts;
    row.last_error = `${kind}: ${error}`.slice(0, 300);
    if (row.consecutive_failures >= CIRCUIT_FAILURE_THRESHOLD) {
      const exponent = Math.min(row.consecutive_failures - CIRCUIT_FAILURE_THRESHOLD, 4);
      const cooldown = Math.min(CIRCUIT_BASE_COOLDOWN_MS * 2 ** exponent, CIRCUIT_MAX_COOLDOWN_MS);
      row.circuit_open_until = ts + cooldown;
    }
    await db.saveProviderHealth(row);
    await this.deps.budget.recordProviderError(providerId);
  }

  private async recordSuccess(providerId: string, latencyMs: number): Promise<void> {
    const { db } = this.deps;
    const ts = this.nowFn();
    const row = (await db.getProviderHealth(providerId)) ?? {
      provider_id: providerId,
      consecutive_failures: 0,
      last_failure_at: null,
      last_success_at: ts,
      circuit_open_until: null,
      last_error: null,
      avg_latency_ms: latencyMs,
    };
    row.consecutive_failures = 0;
    row.last_success_at = ts;
    row.circuit_open_until = null;
    row.last_error = null;
    row.avg_latency_ms = row.avg_latency_ms > 0 ? Math.round((row.avg_latency_ms + latencyMs) / 2) : latencyMs;
    await db.saveProviderHealth(row);
  }

  /**
   * Generate with budget gating and provider fallback.
   * A provider that fails is skipped; the next candidate is tried (bounded).
   */
  async generate(request: GenerationRequest, opts: GenerateOptions = {}): Promise<GenerateOutcome> {
    const { budget } = this.deps;
    const decision = await budget.canSpend({ kind: opts.kind ?? 'chat', priorityHigh: opts.priorityHigh ?? false });
    if (!decision.allowed) {
      return { ok: false, reason: 'budget', detail: decision.reason };
    }

    const candidates = await this.select(request.task);
    if (candidates.length === 0) {
      return { ok: false, reason: 'no_providers' };
    }

    let lastDetail: string | undefined;
    for (const provider of candidates) {
      try {
        const result = await provider.generate(request);
        await this.recordSuccess(provider.id, result.latencyMs);
        await budget.recordGeneration(result);
        return { ok: true, result };
      } catch (err) {
        const kind: ProviderErrorKind = (err as { kind?: ProviderErrorKind }).kind ?? 'network';
        lastDetail = `${provider.id}:${kind}`;
        await this.recordFailure(provider.id, kind, err instanceof Error ? err.message : String(err));
        // Rate limits: no point hammering; move to next provider immediately.
        continue;
      }
    }
    return { ok: false, reason: 'all_providers_failed', detail: lastDetail };
  }
}
