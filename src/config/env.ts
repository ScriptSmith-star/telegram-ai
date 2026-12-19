// ============================================================================
// ANIMA — Configuration loading & validation.
// Public (non-secret) configuration lives in wrangler.jsonc "vars".
// Secrets (tokens, API keys) are bound via `wrangler secret put`.
// Everything is validated eagerly; invalid values fail fast with a clear error.
// ============================================================================

export class ConfigError extends Error {
  constructor(key: string, detail: string) {
    super(`Invalid configuration for "${key}": ${detail}`);
    this.name = 'ConfigError';
  }
}

export interface Env {
  // Bindings
  ANIMA_DB: D1Database;
  AI?: Ai;
  ANIMA_VECTOR?: Vectorize;

  // Telegram (secrets)
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_OWNER_ID?: string;

  // AI provider secrets
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;

  // Dashboard auth
  DASHBOARD_TOKEN?: string;

  // Public vars (strings in Workers)
  BOT_NAME?: string;
  BOT_LANGUAGE?: string;
  DEFAULT_TIMEZONE?: string;
  ZERO_COST_MODE?: string;
  ALLOW_PAID_MODELS?: string;
  ENABLE_MEMORY?: string;
  ENABLE_PERSONAL_MEMORY?: string;
  ENABLE_SEMANTIC_MEMORY?: string;
  ENABLE_STICKERS?: string;
  ENABLE_REACTIONS?: string;
  ENABLE_AUTONOMOUS_MODE?: string;
  ENABLE_MEDIA_AI?: string;
  ENABLE_GAMES?: string;
  ENABLE_WEB_SEARCH?: string;
  DAILY_AI_REQUEST_LIMIT?: string;
  DAILY_INPUT_TOKEN_LIMIT?: string;
  DAILY_OUTPUT_TOKEN_LIMIT?: string;
  MAX_CONTEXT_MESSAGES?: string;
  MAX_RETRIEVED_MEMORIES?: string;
  MAX_RESPONSE_TOKENS?: string;
  RAW_MESSAGE_RETENTION_HOURS?: string;
  DEFAULT_MEMORY_RETENTION_DAYS?: string;
  DEFAULT_ACTIVITY_LEVEL?: string;
  DEFAULT_HUMOR_LEVEL?: string;
  DEFAULT_SARCASM_LEVEL?: string;
  DEFAULT_DIRECTNESS_LEVEL?: string;
  GROQ_CHAT_MODEL?: string;
  OPENROUTER_CHAT_MODEL?: string;
  GEMINI_CHAT_MODEL?: string;
  WORKERS_AI_CHAT_MODEL?: string;
  EMBEDDING_MODEL?: string;
  LOG_LEVEL?: string;
  ENVIRONMENT?: string;

  [key: string]: unknown;
}

export interface AppConfig {
  botName: string;
  botLanguage: string;
  timezone: string;

  // Secrets (empty string when unset)
  telegramBotToken: string;
  webhookSecret: string;
  ownerId: number | null;
  dashboardToken: string;

  // Provider keys & models (model IDs require verification against provider docs)
  groqApiKey: string;
  openrouterApiKey: string;
  geminiApiKey: string;
  workersAiAccountId: string;
  models: {
    groq: string;
    openrouter: string;
    gemini: string;
    workersAi: string;
    embedding: string;
  };

  // Zero-cost economy
  zeroCostMode: boolean;
  allowPaidModels: boolean;
  limits: {
    dailyAiRequests: number;
    dailyInputTokens: number;
    dailyOutputTokens: number;
    maxContextMessages: number;
    maxRetrievedMemories: number;
    maxResponseTokens: number;
    rawMessageRetentionHours: number;
    defaultMemoryRetentionDays: number;
  };

  // Feature flags (defaults; runtime flags in feature_flags table override)
  features: {
    memory: boolean;
    personalMemory: boolean;
    semanticMemory: boolean;
    stickers: boolean;
    reactions: boolean;
    autonomous: boolean;
    mediaAi: boolean;
    games: boolean;
    webSearch: boolean;
  };

  // Personality / behavior defaults
  defaults: {
    activityLevel: number;
    humorLevel: number;
    sarcasmLevel: number;
    directnessLevel: number;
  };

  logLevel: 'debug' | 'info' | 'warn' | 'error';
  environment: string;
}

function readStr(env: Env, key: string, def: string): string {
  const raw = env[key];
  if (raw === undefined || raw === null || raw === '') return def;
  if (typeof raw !== 'string') throw new ConfigError(key, 'expected a string');
  return raw;
}

function readBool(env: Env, key: string, def: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === null || raw === '') return def;
  const v = String(raw).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new ConfigError(key, `cannot interpret "${raw}" as a boolean`);
}

function readNum(env: Env, key: string, def: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new ConfigError(key, `"${raw}" is not a number`);
  if (n < min || n > max) throw new ConfigError(key, `must be within [${min}, ${max}], got ${n}`);
  return Math.floor(n);
}

