// ============================================================================
// Test helpers: real SQLite (node:sqlite) running the actual D1 migrations,
// plus config/provider/executor fakes. No network, no real AI spending.
// ============================================================================

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppDb } from '../../src/database/repo';
import type { SqlExecutor } from '../../src/database/sql';
import { loadConfig, type Env, type AppConfig } from '../../src/config/env';
import { BudgetManager } from '../../src/ai/budget';
import { PersonalityStore } from '../../src/personality/dna';
import { EmotionStore } from '../../src/personality/emotions';
import { AIRouter } from '../../src/ai/router';
import { buildProviders } from '../../src/ai/providers';
import { RecordingExecutor } from '../../src/telegram/sender';

export class NodeSqliteExecutor implements SqlExecutor {
  constructor(private readonly db: DatabaseSync) {}

  async all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as never[])) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return this.db.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = this.db.prepare(sql).run(...(params as never[]));
    return { changes: Number(res.changes) };
  }
}

/** Create an in-memory AppDb with the production migrations applied. */
export function createTestDb(): AppDb {
  const raw = new DatabaseSync(':memory:');
  const migrationPath = join(process.cwd(), 'migrations', '0001_init.sql');
  const sql = readFileSync(migrationPath, 'utf8');
  raw.exec(sql);
  return new AppDb(new NodeSqliteExecutor(raw));
}

export interface TestEnvOverrides {
  [key: string]: string | undefined;
}

/** Config with sane test defaults (Zero Cost ON, personal memory OFF). */
export function testConfig(overrides: TestEnvOverrides = {}): AppConfig {
  const env: Env = {
    ANIMA_DB: undefined as unknown as D1Database,
    TELEGRAM_BOT_TOKEN: '123456:TEST-TOKEN',
    TELEGRAM_WEBHOOK_SECRET: 'test-secret',
    TELEGRAM_OWNER_ID: '9999',
    ZERO_COST_MODE: 'true',
    ALLOW_PAID_MODELS: 'false',
    DAILY_AI_REQUEST_LIMIT: '50',
    DAILY_INPUT_TOKEN_LIMIT: '50000',
    DAILY_OUTPUT_TOKEN_LIMIT: '10000',
    ENABLE_MEMORY: 'true',
    ENABLE_PERSONAL_MEMORY: 'false',
    ENABLE_STICKERS: 'true',
    ENABLE_REACTIONS: 'true',
    ENABLE_AUTONOMOUS_MODE: 'false',
    DEFAULT_ACTIVITY_LEVEL: '15',
    LOG_LEVEL: 'error',
    ...overrides,
  };
  return loadConfig(env);
}

/** A fetch fake that replays queued responses (or errors). */
export type FetchScript = Array<
  | { kind: 'json'; status?: number; body: unknown; headers?: Record<string, string> }
  | { kind: 'text'; status?: number; body: string }
  | { kind: 'error'; message: string }
>;

export function scriptedFetch(script: FetchScript): typeof fetch {
  let i = 0;
  const fn = (async () => {
    const step = script[Math.min(i, script.length - 1)];
    i++;
    if (!step) throw new Error('fetch script exhausted');
    if (step.kind === 'error') throw new Error(step.message);
    const status = step.status ?? 200;
    if (step.kind === 'text') {
      return new Response(step.body, { status });
    }
    return new Response(JSON.stringify(step.body), {
      status,
      headers: { 'content-type': 'application/json', ...(step.headers ?? {}) },
    });
  }) as typeof fetch;
  return fn;
}

/** fetch that always fails (all providers down). */
export function deadFetch(): typeof fetch {
  return (async () => {
    throw new Error('network down');
  }) as typeof fetch;
}

/** A valid OpenAI-style success body. */
export function chatCompletion(text: string, usage?: { prompt: number; completion: number }): unknown {
  return {
    choices: [{ message: { content: text } }],
    ...(usage ? { usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion } } : {}),
  };
}

export interface TestApp {
  db: AppDb;
  config: AppConfig;
  budget: BudgetManager;
  personality: PersonalityStore;
  emotions: EmotionStore;
  router: AIRouter;
  executor: RecordingExecutor;
  env: Env;
}

export interface BuildAppOptions {
  configOverrides?: TestEnvOverrides;
  fetchFn?: typeof fetch;
  rng?: () => number;
  nowFn?: () => number;
}

/** Wire the full application graph against the in-memory database. */
export function buildTestApp(opts: BuildAppOptions = {}): TestApp {
  const db = createTestDb();
  // Provider keys exist by default in tests; eligibility is still gated by
  // provider_settings rows (free_eligible) and Zero Cost mode.
  const keyDefaults: TestEnvOverrides = {
    GROQ_API_KEY: 'test-key',
    OPENROUTER_API_KEY: 'test-key',
    GEMINI_API_KEY: 'test-key',
  };
  const config = testConfig({ ...keyDefaults, ...(opts.configOverrides ?? {}) });
  const env: Env = {
    ANIMA_DB: undefined as unknown as D1Database,
    TELEGRAM_BOT_TOKEN: '123456:TEST-TOKEN',
    ...keyDefaults,
    ...opts.configOverrides,
  };
  const budget = new BudgetManager(db, config);
  const providers = buildProviders({
    env,
    config,
    db,
    ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
  });
  const router = new AIRouter({
    db,
    config,
    budget,
    providers,
    ...(opts.nowFn ? { nowFn: opts.nowFn } : {}),
  });
  const personality = new PersonalityStore(db, config.botName, 'آنیما');
  const emotions = new EmotionStore(db);
  const executor = new RecordingExecutor();
  return { db, config, budget, personality, emotions, router, executor, env };
}

/** Convenience: seed a provider_settings row so selection knows about it. */
export async function seedProvider(
  db: AppDb,
  id: string,
  opts: { enabled?: boolean; freeEligible?: boolean; priority?: number } = {},
): Promise<void> {
  await db.upsertProvider({
    id,
    enabled: opts.enabled === false ? 0 : 1,
    free_eligible: opts.freeEligible ? 1 : 0,
    priority: opts.priority ?? 10,
    model: 'test-model',
  });
}
