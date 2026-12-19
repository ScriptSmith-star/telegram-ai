// ============================================================================
// OpenAI-compatible adapter — covers Groq, OpenRouter and generic providers.
// API contract: POST {baseUrl}/chat/completions (OpenAI chat completions shape).
// ============================================================================

import type { AIProvider, GenerationRequest, GenerationResult, ProviderHealth } from '../types';
import { ProviderError } from '../types';
import { buildMessagesPayload, extractOpenAIStyle, nowLatency, postJson } from './common';
import type { AppDb } from '../../database/repo';
import type { ProviderHealthRow } from '../../database/types';
import { now } from '../../utils/time';

export interface OpenAICompatOptions {
  id: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  priority: number;
  freeEligible: boolean;
  db: AppDb;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;

export function createOpenAICompatibleProvider(opts: OpenAICompatOptions): AIProvider {
  const { id, db } = opts;
  const nowFn = opts.nowFn ?? now;

  return {
    id,
    priority: opts.priority,
    freeEligible: opts.freeEligible,
    capabilities: {
      chat: true,
      structured: true,
      summarization: true,
      classification: true,
      embedding: false,
      image: false,
      transcription: false,
    },

    async generate(request: GenerationRequest): Promise<GenerationResult> {
      if (!opts.apiKey) {
        throw new ProviderError(`${id}: missing api key`, 'auth', id);
      }
      const started = nowFn();
      const url = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
      const res = await postJson(
        url,
        { model: opts.model, ...buildMessagesPayload(request) },
        { authorization: `Bearer ${opts.apiKey}` },
        request.timeoutMs ?? opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        id,
        opts.fetchFn,
      );
      const { text, inputTokens, outputTokens } = extractOpenAIStyle(
        (res.json ?? {}) as { choices?: [{ message?: { content?: string } }] },
        id,
      );
      return {
        text,
        providerId: id,
        model: opts.model,
        inputTokens,
        outputTokens,
        latencyMs: nowLatency(started),
      };
    },

    async healthCheck(): Promise<ProviderHealth> {
      const row = await db.getProviderHealth(id);
      return toHealth(id, row);
    },
  };
}

export function toHealth(id: string, row: ProviderHealthRow | undefined): ProviderHealth {
  return {
    id,
    healthy: !row || (row.circuit_open_until ?? 0) <= now(),
    consecutiveFailures: row?.consecutive_failures ?? 0,
    circuitOpenUntil: row?.circuit_open_until ?? null,
    lastError: row?.last_error ?? null,
    avgLatencyMs: row?.avg_latency_ms ?? 0,
  };
}