function readOwnerId(env: Env): number | null {
  const raw = env.TELEGRAM_OWNER_ID;
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new ConfigError('TELEGRAM_OWNER_ID', 'must be a numeric Telegram user id');
  return n;
}

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);

export function loadConfig(env: Env): AppConfig {
  const logLevel = readStr(env, 'LOG_LEVEL', 'info').toLowerCase();
  if (!LOG_LEVELS.has(logLevel)) throw new ConfigError('LOG_LEVEL', `must be one of ${[...LOG_LEVELS].join(', ')}`);

  return {
    botName: readStr(env, 'BOT_NAME', 'ANIMA'),
    botLanguage: readStr(env, 'BOT_LANGUAGE', 'fa'),
    timezone: readStr(env, 'DEFAULT_TIMEZONE', 'Asia/Tehran'),

    telegramBotToken: readStr(env, 'TELEGRAM_BOT_TOKEN', ''),
    webhookSecret: readStr(env, 'TELEGRAM_WEBHOOK_SECRET', ''),
    ownerId: readOwnerId(env),
    dashboardToken: readStr(env, 'DASHBOARD_TOKEN', ''),

    groqApiKey: readStr(env, 'GROQ_API_KEY', ''),
    openrouterApiKey: readStr(env, 'OPENROUTER_API_KEY', ''),
    geminiApiKey: readStr(env, 'GEMINI_API_KEY', ''),
    workersAiAccountId: readStr(env, 'CLOUDFLARE_ACCOUNT_ID', ''),
    models: {
      // NOTE: verify model identifiers against official provider documentation
      // before production use. See docs/API_PROVIDERS.md.
      groq: readStr(env, 'GROQ_CHAT_MODEL', 'llama-3.3-70b-versatile'),
      openrouter: readStr(env, 'OPENROUTER_CHAT_MODEL', 'deepseek/deepseek-chat-v3-0324:free'),
      gemini: readStr(env, 'GEMINI_CHAT_MODEL', 'gemini-2.5-flash'),
      workersAi: readStr(env, 'WORKERS_AI_CHAT_MODEL', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
      embedding: readStr(env, 'EMBEDDING_MODEL', 'bge-small-en-v1.5'),
    },

    zeroCostMode: readBool(env, 'ZERO_COST_MODE', true),
    allowPaidModels: readBool(env, 'ALLOW_PAID_MODELS', false),
    limits: {
      dailyAiRequests: readNum(env, 'DAILY_AI_REQUEST_LIMIT', 50, 0, 1_000_000),
      dailyInputTokens: readNum(env, 'DAILY_INPUT_TOKEN_LIMIT', 50_000, 0, 100_000_000),
      dailyOutputTokens: readNum(env, 'DAILY_OUTPUT_TOKEN_LIMIT', 10_000, 0, 100_000_000),
      maxContextMessages: readNum(env, 'MAX_CONTEXT_MESSAGES', 15, 1, 100),
      maxRetrievedMemories: readNum(env, 'MAX_RETRIEVED_MEMORIES', 5, 0, 50),
      maxResponseTokens: readNum(env, 'MAX_RESPONSE_TOKENS', 180, 16, 4000),
      rawMessageRetentionHours: readNum(env, 'RAW_MESSAGE_RETENTION_HOURS', 24, 1, 24 * 365),
      defaultMemoryRetentionDays: readNum(env, 'DEFAULT_MEMORY_RETENTION_DAYS', 30, 1, 3650),
    },

    features: {
      memory: readBool(env, 'ENABLE_MEMORY', true),
      personalMemory: readBool(env, 'ENABLE_PERSONAL_MEMORY', false),
      semanticMemory: readBool(env, 'ENABLE_SEMANTIC_MEMORY', false),
      stickers: readBool(env, 'ENABLE_STICKERS', true),
      reactions: readBool(env, 'ENABLE_REACTIONS', true),
      autonomous: readBool(env, 'ENABLE_AUTONOMOUS_MODE', false),
      mediaAi: readBool(env, 'ENABLE_MEDIA_AI', false),
      games: readBool(env, 'ENABLE_GAMES', true),
      webSearch: readBool(env, 'ENABLE_WEB_SEARCH', false),
    },

    defaults: {
      activityLevel: readNum(env, 'DEFAULT_ACTIVITY_LEVEL', 15, 0, 100),
      humorLevel: readNum(env, 'DEFAULT_HUMOR_LEVEL', 75, 0, 100),
      sarcasmLevel: readNum(env, 'DEFAULT_SARCASM_LEVEL', 60, 0, 100),
      directnessLevel: readNum(env, 'DEFAULT_DIRECTNESS_LEVEL', 75, 0, 100),
    },

    logLevel: logLevel as 'debug' | 'info' | 'warn' | 'error',
    environment: readStr(env, 'ENVIRONMENT', 'production'),
  };
}
