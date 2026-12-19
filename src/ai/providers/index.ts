// ============================================================================
// Provider factory — builds the provider list from configuration.
// Only configured & authorized providers exist; unknown providers are never
// constructed. DB provider_settings overlay (enabled/priority/model/free flag)
// is applied by the router at selection time.
// ============================================================================

import type { AIProvider } from '../types';
import type { AppConfig, Env } from '../../config/env';
import type { AppDb } from '../../database/repo';
import { createOpenAICompatibleProvider } from './openaiCompatible';
import { createGeminiProvider } from './gemini';
import { createWorkersAiProvider } from './workersAi';

export interface ProviderFactoryDeps {
  env: Env;
  config: AppConfig;
  db: AppDb;
  fetchFn?: typeof fetch;
}

export function buildProviders(deps: ProviderFactoryDeps): AIProvider[] {
  const { env, config, db, fetchFn } = deps;
  const providers: AIProvider[] = [];

  if (config.groqApiKey) {
    providers.push(
      createOpenAICompatibleProvider({
        id: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: config.groqApiKey,
        model: config.models.groq,
        priority: 10,
        freeEligible: false, // must be approved (verified free-tier) by the owner
        db,
        ...(fetchFn ? { fetchFn } : {}),
      }),
    );
  }

  if (config.openrouterApiKey) {
    providers.push(
      createOpenAICompatibleProvider({
        id: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: config.openrouterApiKey,
        model: config.models.openrouter,
        priority: 20,
        freeEligible: false,
        db,
        ...(fetchFn ? { fetchFn } : {}),
      }),
    );
  }

  if (config.geminiApiKey) {
    providers.push(
      createGeminiProvider({
        apiKey: config.geminiApiKey,
        model: config.models.gemini,
        priority: 30,
        freeEligible: false,
        db,
        ...(fetchFn ? { fetchFn } : {}),
      }),
    );
  }

  if (env.AI) {
    providers.push(
      createWorkersAiProvider({
        ai: env.AI,
        model: config.models.workersAi,
        priority: 40,
        freeEligible: false,
        db,
      }),
    );
  }

  return providers;
}
