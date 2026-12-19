// ============================================================================
// Dashboard API — authenticated JSON endpoints for the admin UI.
// Auth: Bearer DASHBOARD_TOKEN (never cookies → CSRF surface is minimal).
// If DASHBOARD_TOKEN is not configured, the API refuses to serve (fail closed).
// ============================================================================

import type { AppConfig } from '../config/env';
import type { AppDb } from '../database/repo';
import type { BudgetManager } from '../ai/budget';
import type { PersonalityStore, CommunicationMode } from '../personality/dna';
import { TRAIT_KEYS, setTrait, COMMUNICATION_MODES } from '../personality/dna';
import type { EmotionStore } from '../personality/emotions';
import { EMOTION_DIMENSIONS } from '../personality/emotions';
import { timingSafeEqualStr } from '../utils/text';
import { dateKey, now } from '../utils/time';

export interface DashboardDeps {
  db: AppDb;
  config: AppConfig;
  budget: BudgetManager;
  personality: PersonalityStore;
  emotions: EmotionStore;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function authorize(request: Request, config: AppConfig): Response | null {
  if (!config.dashboardToken) {
    return json({ error: 'dashboard_not_configured', hint: 'Set the DASHBOARD_TOKEN secret first.' }, 503);
  }
  const auth = request.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !timingSafeEqualStr(token, config.dashboardToken)) {
    return json({ error: 'unauthorized' }, 401);
  }
  return null;
}

