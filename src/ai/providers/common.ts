// ============================================================================
// Shared HTTP plumbing for provider adapters.
// ============================================================================

import type { GenerationRequest, GenerationResult, ProviderErrorKind } from '../types';
import { ProviderError } from '../types';

export interface HttpJsonResponse {
  status: number;
  json: unknown;
  text: string;
  retryAfterMs?: number;
}

/**
 * POST JSON with timeout, bounded error mapping.
 * Never throws raw network errors — always ProviderError.
 */
export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
  providerId: string,
  fetchFn: typeof fetch = fetch,
): Promise<HttpJsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const ra = res.headers.get('retry-after');
    const retryAfterMs = ra ? Math.min(Number(ra) * 1000 || 0, 120_000) : undefined;
    if (res.status === 429) {
      throw new ProviderError(`${providerId}: rate limited`, 'rate_limit', providerId, retryAfterMs ?? 5_000);
    }
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError(`${providerId}: auth failed (${res.status})`, 'auth', providerId);
    }
    if (!res.ok) {
      throw new ProviderError(`${providerId}: http ${res.status}`, 'invalid_response', providerId);
    }
    return { status: res.status, json, text, retryAfterMs };
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ProviderError(`${providerId}: timeout after ${timeoutMs}ms`, 'timeout', providerId);
    }
    throw new ProviderError(`${providerId}: network error (${String(err)})`, 'network', providerId);
  } finally {
    clearTimeout(timer);
  }
}

/** Crude token estimate when a provider does not report usage (≈4 chars/token). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export interface ChatCompletionChoice {
  message?: { content?: string };
  text?: string;
}

export interface OpenAIStyleResponse {
  choices?: ChatCompletionChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string };
}

/** Extract assistant text + usage from an OpenAI-style payload. */
export function extractOpenAIStyle(data: OpenAIStyleResponse, providerId: string): { text: string; inputTokens: number; outputTokens: number } {
  const raw = data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? '';
  if (!raw || typeof raw !== 'string') {
    throw new ProviderError(`${providerId}: empty response payload`, 'invalid_response', providerId);
  }
  const inputTokens = data.usage?.prompt_tokens ?? estimateTokens(raw);
  const outputTokens = data.usage?.completion_tokens ?? estimateTokens(raw);
  return { text: raw, inputTokens, outputTokens };
}

export function buildMessagesPayload(request: GenerationRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: request.maxTokens,
    temperature: request.temperature ?? 0.8,
  };
  if (request.wantJson) {
    // Prompt-level JSON instruction (portable across providers);
    // response_format is intentionally not sent — not universally supported.
  }
  return payload;
}

export function nowLatency(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

export function kindFromStatus(_status: number): ProviderErrorKind {
  return 'invalid_response';
}
