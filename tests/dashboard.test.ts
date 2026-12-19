import { describe, it, expect } from 'vitest';
import { handleDashboardApi, authorize } from '../src/dashboard/api';
import { buildTestApp, testConfig } from './helpers/testDb';

function req(path: string, token: string | null, init: RequestInit = {}): Request {
  return new Request(`https://example.com/api/dashboard/${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
}

describe('dashboard authentication (fail closed)', () => {
  it('503 when DASHBOARD_TOKEN is not configured', async () => {
    const app = buildTestApp();
    const config = testConfig({ DASHBOARD_TOKEN: '' });
    const res = await handleDashboardApi(req('overview', 'anything'), {
      db: app.db,
      config,
      budget: app.budget,
      personality: app.personality,
      emotions: app.emotions,
    });
    expect(res!.status).toBe(503);
  });

  it('401 for a wrong or missing token', async () => {
    const app = buildTestApp();
    const config = testConfig({ DASHBOARD_TOKEN: 'right-token' });
    const deps = { db: app.db, config, budget: app.budget, personality: app.personality, emotions: app.emotions };
    expect((await handleDashboardApi(req('overview', 'wrong'), deps))!.status).toBe(401);
    expect((await handleDashboardApi(req('overview', null), deps))!.status).toBe(401);
    expect(authorize(req('x', 'right-token'), config)).toBeNull();
  });

  it('never exposes API secrets in responses', async () => {
    const app = buildTestApp();
    const config = testConfig({ DASHBOARD_TOKEN: 'tok' });
    const res = await handleDashboardApi(req('overview', 'tok'), {
      db: app.db,
      config,
      budget: app.budget,
      personality: app.personality,
      emotions: app.emotions,
    });
    const text = await res!.text();
    expect(text).not.toContain('TELEGRAM_BOT_TOKEN');
    expect(text).not.toContain('test-key');
    expect(res!.status).toBe(200);
  });
});

describe('dashboard API', () => {
  function deps() {
    const app = buildTestApp();
    const config = testConfig({ DASHBOARD_TOKEN: 'tok' });
    return {
      app,
      deps: {
        db: app.db,
        config,
        budget: app.budget,
        personality: app.personality,
        emotions: app.emotions,
      },
    };
  }

  it('GET overview returns stats, budget and personality', async () => {
    const { deps: d } = deps();
    const res = await handleDashboardApi(req('overview', 'tok'), d);
    expect(res!.status).toBe(200);
    const body = (await res!.json()) as Record<string, unknown>;
    expect(body).toHaveProperty('stats');
    expect(body).toHaveProperty('budget');
    expect(body).toHaveProperty('personality');
    expect((body.budget as { state: string }).state).toBe('NORMAL');
  });

  it('GET personality + POST trait with clamping', async () => {
    const { deps: d } = deps();
    const get1 = await handleDashboardApi(req('personality', 'tok'), d);
    const before = (await get1!.json()) as { dna: { traits: Record<string, number> } };
    const humorBefore = before.dna.traits.humor!;

    const post = await handleDashboardApi(
      req('personality', 'tok', { method: 'POST', body: JSON.stringify({ trait: 'humor', value: 999 }) }),
      d,
    );
    expect(post!.status).toBe(200);

    const get2 = await handleDashboardApi(req('personality', 'tok'), d);
    const after = (await get2!.json()) as { dna: { traits: Record<string, number>; coreTraits: Record<string, number> } };
    const maxAllowed = after.dna.coreTraits.humor! + 10;
    expect(after.dna.traits.humor).toBeLessThanOrEqual(maxAllowed);
    expect(after.dna.traits.humor).toBeGreaterThanOrEqual(humorBefore);
  });

  it('rejects unknown traits', async () => {
    const { deps: d } = deps();
    const res = await handleDashboardApi(
      req('personality', 'tok', { method: 'POST', body: JSON.stringify({ trait: 'evil', value: 50 }) }),
      d,
    );
    expect(res!.status).toBe(400);
  });

  it('memory search + delete', async () => {
    const { app, deps: d } = deps();
    await app.db.insertMemory({ id: 'dm1', scope: 'GROUP', groupId: 'g', type: 'episodic', content: 'خاطره تست' });
    const list = await handleDashboardApi(req('memories?q=' + encodeURIComponent('تست'), 'tok'), d);
    const body = (await list!.json()) as { memories: Array<{ id: string }> };
    expect(body.memories.some((m) => m.id === 'dm1')).toBe(true);

    const del = await handleDashboardApi(req('memories/dm1', 'tok', { method: 'DELETE' }), d);
    expect(del!.status).toBe(200);
    expect(await app.db.getMemory('dm1')).toBeUndefined();
  });

  it('flags can be read and toggled', async () => {
    const { app, deps: d } = deps();
    const post = await handleDashboardApi(
      req('flags', 'tok', { method: 'POST', body: JSON.stringify({ name: 'games', enabled: false }) }),
      d,
    );
    expect(post!.status).toBe(200);
    expect((await app.db.getAllFlags()).games).toBe(false);
  });

  it('providers list never contains keys', async () => {
    const { app, deps: d } = deps();
    await app.db.upsertProvider({ id: 'groq', model: 'm1', free_eligible: 1 });
    const res = await handleDashboardApi(req('providers', 'tok'), d);
    const text = await res!.text();
    expect(text).not.toContain('api_key');
    expect(text).not.toContain('apiKey');
    expect(text).toContain('groq');
  });

  it('404 for unknown endpoints', async () => {
    const { deps: d } = deps();
    const res = await handleDashboardApi(req('nope', 'tok'), d);
    expect(res!.status).toBe(404);
  });

  it('returns null for non-dashboard paths (routing)', async () => {
    const { deps: d } = deps();
    const res = await handleDashboardApi(new Request('https://example.com/other'), d);
    expect(res).toBeNull();
  });
});