/** Route a dashboard API request. Returns null when the path doesn't match. */
export async function handleDashboardApi(request: Request, deps: DashboardDeps): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/dashboard/')) return null;

  const denied = authorize(request, deps.config);
  if (denied) return denied;

  const path = url.pathname.slice('/api/dashboard/'.length);
  const method = request.method;

  try {
    if (method === 'GET' && path === 'overview') {
      const today = dateKey(now(), deps.config.timezone);
      const stats = await deps.db.getOverviewStats(today);
      const snap = await deps.budget.snapshot();
      const { dna, mode } = await deps.personality.load();
      const emo = await deps.emotions.load();
      const providers = await deps.db.listProviders();
      return json({
        bot: {
          name: deps.config.botName,
          environment: deps.config.environment,
          zeroCostMode: deps.config.zeroCostMode,
        },
        stats,
        budget: snap,
        personality: { version: dna.version, mode, nickname: dna.nickname },
        emotions: emo.emotions,
        providerCount: providers.length,
        currentProvider: providers.find((p) => p.enabled === 1)?.id ?? null,
        failedOperations: stats.failedOperations,
      });
    }

    if (method === 'GET' && path === 'personality') {
      const { dna, mode } = await deps.personality.load();
      const versions = await deps.personality.listVersions(20);
      return json({ dna, mode, versions });
    }

    if (method === 'POST' && path === 'personality') {
      const body = (await request.json()) as { trait?: string; value?: number; mode?: string };
      if (body.mode) {
        if (!(COMMUNICATION_MODES as readonly string[]).includes(body.mode)) {
          return json({ error: 'invalid_mode' }, 400);
        }
        await deps.personality.setMode(body.mode as CommunicationMode);
        return json({ ok: true });
      }
      if (!body.trait || typeof body.value !== 'number') {
        return json({ error: 'invalid_body' }, 400);
      }
      if (!TRAIT_KEYS.includes(body.trait as (typeof TRAIT_KEYS)[number])) {
        return json({ error: 'invalid_trait' }, 400);
      }
      const dna = await deps.personality.setTraitValue(
        body.trait as (typeof TRAIT_KEYS)[number],
        body.value,
        'dashboard',
      );
      return json({ ok: true, traits: dna.traits, version: dna.version });
    }

    if (method === 'GET' && path === 'emotions') {
      const state = await deps.emotions.load();
      return json(state);
    }

    if (method === 'GET' && path === 'budget') {
      return json(await deps.budget.dashboardView());
    }

    if (method === 'GET' && path === 'providers') {
      const settings = await deps.db.listProviders();
      const health = await Promise.all(settings.map((s) => deps.db.getProviderHealth(s.id)));
      const usage = await deps.db.listProviderUsage(dateKey(now(), deps.config.timezone));
      return json({
        providers: settings.map((s, i) => ({
          id: s.id,
          enabled: s.enabled === 1,
          priority: s.priority,
          model: s.model,
          freeEligible: s.free_eligible === 1,
          // NEVER expose API keys here.
          health: health[i]
            ? {
                consecutiveFailures: health[i]!.consecutive_failures,
                circuitOpenUntil: health[i]!.circuit_open_until,
                avgLatencyMs: health[i]!.avg_latency_ms,
              }
            : null,
          usage: usage.find((u) => u.provider_id === s.id) ?? null,
        })),
      });
    }

    if (method === 'POST' && path === 'providers') {
      const body = (await request.json()) as { id?: string; enabled?: boolean; freeEligible?: boolean; priority?: number };
      if (!body.id) return json({ error: 'missing_id' }, 400);
      await deps.db.upsertProvider({
        id: body.id,
        ...(body.enabled !== undefined ? { enabled: body.enabled ? 1 : 0 } : {}),
        ...(body.freeEligible !== undefined ? { free_eligible: body.freeEligible ? 1 : 0 } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
      });
      await deps.db.addAudit({ actorKind: 'dashboard', action: 'provider_update', target: body.id });
      return json({ ok: true });
    }

    if (method === 'GET' && path === 'memories') {
      const scope = url.searchParams.get('scope') ?? undefined;
      const groupId = url.searchParams.get('groupId') ?? undefined;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      let rows = await deps.db.listMemories({
        ...(scope ? { scope: scope as never } : {}),
        ...(groupId ? { groupId } : {}),
        limit: 100,
      });
      if (q) rows = rows.filter((r) => r.normalized.includes(q));
      return json({
        memories: rows.map((r) => ({
          id: r.id,
          scope: r.scope,
          groupId: r.group_id,
          userId: r.user_id,
          type: r.type,
          content: r.content,
          importance: r.importance,
          confidence: r.confidence,
          verified: r.verified === 1,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
        })),
        total: await deps.db.countMemories(),
      });
    }

    if (method === 'DELETE' && path.startsWith('memories/')) {
      const id = path.slice('memories/'.length);
      await deps.db.deleteMemory(id);
      await deps.db.addAudit({ actorKind: 'dashboard', action: 'memory_delete', target: id });
      return json({ ok: true });
    }

    if (method === 'GET' && path === 'groups') {
      const groups = await deps.db.listGroups();
      return json({
        groups: groups.map((g) => ({
          id: g.id,
          title: g.title,
          enabled: g.enabled === 1,
          consent: g.consent === 1,
          autonomous: g.autonomous_enabled === 1,
          lastActivityAt: g.last_activity_at,
        })),
      });
    }

    if (method === 'GET' && path === 'flags') {
      return json({ flags: await deps.db.getAllFlags(), features: deps.config.features });
    }

    if (method === 'POST' && path === 'flags') {
      const body = (await request.json()) as { name?: string; enabled?: boolean };
      if (!body.name || typeof body.enabled !== 'boolean') return json({ error: 'invalid_body' }, 400);
      await deps.db.setFlag(body.name, body.enabled);
      await deps.db.addAudit({ actorKind: 'dashboard', action: 'feature_flag', target: body.name });
      return json({ ok: true });
    }

    if (method === 'GET' && path === 'audit') {
      return json({ entries: await deps.db.listAudit(100) });
    }

    if (method === 'GET' && path === 'emotion_dimensions') {
      return json({ dimensions: EMOTION_DIMENSIONS });
    }

    return json({ error: 'not_found' }, 404);
  } catch (err) {
    return json({ error: 'internal', detail: String(err) }, 500);
  }
}

/** Re-export for tests. */
export { setTrait };
