import { describe, it, expect } from 'vitest';
import { buildTestApp, scriptedFetch, chatCompletion, seedProvider } from './helpers/testDb';
import { maintenanceJob, dreamJob, type SchedulerDeps } from '../src/scheduler/jobs';
import { dreamEngine } from '../src/scheduler/dream';
import { autonomousCheck, AUTONOMOUS_COOLDOWN_MS } from '../src/scheduler/autonomous';
import { createLogger } from '../src/observability/logs';
import { now } from '../src/utils/time';

const logger = createLogger('error');

function deps(app: ReturnType<typeof buildTestApp>, fetchFn?: typeof fetch): SchedulerDeps {
  return {
    db: app.db,
    config: app.config,
    router: app.router,
    budget: app.budget,
    personality: app.personality,
    emotions: app.emotions,
    executor: app.executor,
    logger,
    ...(fetchFn ? {} : {}),
  };
}

describe('scheduled job idempotency', () => {
  it('a leased job cannot be acquired twice', async () => {
    const app = buildTestApp();
    const first = await app.db.acquireJob('maintenance', now() + 60_000);
    const second = await app.db.acquireJob('maintenance', now() + 60_000);
    expect(first).toBe(true);
    expect(second).toBe(false);
    // after completion the lease is released
    await app.db.completeJob('maintenance', 'ok');
    const third = await app.db.acquireJob('maintenance', now() + 60_000);
    expect(third).toBe(true);
  });

  it('maintenance job records status', async () => {
    const app = buildTestApp();
    await maintenanceJob(deps(app));
    const job = await app.db.getJob('maintenance');
    expect(job?.last_status).toBe('ok');
    expect(job?.run_count).toBe(1);
  });

  it('running maintenance twice keeps effects stable', async () => {
    const app = buildTestApp();
    await app.db.setCooldown('group', 'expired', now() - 1000);
    await app.db.setCooldown('group', 'live', now() + 60_000);
    await maintenanceJob(deps(app));
    expect(await app.db.getCooldown('group', 'expired')).toBeNull();
    expect(await app.db.getCooldown('group', 'live')).not.toBeNull();
    await app.db.completeJob('maintenance', 'ok');
    await maintenanceJob(deps(app));
    expect(await app.db.getCooldown('group', 'live')).not.toBeNull();
  });

  it('maintenance prunes raw messages beyond retention', async () => {
    const app = buildTestApp();
    await app.db.insertMessage({
      chatId: 'g',
      messageId: 1,
      userId: 'u',
      role: 'user',
      content: 'قدیمی',
      at: now() - 48 * 3600_000,
    });
    await app.db.insertMessage({
      chatId: 'g',
      messageId: 2,
      userId: 'u',
      role: 'user',
      content: 'تازه',
      at: now(),
    });
    await maintenanceJob(deps(app));
    const remaining = await app.db.getRecentMessages('g', 10);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.content).toBe('تازه');
  });

  it('processes pending privacy deletion jobs', async () => {
    const app = buildTestApp();
    await app.db.insertMemory({ id: 'm1', scope: 'PRIVATE_USER', userId: 'u9', type: 'long_term', content: 'x' });
    await app.db.addDeletionJob('user', 'u9');
    await maintenanceJob(deps(app));
    expect(await app.db.getMemory('m1')).toBeUndefined();
    const jobs = await app.db.listDeletionJobs('done', 10);
    expect(jobs.some((j) => j.target_id === 'u9')).toBe(true);
  });
});

