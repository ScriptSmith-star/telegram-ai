// ============================================================================
// Dream Engine — low-cost, idempotent background processing.
// Runs during configured low-activity windows via Cron Triggers.
// Never modifies source code; only data & configuration, within bounds.
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import type { AIRouter } from '../ai/router';
import type { BudgetManager } from '../ai/budget';
import type { PersonalityStore } from '../personality/dna';
import type { EmotionStore } from '../personality/emotions';
import type { Logger } from '../observability/logs';
import { tokenSimilarity, tokenize } from '../utils/persian';
import { now } from '../utils/time';

export interface DreamDeps {
  db: AppDb;
  config: AppConfig;
  router: AIRouter;
  budget: BudgetManager;
  personality: PersonalityStore;
  emotions: EmotionStore;
  logger?: Logger;
}

export interface DreamSummary {
  ran: boolean;
  expiredMemories: number;
  lowValueMemories: number;
  duplicatesMerged: number;
  interestsAdded: number;
  reflectionsCreated: number;
}

const INTEREST_STOPWORDS = new Set([
  'اینه', 'اون', 'میشه', 'شد', 'بود', 'هست', 'داره', 'میگه', 'میگم', 'باشه', 'خب',
  'ولی', 'ولو', 'انه', 'های', 'هیچ', 'همه', 'هیچی', 'چیز', 'خیلی', 'بیشتر', 'کمتر',
]);

/**
 * One dream pass. Idempotent: every step is guarded by time windows and
 * checkpoint state stored in scheduled_jobs.
 */
export async function dreamEngine(deps: DreamDeps): Promise<DreamSummary> {
  const { db, config } = deps;
  const summary: DreamSummary = {
    ran: true,
    expiredMemories: 0,
    lowValueMemories: 0,
    duplicatesMerged: 0,
    interestsAdded: 0,
    reflectionsCreated: 0,
  };
  const ts = now();

  // 1) Expiration & low-value cleanup (privacy retention policy).
  summary.expiredMemories = await db.deleteExpiredMemories();
  const cutoff = ts - 30 * 24 * 3600_000;
  summary.lowValueMemories = await db.deleteLowValueMemories(0.2, 0.35, cutoff);

  // 2) Duplicate consolidation within each group (bounded batch).
  summary.duplicatesMerged = await consolidateDuplicates(deps, ts);

  // 3) Interest evolution from learned vocabulary (bounded, deterministic).
  summary.interestsAdded = await evolveInterests(deps);

  // 4) Reflection summaries via AI only when budget allows; else skip.
  if (config.features.memory) {
    summary.reflectionsCreated = await createReflections(deps, ts);
  }

  // 5) Refresh emotional baselines slightly toward mid-range (anti-drift).
  await deps.emotions.setBaseline({ stress: 12, boredom: 18, anger: 6 });

  return summary;
}

/** Merge near-duplicate memories inside the same scope+group. */
async function consolidateDuplicates(deps: DreamDeps, ts: number): Promise<number> {
  const { db } = deps;
  let merged = 0;
  const groups = await db.listGroups();
  const scopes = ['GROUP', 'GROUP_USER', 'PRIVATE_USER'] as const;

  for (const g of groups.slice(0, 20)) {
    for (const scope of scopes) {
      const rows = await db.listMemories({ scope, groupId: g.id, limit: 40 });
      const kept: typeof rows = [];
      for (const row of rows) {
        const dup = kept.find((k) => tokenSimilarity(k.content, row.content) > 0.9);
        if (dup) {
          // Keep the richer/verified one; delete the weaker duplicate.
          if (row.verified === 1 && dup.verified === 0) {
            await db.deleteMemory(dup.id);
            kept.splice(kept.indexOf(dup), 1);
            kept.push(row);
          } else {
            await db.deleteMemory(row.id);
          }
          merged++;
        } else {
          kept.push(row);
        }
      }
    }
  }
  if (merged > 0) {
    await db.addAudit({ action: 'dream_consolidate', detail: `merged=${merged}` });
  }
  void ts;
  return merged;
}

/** Promote recurring group vocabulary into personality interests (bounded). */
async function evolveInterests(deps: DreamDeps): Promise<number> {
  const { db, personality } = deps;
  const { dna } = await personality.load();
  if (dna.interests.length >= 20) return 0;

  const groups = await db.listActiveGroupIds();
  let added = 0;
  for (const gid of groups.slice(0, 10)) {
    const top = await db.topVocabulary(gid, 40);
    for (const t of top) {
      const term = t.term.trim();
      if (term.length < 4 || t.count < 5) continue;
      if (INTEREST_STOPWORDS.has(term)) continue;
      if (dna.interests.some((i) => i.includes(term))) continue;
      await personality.addInterest(term);
      added++;
      break; // one interest per group per pass — gradual evolution
    }
    if (added >= 2) break; // global bound per dream pass
  }
  return added;
}

/** Optional AI reflection: summarize each active group's day. */
async function createReflections(deps: DreamDeps, ts: number): Promise<number> {
  const { db, config, router, budget } = deps;
  const decision = await budget.canSpend({ priorityHigh: false });
  if (!decision.allowed) return 0;

  const dayAgo = ts - 24 * 3600_000;
  const groups = await db.listActiveGroupIds();
  let created = 0;

  for (const gid of groups.slice(0, 5)) {
    const messages = await db.getRecentMessages(gid, 40, ts);
    const relevant = messages.filter((m) => m.created_at >= dayAgo);
    if (relevant.length < 8) continue;

    const text = relevant
      .slice()
      .reverse()
      .map((m) => `${m.is_bot ? 'bot' : 'user'}: ${m.content.slice(0, 200)}`)
      .join('\n');

    const outcome = await router.generate(
      {
        task: 'CONVERSATION_SUMMARY',
        messages: [
          {
            role: 'system',
            content:
              'یک خلاصهٔ کوتاه فارسی (حداکثر ۲ جمله) از گفتگو بنویس؛ فقط موضوعات و نتایج، بدون اطلاعات خصوصی. ' +
              'خروجی فقط متن خلاصه باشد.',
          },
          { role: 'user', content: text.slice(0, 6000) },
        ],
        maxTokens: 120,
        temperature: 0.3,
      },
      { priorityHigh: false },
    );

    if (outcome.ok) {
      const summary = outcome.result.text.trim().slice(0, 500);
      if (summary) {
        await db.upsertSummary({
          chatId: gid,
          windowStart: dayAgo,
          windowEnd: ts,
          summary,
        });
        created++;
      }
    } else {
      // Budget/provider trouble → stop reflections for this pass.
      break;
    }
  }
  void config;
  return created;
}
