// ============================================================================
// Provider-independent AI abstraction.
// ============================================================================

export type TaskCategory =
  | 'FAST_CHAT'
  | 'CREATIVE_CHAT'
  | 'COMPLEX_REASONING'
  | 'MEMORY_EXTRACTION'
  | 'CONVERSATION_SUMMARY'
  | 'EMOTION_ANALYSIS'
  | 'IMAGE_ANALYSIS'
  | 'EMBEDDING'
  | 'REFLECTION';

export interface ProviderCapabilities {
  chat: boolean;
  structured: boolean;
  summarization: boolean;
  classification: boolean;
  embedding: boolean;
  image: boolean;
  transcription: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerationRequest {
  task: TaskCategory;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  /** Ask the provider for JSON output when supported. */
  wantJson?: boolean;
  /** Hard timeout override (ms). */
  timeoutMs?: number;
}

export interface GenerationResult {
  text: string;
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export type ProviderErrorKind = 'rate_limit' | 'auth' | 'invalid_response' | 'network' | 'timeout' | 'budget';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind,
    readonly providerId: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface ProviderHealth {
  id: string;
  healthy: boolean;
  consecutiveFailures: number;
  circuitOpenUntil: number | null;
  lastError: string | null;
  avgLatencyMs: number;
}

export interface AIProvider {
  id: string;
  capabilities: ProviderCapabilities;
  /** Priority lower = preferred (comes from provider_settings). */
  priority: number;
  freeEligible: boolean;
  generate(request: GenerationRequest): Promise<GenerationResult>;
  healthCheck(): Promise<ProviderHealth>;
}

export function taskToCapability(task: TaskCategory, caps: ProviderCapabilities): boolean {
  switch (task) {
    case 'EMBEDDING':
      return caps.embedding;
    case 'IMAGE_ANALYSIS':
      return caps.image;
    case 'MEMORY_EXTRACTION':
    case 'CONVERSATION_SUMMARY':
    case 'EMOTION_ANALYSIS':
      return caps.classification || caps.chat;
    case 'REFLECTION':
    case 'COMPLEX_REASONING':
    case 'FAST_CHAT':
    case 'CREATIVE_CHAT':
      return caps.chat;
    default:
      return caps.chat;
  }
}
