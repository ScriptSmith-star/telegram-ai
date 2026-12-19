// ============================================================================
// Cloudflare Workers AI adapter (binding-based, no extra API key).
// Contract: env.AI.run(model, input). Response shapes differ per model family;
// extraction is tolerant and marked as REQUIRING VERIFICATION in docs.
// ============================================================================

import type { AIProvider, GenerationRequest, GenerationResult, ProviderHealth } from '../types';
import { ProviderError } from '../types';
import { estimateTokens, nowLatency } from './common';
import { toHealth } from './openaiCompatible';
import type { AppDb } from '../../database/repo';

export interface WorkersAiOptions {
  ai: Ai;
  model: string;
  priority: number;
  freeEligible: boolean;
  db: AppDb;
  nowFn?: () => number;
  timeoutMs?: number;
}

/** Tolerant extraction across Workers AI chat response variants. */
export function extractWorkersAiText(data: unknown): string {
  const d = data as Record<string, unknown>;
  const result = (d?.result ?? d) as Record<string, unknown>;
  const messages = result?.messages;
  if (Array.isArray(messages) && messages.length > 0) {
    const last = messages[messages.length - 1] as { content?: string };
    if (typeof last?.content === 'string' && last.content) return last.content;
  }
  if (typeof result?.response === 'string' && result.response) return result.response;
  const choices = result?.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const msg = (choices[0] as { message?: { content?: string } })?.message?.content;
    if (typeof msg === 'string' && msg) return msg;
  }
  if (typeof result?.output_text === 'string' && result.output_text) return result.output_text;
  return '';
}

export function createWorkersAiProvider(opts: WorkersAiOptions): AIProvider {
  const id = 'workers-ai';
  const nowFn = opts.nowFn ?? (() => Date.now());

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
      const started = nowFn();
      const input = {
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        max_tokens: request.maxTokens,
        temperature: request.temperature ?? 0.8,
      };
      let data: unknown;
      try {
        data = await opts.ai.run(opts.model, input);
      } catch (err) {
        throw new ProviderError(`${id}: run failed (${String(err)})`, 'network', id);
      }
      const text = extractWorkersAiText(data);
      if (!text) {
        throw new ProviderError(`${id}: empty output`, 'invalid_response', id);
      }
      const usage = (data as { result?: { usage?: { prompt_tokens?: number; completion_tokens?: number } } })?.result
        ?.usage;
      return {
        text,
        providerId: id,
        model: opts.model,
        inputTokens: usage?.prompt_tokens ?? estimateTokens(request.messages.map((m) => m.content).join('\n')),
        outputTokens: usage?.completion_tokens ?? estimateTokens(text),
        latencyMs: nowLatency(started),
      };
    },

    async healthCheck(): Promise<ProviderHealth> {
      const row = await opts.db.getProviderHealth(id);
      return toHealth(id, row);
    },
  };
}