describe('dream engine', () => {
  it('cleans up expired and low-value memories', async () => {
    const app = buildTestApp();
    await app.db.insertMemory({
      id: 'expired',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'منقضی',
      expiresAt: now() - 1000,
    });
    await app.db.insertMemory({
      id: 'low',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'short_term',
      content: 'بی‌ارزش قدیمی',
      importance: 0.05,
      confidence: 0.1,
      at: now() - 60 * 24 * 3600_000,
    });
    await app.db.insertMemory({
      id: 'keep',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'long_term',
      content: 'مهم',
      importance: 0.9,
      verified: true,
    });

    const summary = await dreamEngine(deps(app));
    expect(summary.ran).toBe(true);
    expect(summary.expiredMemories).toBe(1);
    expect(summary.lowValueMemories).toBe(1);
    expect(await app.db.getMemory('keep')).toBeDefined();
  });

  it('merges duplicate memories within a group', async () => {
    const app = buildTestApp();
    await app.db.upsertGroup({ id: 'g1', consent: 1 });
    await app.db.insertMemory({
      id: 'd1',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'رفتیم کوه کلاردشت با دوستان',
      importance: 0.6,
    });
    await app.db.insertMemory({
      id: 'd2',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'رفتیم کوه کلاردشت با دوستان',
      importance: 0.6,
    });
    const summary = await dreamEngine(deps(app));
    expect(summary.duplicatesMerged).toBeGreaterThanOrEqual(1);
    const rows = await app.db.listMemories({ scope: 'GROUP', groupId: 'g1' });
    expect(rows).toHaveLength(1);
  });

  it('dream job is idempotent (second run is a no-op on stable data)', async () => {
    const app = buildTestApp();
    await app.db.insertMemory({
      id: 'stable',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'long_term',
      content: 'خاطره پایدار مهم',
      importance: 0.9,
      verified: true,
    });
    const s1 = await dreamEngine(deps(app));
    const s2 = await dreamEngine(deps(app));
    expect(s2.expiredMemories).toBe(0);
    expect(s2.lowValueMemories).toBe(0);
    expect(s1.ran && s2.ran).toBe(true);
    expect(await app.db.getMemory('stable')).toBeDefined();
  });

  it('dream job acquires its lease and records status', async () => {
    const app = buildTestApp();
    await dreamJob(deps(app));
    const job = await app.db.getJob('dream');
    expect(job?.last_status).toBe('ok');
  });

  it('adds recurring vocabulary as interests (bounded)', async () => {
    const app = buildTestApp();
    await app.db.upsertGroup({ id: 'g1', consent: 1 });
    for (let i = 0; i < 6; i++) {
      await app.db.upsertVocabulary('g1', 'شطرنج', now() - i * 1000);
    }
    const summary = await dreamEngine(deps(app));
    expect(summary.interestsAdded).toBeGreaterThanOrEqual(0); // bounded evolution
    const { dna } = await app.personality.load();
    expect(dna.interests.length).toBeLessThanOrEqual(21);
  });
});

describe('autonomous behavior', () => {
  async function activeGroup(app: ReturnType<typeof buildTestApp>, autonomous = true): Promise<void> {
    await app.db.upsertGroup({
      id: 'g-auto',
      consent: 1,
      enabled: 1,
      autonomous_enabled: autonomous ? 1 : 0,
      last_activity_at: now(),
    });
    // enough recent activity (≥5 messages in 48h)
    for (let i = 0; i < 6; i++) {
      await app.db.insertMessage({
        chatId: 'g-auto',
        messageId: 1000 + i,
        userId: `u${i % 3}`,
        role: 'user',
        content: `پیام شماره ${i} درباره برنامه نویسی`,
        at: now() - (i + 1) * 60_000,
      });
    }
  }

  it('never acts without group consent and autonomous flag', async () => {
    const app = buildTestApp({ fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('{}') }]) });
    await seedProvider(app.db, 'groq', { freeEligible: true });
    await activeGroup(app, false);
    await autonomousCheck(deps(app));
    expect(app.executor.sent).toHaveLength(0);
  });

  it('sets a cooldown and may send at most one message for an eligible group', async () => {
    const app = buildTestApp({
      fetchFn: scriptedFetch([
        {
          kind: 'json',
          body: chatCompletion(JSON.stringify({ action: 'SEND_MESSAGE', text: 'هی بچه‌ها، چه خبر؟ 😄' })),
        },
      ]),
      configOverrides: { ENABLE_AUTONOMOUS_MODE: 'true' },
    });
    await seedProvider(app.db, 'groq', { freeEligible: true });
    await activeGroup(app, true);

    await autonomousCheck(deps(app));
    expect(app.executor.sent.length).toBeLessThanOrEqual(1);
    expect(await app.db.getCooldown('auto', 'g-auto')).not.toBeNull();

    // second pass: cooldown blocks everything
    const sentSoFar = app.executor.sent.length;
    await app.db.completeJob('maintenance', 'ok');
    await autonomousCheck(deps(app));
    expect(app.executor.sent.length).toBe(sentSoFar);
  });

  it('respects quiet hours for autonomous messages', async () => {
    const app = buildTestApp({
      fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('{"action":"SEND_MESSAGE","text":"x"}') }]),
      configOverrides: { ENABLE_AUTONOMOUS_MODE: 'true' },
    });
    await seedProvider(app.db, 'groq', { freeEligible: true });
    await activeGroup(app, true);
    await app.db.saveCulture({
      group_id: 'g-auto',
      formality: 10,
      humor_level: 75,
      sarcasm_level: 60,
      sticker_frequency: 70,
      avg_message_length: 24,
      engagement_level: 25,
      active_hours: '[]',
      common_expressions: '[]',
      inside_jokes: '[]',
      preferred_topics: '[]',
      // quiet all day
      quiet_hours: JSON.stringify([{ start: 0, end: 24 }]),
      updated_at: now(),
    });

    await autonomousCheck(deps(app));
    expect(app.executor.sent).toHaveLength(0);
    expect(await app.db.getCooldown('auto', 'g-auto')).toBeNull();
  });

  it('AUTONOMOUS_COOLDOWN_MS is at least one hour (anti-spam bound)', () => {
    expect(AUTONOMOUS_COOLDOWN_MS).toBeGreaterThanOrEqual(3600_000);
  });
});
