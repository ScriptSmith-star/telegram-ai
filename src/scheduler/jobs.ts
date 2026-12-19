// ============================================================================
// Scheduled jobs: maintenance (*/5) + dream engine (nightly).
// Every job takes a lease (idempotent under overlapping cron fires) and
// records status/checkpoints in scheduled_jobs.
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import type { AIRouter } from '../ai/router';
import type { BudgetManager } from '../ai/budget';
import type { PersonalityStore } from '../personality/dna';
import type { EmotionStore } from '../personality/emotions';
import type { ActionExecutor } from '../telegram/sender';
import type { Logger } from '../observability/logs';
import { createLogger } from '../observability/logs';
import { dreamEngine } from './dream';
import { autonomousCheck } from './autonomous';
import { now, dateKey } from '../utils/time';

export interface SchedulerDeps {
  db: AppDb;
  config: AppConfig;
  router: AIRouter;
  budget: BudgetManager;
  personality: PersonalityStore;
  emotions: EmotionStore;
  executor: ActionExecutor;
  logger?: Logger;
}

const LEASE_MS = 4 * 60_000;

async function withLease(
  db: AppDb,
  jobName: string,
  fn: () => Promise<Record<string, unknown>>,
  logger?: Logger,
): Promise<void> {
  const acquired = await db.acquireJob(jobName, now() + LEASE_MS);
  if (!acquired) {
    logger?.info('job_skipped', { job: jobName });
    return;
  }
  try {
    const checkpoint = await fn();
    await db.completeJob(jobName, 'ok', checkpoint);
  } catch (err) {
    logger?.error('job_failed', { job: jobName, error: String(err) });
    await db.completeJob(jobName, `error:${String(err).slice(0, 120)}`);
  }
}

/** Maintenance pass — cheap, bounded, no AI. */
export async function maintenanceJob(deps: SchedulerDeps): Promise<void> {
  const { db, config, budget, emotions } = deps;
  await withLease(db, 'maintenance', async () => {
    const ts = now();
    const purgedCooldowns = await db.purgeCooldowns();
    const cutoff = ts - config.limits.rawMessageRetentionHours * 3600_000;
    const removedMessages = await db.deleteMessagesBefore(cutoff);
    const removedExpired = await db.deleteExpiredMemories();

    // Emotional decay (update-on-schedule keeps reads cheap).
    await emotions.decayPass('global');

    // Budget state transitions (also rolls into a new day automatically
    // because budgets are keyed by date).
    await budget.recordStateTransition();

    // Process pending privacy deletion jobs.
    const jobs = await db.listDeletionJobs('pending', 10);
    for (const job of jobs) {
      if (job.kind === 'user') await db.deleteMemoriesOfUser(job.target_id);
      else if (job.kind === 'group') await db.deleteMemoriesOfGroup(job.target_id);
      else if (job.kind === 'memory') await db.deleteMemory(job.target_id);
      await db.completeDeletionJob(job.id);
    }

    // Autonomous activity (per-group, consent & budget gated).
    await autonomousCheck(deps);

    return { purgedCooldowns, removedMessages, removedExpired, date: dateKey(ts, config.timezone) };
  }, deps.logger);
}

/** Nightly dream pass. */
export async function dreamJob(deps: SchedulerDeps): Promise<void> {
  const { db, logger } = deps;
  await withLease(
    db,
    'dream',
    async () => {
      const summary = await dreamEngine(deps);
      logger?.info('dream_done', { ...summary });
      return { ...summary, at: now() };
    },
    logger,
  );
}

/** Entry point from the Worker's scheduled() handler. */
export async function runScheduled(cron: string, deps: SchedulerDeps): Promise<void> {
  const logger = deps.logger ?? createLogger(deps.config.logLevel);
  deps.logger = logger;
  // Nightly dream at 03:20 — identified by the minute field.
  if (cron.includes('20 3')) {
    await dreamJob(deps);
    return;
  }
  await maintenanceJob(deps);
}
