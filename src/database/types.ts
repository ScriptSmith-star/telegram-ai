// ============================================================================
// Database row types (snake_case mirrors of SQL columns).
// ============================================================================

export interface GroupRow {
  id: string;
  title: string | null;
  username: string | null;
  language: string;
  is_private: number;
  joined_at: number;
  last_activity_at: number | null;
  enabled: number;
  consent: number;
  disclosure_sent: number;
  autonomous_enabled: number;
  timezone: string;
}

export interface CultureRow {
  group_id: string;
  formality: number;
  humor_level: number;
  sarcasm_level: number;
  sticker_frequency: number;
  avg_message_length: number;
  engagement_level: number;
  active_hours: string; // JSON number[][]
  common_expressions: string; // JSON string[]
  inside_jokes: string; // JSON string[]
  preferred_topics: string; // JSON string[]
  quiet_hours: string; // JSON HourRange[]
  updated_at: number;
}

export interface UserRow {
  id: string;
  username: string | null;
  first_name: string | null;
  language: string;
  is_bot: number;
  first_seen: number;
  last_seen: number;
}

export interface PrivacyRow {
  user_id: string;
  memory_opt_out: number;
  personalized_memory: number;
  paused: number;
  updated_at: number;
}

export interface RelationshipRow {
  group_id: string;
  user_id: string;
  familiarity: number;
  interaction_count: number;
  humor_compatibility: number;
  continuity: number;
  preferred_style: string | null;
  nickname: string | null;
  last_interaction_at: number | null;
  updated_at: number;
}

export interface MessageRow {
  id: number;
  chat_id: string;
  message_id: number;
  user_id: string | null;
  role: string;
  content: string;
  normalized: string | null;
  is_bot: number;
  created_at: number;
}

export type MemoryScope = 'GLOBAL_CORE' | 'GROUP' | 'GROUP_USER' | 'PRIVATE_USER' | 'TEMPORARY';
export type MemoryType =
  | 'short_term'
  | 'long_term'
  | 'episodic'
  | 'semantic'
  | 'social'
  | 'procedural'
  | 'self';

export interface MemoryRow {
  id: string;
  scope: MemoryScope;
  group_id: string | null;
  user_id: string | null;
  type: MemoryType;
  content: string;
  normalized: string;
  source_ref: string | null;
  source_chat_id: string | null;
  confidence: number;
  importance: number;
  emotional_relevance: number;
  tags: string; // JSON string[]
  created_at: number;
  last_accessed_at: number;
  expires_at: number | null;
  access_count: number;
  verified: number;
  embedding_ref: string | null;
  version: number;
  updated_at: number;
}

export interface PersonalityRow {
  id: string;
  dna: string; // JSON PersonalityDNA
  mode: string;
  version: number;
  updated_at: number;
}

export interface EmotionRow {
  scope: string;
  data: string; // JSON EmotionVector
  baseline: string; // JSON EmotionVector
  last_decay_at: number;
}

export interface StickerRow {
  id: number;
  file_id: string;
  file_unique_id: string;
  set_name: string | null;
  emoji: string | null;
  sticker_type: string;
  category: string;
  emotion_tags: string; // JSON string[]
  semantic_tags: string; // JSON string[]
  usage_count: number;
  last_used_at: number | null;
  group_scope: string;
  feedback_score: number;
  confidence: number;
  created_at: number;
}

export interface BudgetRow {
  date: string;
  ai_requests: number;
  input_tokens: number;
  output_tokens: number;
  embedding_requests: number;
  image_requests: number;
  updated_at: number;
}

export type BudgetState = 'NORMAL' | 'ECONOMY' | 'CRITICAL' | 'SURVIVAL' | 'OFFLINE';

export interface ProviderSettingRow {
  id: string;
  enabled: number;
  priority: number;
  model: string | null;
  free_eligible: number;
  base_url: string | null;
  capabilities: string; // JSON string[]
  updated_at: number;
}

export interface ProviderHealthRow {
  provider_id: string;
  consecutive_failures: number;
  last_failure_at: number | null;
  last_success_at: number | null;
  circuit_open_until: number | null;
  last_error: string | null;
  avg_latency_ms: number;
}

export interface ProviderUsageRow {
  provider_id: string;
  date: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  errors: number;
  total_latency_ms: number;
}

export interface JobRow {
  name: string;
  last_run_at: number | null;
  last_status: string | null;
  checkpoint: string | null;
  lease_until: number | null;
  run_count: number;
}

export interface AuditRow {
  id: number;
  actor_id: string | null;
  actor_kind: string;
  action: string;
  target: string | null;
  detail: string | null;
  created_at: number;
}
