import { describe, it, expect } from 'vitest';
import {
  buildTestApp,
  testConfig,
  seedProvider,
  scriptedFetch,
  deadFetch,
  chatCompletion,
} from './helpers/testDb';
import { ProviderError } from '../src/ai/types';
import { createOpenAICompatibleProvider } from '../src/ai/providers/openaiCompatible';
import { createGeminiProvider } from '../src/ai/providers/gemini';
import { extractWorkersAiText } from '../src/ai/providers/workersAi';
import { buildProviders } from '../src/ai/providers';

const GEN = {
  task: 'FAST_CHAT' as const,
  messages: [{ role: 'user' as const, content: 'سلام' }],
  maxTokens: 100,
};

describe('OpenAI-compatible provider', () => {
  it('generates and reports usage', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createOpenAICompatibleProvider({
      id: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'k',
      model: 'm',
      priority: 10,
      freeEligible: true,
      db,
      fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('پاسخ', { prompt: 10, completion: 5 }) }]),
    });
    const res = await p.generate(GEN);
    expect(res.text).toBe('پاسخ');
    expect(res.inputTokens).toBe(10);
    expect(res.outputTokens).toBe(5);
    expect(res.providerId).toBe('groq');
  });

  it('maps 429 to rate_limit with retry-after', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createOpenAICompatibleProvider({
      id: 'groq',
      baseUrl: 'https://x',
      apiKey: 'k',
      model: 'm',
      priority: 10,
      freeEligible: true,
      db,
      fetchFn: scriptedFetch([
        { kind: 'json', status: 429, body: { error: 'rate' }, headers: { 'retry-after': '3' } },
      ]),
    });
    await expect(p.generate(GEN)).rejects.toThrow(ProviderError);
    try {
      await p.generate(GEN);
    } catch (e) {
      expect((e as ProviderError).kind).toBe('rate_limit');
      expect((e as ProviderError).retryAfterMs).toBe(3000);
    }
  });

  it('maps invalid payload to invalid_response', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createOpenAICompatibleProvider({
      id: 'groq',
      baseUrl: 'https://x',
      apiKey: 'k',
      model: 'm',
      priority: 10,
      freeEligible: true,
      db,
      fetchFn: scriptedFetch([{ kind: 'json', body: { choices: [] } }]),
    });
    await expect(p.generate(GEN)).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('maps network errors to ProviderError(network)', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createOpenAICompatibleProvider({
      id: 'groq',
      baseUrl: 'https://x',
      apiKey: 'k',
      model: 'm',
      priority: 10,
      freeEligible: true,
      db,
      fetchFn: deadFetch(),
    });
    await expect(p.generate(GEN)).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('Gemini adapter', () => {
  it('extracts text from candidates and usage metadata', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createGeminiProvider({
      apiKey: 'k',
      model: 'gemini-test',
      priority: 30,
      freeEligible: true,
      db,
      fetchFn: scriptedFetch([
        {
          kind: 'json',
          body: {
            candidates: [{ content: { parts: [{ text: 'سلام دنیا' }] } }],
            usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
          },
        },
      ]),
    });
    const res = await p.generate(GEN);
    expect(res.text).toBe('سلام دنیا');
    expect(res.inputTokens).toBe(7);
    expect(res.outputTokens).toBe(3);
  });

  it('throws on empty candidates', async () => {
    const db = (await import('./helpers/testDb')).createTestDb();
    const p = createGeminiProvider({
      apiKey: 'k',
      model: 'm',
      priority: 30,
      freeEligible: true,
      db,
      fetchFn: scriptedFetch([{ kind: 'json', body: { candidates: [] } }]),
    });
    await expect(p.generate(GEN)).rejects.toMatchObject({ kind: 'invalid_response' });
  });
});

describe('Workers AI extraction (contract requires verification)', () => {
  it('handles result.messages variant', () => {
    expect(extractWorkersAiText({ result: { messages: [{ role: 'assistant', content: 'آفرین' }] } })).toBe('آفرین');
  });
  it('handles result.response variant', () => {
    expect(extractWorkersAiText({ result: { response: 'خوب' } })).toBe('خوب');
  });
  it('handles OpenAI-style choices variant', () => {
    expect(extractWorkersAiText({ result: { choices: [{ message: { content: 'بله' } }] } })).toBe('بله');
  });
  it('returns empty string for unknown shapes', () => {
    expect(extractWorkersAiText({ foo: 1 })).toBe('');
  });
});

describe('AIRouter', () => {
  it('falls back to the next provider after a failure', async () => {
    const app = buildTestApp({
      fetchFn: scriptedFetch([
        { kind: 'error', message: 'boom' }, // groq (priority 10) fails
        { kind: 'json', body: chatCompletion('از openrouter') }, // openrouter succeeds
      ]),
    });
    await seedProvider(app.db, 'groq', { priority: 10, freeEligible: true });
    await seedProvider(app.db, 'openrouter', { priority: 20, freeEligible: true });

    const out = await app.router.generate(GEN);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result.providerId).toBe('openrouter');

    const health = await app.db.getProviderHealth('groq');
    expect(health?.consecutive_failures).toBe(1);
  });

  it('opens a circuit after repeated failures and skips the provider', async () => {
    const app = buildTestApp({ fetchFn: deadFetch() });
    await seedProvider(app.db, 'groq', { priority: 10, freeEligible: true });
    await seedProvider(app.db, 'openrouter', { priority: 20, freeEligible: true });

    // 3 rounds of failures open groq's circuit
    for (let i = 0; i < 3; i++) {
      await app.router.generate(GEN);
    }
    const health = await app.db.getProviderHealth('groq');
    expect(health?.consecutive_failures).toBeGreaterThanOrEqual(3);
    expect(health?.circuit_open_until ?? 0).toBeGreaterThan(Date.now());

    const selected = await app.router.select('FAST_CHAT');
    expect(selected.map((p) => p.id)).not.toContain('groq');
  });

  it('reports all_providers_failed when every provider is down', async () => {
    const app = buildTestApp({ fetchFn: deadFetch() });
    await seedProvider(app.db, 'groq', { freeEligible: true });
    const out = await app.router.generate(GEN);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe('all_providers_failed');
  });

  it('fails closed for non-approved providers in Zero Cost mode', async () => {
    const app = buildTestApp({ fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('x') }]) });
    await seedProvider(app.db, 'groq', { freeEligible: false }); // NOT approved
    const selected = await app.router.select('FAST_CHAT');
    expect(selected.map((p) => p.id)).not.toContain('groq');
    const out = await app.router.generate(GEN);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe('no_providers');
  });

  it('skips disabled providers', async () => {
    const app = buildTestApp({ fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('x') }]) });
    await seedProvider(app.db, 'groq', { freeEligible: true, enabled: false });
    const selected = await app.router.select('FAST_CHAT');
    expect(selected).toHaveLength(0);
  });

  it('blocks generation when the budget is exhausted', async () => {
    const app = buildTestApp({
      fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('x') }]),
      configOverrides: { DAILY_AI_REQUEST_LIMIT: '1' },
    });
    await seedProvider(app.db, 'groq', { freeEligible: true });
    await app.budget.recordGeneration({ text: 'x', providerId: 'groq', model: 'm', inputTokens: 1, outputTokens: 1, latencyMs: 1 });
    const out = await app.router.generate(GEN);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe('budget');
  });

  it('only constructs providers whose keys are configured', () => {
    const app = buildTestApp();
    const bareConfig = testConfig({ GROQ_API_KEY: '', OPENROUTER_API_KEY: '', GEMINI_API_KEY: '' });
    // without any API keys → no providers are constructed at all
    const bare = buildProviders({
      env: { ANIMA_DB: undefined as unknown as D1Database } as never,
      config: bareConfig,
      db: app.db,
    });
    expect(bare).toHaveLength(0);
    // with keys → groq + openrouter + gemini adapters exist
    const withKeys = buildProviders({ env: app.env, config: app.config, db: app.db });
    expect(withKeys.map((p) => p.id).sort()).toEqual(['gemini', 'groq', 'openrouter']);
  });

  it('orders eligible providers by priority', async () => {
    const app = buildTestApp({ fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('x') }]) });
    await seedProvider(app.db, 'gemini', { priority: 5, freeEligible: true });
    await seedProvider(app.db, 'groq', { priority: 10, freeEligible: true });
    // only providers that actually exist in the factory list can be selected;
    // add them by config keys
    const app2 = buildTestApp({
      fetchFn: scriptedFetch([{ kind: 'json', body: chatCompletion('x') }]),
      configOverrides: { GROQ_API_KEY: 'k', GEMINI_API_KEY: 'k' },
    });
    await seedProvider(app2.db, 'groq', { priority: 10, freeEligible: true });
    await seedProvider(app2.db, 'gemini', { priority: 5, freeEligible: true });
    const order = (await app2.router.select('FAST_CHAT')).map((p) => p.id);
    expect(order).toEqual(['gemini', 'groq']);
    void app;
  });
});
