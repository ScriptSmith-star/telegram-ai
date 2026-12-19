// ============================================================================
// Google Gemini adapter.
// API contract: POST https://generativelanguage.googleapis.com/v1beta/models/
//   {model}:generateContent?key={API_KEY}
// with { contents, systemInstruction, generationConfig }.
// NOTE: verify model identifiers and quota terms against official Google docs
// before production use (see docs/API_PROVIDERS.md).
// ============================================================================

import type { AIProvider, ChatMessage, GenerationRequest, GenerationResult, ProviderHealth } from '../types';
import { ProviderError } from '../types';
import { estimateTokens, nowLatency, postJson } from './common';
import { toHealth } from './openaiCompatible';
import type { AppDb } from '../../database/repo';

export interface GeminiOptions {
  apiKey: string;
  model: string;
  priority: number;
  freeEligible: boolean;
  db: AppDb;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  timeoutMs?: number;
}

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

interface GeminiPart {
  text?: string;
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}
interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

function toGeminiContents(messages: ChatMessage[]): { system: string | null; contents: GeminiContent[] } {
  let system: string | null = null;
  const contents: GeminiContent[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      system = system ? `${system}\n${m.content}` : m.content;
      continue;
    }
    const role = m.role === 'assistant' ? 'model' : 'user';
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push({ text: m.content });
    } else {
      contents.push({ role, parts: [{ text: m.content }] });
    }
  }
  return { system, contents };
}

export function createGeminiProvider(opts: GeminiOptions): AIProvider {
  const id = 'gemini';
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
      if (!opts.apiKey) throw new ProviderError(`${id}: missing api key`, 'auth', id);
      const started = nowFn();
      const { system, contents } = toGeminiContents(request.messages);
      const body: Record<string, unknown> = {
        contents,
        generationConfig: {
          maxOutputTokens: request.maxTokens,
          temperature: request.temperature ?? 0.8,
        },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };

      const res = await postJson(
        `${BASE_URL}/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`,
        body,
        {},
        request.timeoutMs ?? opts.timeoutMs ?? 12_000,
        id,
        opts.fetchFn,
      );
      const data = (res.json ?? {}) as GeminiResponse;
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts.map((p) => p.text ?? '').join('');
      if (!text) {
        throw new ProviderError(`${id}: empty candidates`, 'invalid_response', id);
      }
      return {
        text,
        providerId: id,
        model: opts.model,
        inputTokens: data.usageMetadata?.promptTokenCount ?? estimateTokens(text),
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? estimateTokens(text),
        latencyMs: nowLatency(started),
      };
    },

    async healthCheck(): Promise<ProviderHealth> {
      const row = await opts.db.getProviderHealth(id);
      return toHealth(id, row);
    },
  };
}
