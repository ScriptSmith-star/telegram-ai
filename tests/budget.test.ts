import { describe, it, expect } from 'vitest';
import { deriveState, BudgetManager } from '../src/ai/budget';
import { createTestDb, testConfig } from './helpers/testDb';
import { dateKey, now } from '../src/utils/time';

describe('budget state derivation', () => {
  const limits = { aiRequests: 50, inputTokens: 50000, outputTokens: 10000 };

  it('NORMAL below 60%', () => {
    expect(deriveState({ aiRequests: 10, inputTokens: 1000, outputTokens: 500 }, limits)).toBe('NORMAL');
  });

  it('ECONOMY at 60%', () => {
    expect(deriveState({ aiRequests: 30, inputTokens: 1000, outputTokens: 500 }, limits)).toBe('ECONOMY');
  });

  it('CRITICAL at 85%', () => {
    expect(deriveState({ aiRequests: 43, inputTokens: 1000, outputTokens: 500 }, limits)).toBe('CRITICAL');
  });

  it('SURVIVAL at/over 100%', () => {
    expect(deriveState({ aiRequests: 50, inputTokens: 1000, outputTokens: 500 }, limits)).toBe('SURVIVAL');
    expect(deriveState({ aiRequests: 60, inputTokens: 1000, outputTokens: 500 }, limits)).toBe('SURVIVAL');
  });

  it('OFFLINE flag wins over everything', () => {
    expect(deriveState({ aiRequests: 0, inputTokens: 0, outputTokens: 0 }, limits, true)).toBe('OFFLINE');
  });

  it('fails closed when the request limit is zero', () => {
    expect(deriveState({ aiRequests: 0, inputTokens: 0, outputTokens: 0 }, { ...limits, aiRequests: 0 })).toBe(
      'SURVIVAL',
    );
  });
});

describe('BudgetManager', () => {
  it('records usage and transitions', async () => {
    const db = createTestDb();
    const config = testConfig({ DAILY_AI_REQUEST_LIMIT: '4' });
    const budget = new BudgetManager(db, config);

    expect((await budget.snapshot()).state).toBe('NORMAL');
    expect((await budget.canSpend()).allowed).toBe(true);

    await budget.recordGeneration({
      text: 'x',
      providerId: 'groq',
      model: 'm',
      inputTokens: 10,
      outputTokens: 5,
      latencyMs: 100,
    });

    const snap = await budget.snapshot();
    expect(snap.aiRequests).toBe(1);
    expect(snap.state).toBe('NORMAL');

    // Push to ECONOMY (>=60% of 4 → 3)
    for (let i = 0; i < 2; i++) {
      await budget.recordGeneration({ text: 'x', providerId: 'groq', model: 'm', inputTokens: 1, outputTokens: 1, latencyMs: 5 });
    }
    expect((await budget.snapshot()).state).toBe('ECONOMY');
    const events = await db.listBudgetEvents(10);
    expect(events.some((e) => e.to_state === 'ECONOMY')).toBe(true);
  });

  it('blocks spending at SURVIVAL', async () => {
    const db = createTestDb();
    const config = testConfig({ DAILY_AI_REQUEST_LIMIT: '1' });
    const budget = new BudgetManager(db, config);
    await budget.recordGeneration({ text: 'x', providerId: 'p', model: 'm', inputTokens: 1, outputTokens: 1, latencyMs: 1 });
    const decision = await budget.canSpend();
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('budget_exhausted');
    expect(decision.state).toBe('SURVIVAL');
  });

  it('CRITICAL allows only priority-high spends', async () => {
    const db = createTestDb();
    const config = testConfig({ DAILY_AI_REQUEST_LIMIT: '10' });
    const budget = new BudgetManager(db, config);
    // 9/10 = 90% → CRITICAL
    await db.bumpBudget(dateKey(now(), config.timezone), { aiRequests: 9 });
    expect((await budget.canSpend()).allowed).toBe(false);
    expect((await budget.canSpend({ priorityHigh: true })).allowed).toBe(true);
  });

  it('honors the offline maintenance flag', async () => {
    const db = createTestDb();
    const config = testConfig();
    const budget = new BudgetManager(db, config);
    await db.setSetting('system:offline', '1');
    const decision = await budget.canSpend();
    expect(decision.allowed).toBe(false);
    expect(decision.state).toBe('OFFLINE');
  });

  it('per-provider usage accumulates', async () => {
    const db = createTestDb();
    const config = testConfig();
    const budget = new BudgetManager(db, config);
    await budget.recordGeneration({ text: 'x', providerId: 'groq', model: 'm', inputTokens: 100, outputTokens: 50, latencyMs: 200 });
    await budget.recordGeneration({ text: 'x', providerId: 'groq', model: 'm', inputTokens: 100, outputTokens: 50, latencyMs: 200 });
    const usage = await db.listProviderUsage(dateKey(now(), config.timezone));
    const groq = usage.find((u) => u.provider_id === 'groq');
    expect(groq?.requests).toBe(2);
    expect(groq?.input_tokens).toBe(200);
  });
});
