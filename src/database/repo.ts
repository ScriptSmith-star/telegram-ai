// ============================================================================
// Repository layer over SqlExecutor — all SQL lives here.
// Every memory query is scope-filtered at the SQL level (hard isolation).
// ============================================================================

import type { SqlExecutor } from './sql';
import type {
  AuditRow,
  BudgetRow,
  CultureRow,
  EmotionRow,
  GroupRow,
  JobRow,
  MemoryRow,
  MemoryScope,
  MemoryType,
  MessageRow,
  PersonalityRow,
  PrivacyRow,
  ProviderHealthRow,
  ProviderSettingRow,
  ProviderUsageRow,
  RelationshipRow,
  StickerRow,
  UserRow,
} from './types';
import { normalizeForMatch, normalizeForSearch } from '../utils/persian';
import { now } from '../utils/time';

export interface InsertMessageInput {
  chatId: string;
  messageId: number;
  userId: string | null;
  role: 'user' | 'bot' | 'system';
  content: string;
  isBot?: boolean;
  at?: number;
}

export interface MemoryInsertInput {
  id: string;
  scope: MemoryScope;
  groupId?: string | null;
  userId?: string | null;
  type: MemoryType;
  content: string;
  sourceRef?: string | null;
  sourceChatId?: string | null;
  confidence?: number;
  importance?: number;
  emotionalRelevance?: number;
  tags?: string[];
  expiresAt?: number | null;
  verified?: boolean;
  at?: number;
}

/** Which memory namespaces a retrieval call is allowed to see. */
export interface MemoryVisibility {
  groupIds: string[];
  userId?: string | null;
  includeGlobal?: boolean;
  includeTemporary?: boolean;
}

export class AppDb {
  constructor(private readonly sql: SqlExecutor) {}

  // ---------------------------------------------------------------- settings
  async getSetting(key: string): Promise<string | null> {
    const row = await this.sql.get<{ value: string }>('SELECT value FROM bot_settings WHERE key = ?', [key]);
    return row?.value ?? null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.sql.run(
      'INSERT INTO bot_settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      [key, value, now()],
    );
  }

  async getAllFlags(): Promise<Record<string, boolean>> {
    const rows = await this.sql.all<{ name: string; enabled: number }>('SELECT name, enabled FROM feature_flags');
    const out: Record<string, boolean> = {};
    for (const r of rows) out[r.name] = r.enabled === 1;
    return out;
  }

  async setFlag(name: string, enabled: boolean): Promise<void> {
    await this.sql.run(
      'INSERT INTO feature_flags (name, enabled, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at',
      [name, enabled ? 1 : 0, now()],
    );
  }

  // ------------------------------------------------------------------ updates
  /** Atomic dedup: returns true when this update_id is seen for the first time. */
  async markUpdateProcessed(updateId: number): Promise<boolean> {
    const res = await this.sql.run(
      'INSERT INTO processed_updates (update_id, processed_at) VALUES (?, ?) ON CONFLICT DO NOTHING',
      [updateId, now()],
    );
    return res.changes > 0;
  }

  async countProcessedUpdates(): Promise<number> {
    const row = await this.sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM processed_updates');
    return row?.n ?? 0;
  }

  /** Release a claimed update so a failed delivery can be retried. */
  async releaseUpdate(updateId: number): Promise<void> {
    await this.sql.run('DELETE FROM processed_updates WHERE update_id = ?', [updateId]);
  }

  // ------------------------------------------------------------------- groups
  async getGroup(id: string): Promise<GroupRow | undefined> {
    return this.sql.get<GroupRow>('SELECT * FROM groups WHERE id = ?', [id]);
  }

  async upsertGroup(g: Partial<GroupRow> & { id: string }): Promise<void> {
    const existing = await this.getGroup(g.id);
    const ts = now();
    if (!existing) {
      await this.sql.run(
        `INSERT INTO groups (id, title, username, language, is_private, joined_at, last_activity_at,
           enabled, consent, disclosure_sent, autonomous_enabled, timezone)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          g.id,
          g.title ?? null,
          g.username ?? null,
          g.language ?? 'fa',
          g.is_private ?? 0,
          g.joined_at ?? ts,
          g.last_activity_at ?? ts,
          g.enabled ?? 1,
          g.consent ?? 0,
          g.disclosure_sent ?? 0,
          g.autonomous_enabled ?? 0,
          g.timezone ?? 'Asia/Tehran',
        ],
      );
      return;
    }
    await this.sql.run(
      `UPDATE groups SET title = COALESCE(?, title), username = COALESCE(?, username),
         last_activity_at = COALESCE(?, last_activity_at),
         enabled = COALESCE(?, enabled), consent = COALESCE(?, consent),
         disclosure_sent = COALESCE(?, disclosure_sent),
         autonomous_enabled = COALESCE(?, autonomous_enabled)
       WHERE id = ?`,
      [
        g.title ?? null,
        g.username ?? null,
        g.last_activity_at ?? null,
        g.enabled ?? null,
        g.consent ?? null,
        g.disclosure_sent ?? null,
        g.autonomous_enabled ?? null,
        g.id,
      ],
    );
  }

  async listGroups(): Promise<GroupRow[]> {
    return this.sql.all<GroupRow>('SELECT * FROM groups ORDER BY last_activity_at DESC LIMIT 200');
  }

  async listActiveGroupIds(): Promise<string[]> {
    const rows = await this.sql.all<{ id: string }>(
      "SELECT id FROM groups WHERE enabled = 1 AND consent = 1 AND is_private = 0",
    );
    return rows.map((r) => r.id);
  }

  async touchGroupActivity(id: string, at = now()): Promise<void> {
    await this.sql.run('UPDATE groups SET last_activity_at = ? WHERE id = ?', [at, id]);
  }

  async setGroupDisclosureSent(id: string): Promise<void> {
    await this.sql.run('UPDATE groups SET disclosure_sent = 1 WHERE id = ?', [id]);
  }

  // ----------------------------------------------------------- group settings
  async getGroupSetting(groupId: string, key: string): Promise<string | null> {
    const row = await this.sql.get<{ value: string }>(
      'SELECT value FROM group_settings WHERE group_id = ? AND key = ?',
      [groupId, key],
    );
    return row?.value ?? null;
  }

  async setGroupSetting(groupId: string, key: string, value: string): Promise<void> {
    await this.sql.run(
      'INSERT INTO group_settings (group_id, key, value) VALUES (?, ?, ?) ' +
        'ON CONFLICT(group_id, key) DO UPDATE SET value = excluded.value',
      [groupId, key, value],
    );
  }

  // ------------------------------------------------------------------ culture
  async getCulture(groupId: string): Promise<CultureRow | undefined> {
    return this.sql.get<CultureRow>('SELECT * FROM group_culture WHERE group_id = ?', [groupId]);
  }

  async saveCulture(row: CultureRow): Promise<void> {
    await this.sql.run(
      `INSERT INTO group_culture (group_id, formality, humor_level, sarcasm_level, sticker_frequency,
         avg_message_length, engagement_level, active_hours, common_expressions, inside_jokes,
         preferred_topics, quiet_hours, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET
         formality = excluded.formality, humor_level = excluded.humor_level,
         sarcasm_level = excluded.sarcasm_level, sticker_frequency = excluded.sticker_frequency,
         avg_message_length = excluded.avg_message_length, engagement_level = excluded.engagement_level,
         active_hours = excluded.active_hours, common_expressions = excluded.common_expressions,
         inside_jokes = excluded.inside_jokes, preferred_topics = excluded.preferred_topics,
         quiet_hours = excluded.quiet_hours, updated_at = excluded.updated_at`,
      [
        row.group_id,
        row.formality,
        row.humor_level,
        row.sarcasm_level,
        row.sticker_frequency,
        row.avg_message_length,
        row.engagement_level,
        row.active_hours,
        row.common_expressions,
        row.inside_jokes,
        row.preferred_topics,
        row.quiet_hours,
        row.updated_at,
      ],
    );
  }

  // --------------------------------------------------------- users & members
  async getUser(id: string): Promise<UserRow | undefined> {
    return this.sql.get<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  }

  async upsertUser(u: { id: string; username?: string | null; firstName?: string | null; isBot?: boolean }): Promise<void> {
    const ts = now();
    await this.sql.run(
      `INSERT INTO users (id, username, first_name, language, is_bot, first_seen, last_seen)
       VALUES (?, ?, ?, 'fa', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET username = COALESCE(excluded.username, users.username),
         first_name = COALESCE(excluded.first_name, users.first_name),
         last_seen = excluded.last_seen`,
      [u.id, u.username ?? null, u.firstName ?? null, u.isBot ? 1 : 0, ts, ts],
    );
  }

  async upsertMember(groupId: string, userId: string, role = 'member'): Promise<void> {
    await this.sql.run(
      `INSERT INTO group_members (group_id, user_id, role, joined_at, message_count)
       VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(group_id, user_id) DO UPDATE SET role = excluded.role`,
      [groupId, userId, role, now()],
    );
  }

  async bumpMemberMessage(groupId: string, userId: string): Promise<void> {
    await this.sql.run(
      `INSERT INTO group_members (group_id, user_id, role, joined_at, message_count)
       VALUES (?, ?, 'member', ?, 1)
       ON CONFLICT(group_id, user_id) DO UPDATE SET message_count = message_count + 1`,
      [groupId, userId, now()],
    );
  }

  // ----------------------------------------------------------------- privacy
  async getPrivacy(userId: string): Promise<PrivacyRow | undefined> {
    return this.sql.get<PrivacyRow>('SELECT * FROM privacy_preferences WHERE user_id = ?', [userId]);
  }

  async setPrivacy(userId: string, patch: Partial<Pick<PrivacyRow, 'memory_opt_out' | 'personalized_memory' | 'paused'>>): Promise<void> {
    const cur = (await this.getPrivacy(userId)) ?? {
      user_id: userId,
      memory_opt_out: 0,
      personalized_memory: 0,
      paused: 0,
      updated_at: 0,
    };
    const next = { ...cur, ...patch, updated_at: now() };
    await this.sql.run(
      `INSERT INTO privacy_preferences (user_id, memory_opt_out, personalized_memory, paused, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET memory_opt_out = excluded.memory_opt_out,
         personalized_memory = excluded.personalized_memory, paused = excluded.paused,
         updated_at = excluded.updated_at`,
      [userId, next.memory_opt_out, next.personalized_memory, next.paused, next.updated_at],
    );
  }

  async addConsent(groupId: string, actorUserId: string, kind: string): Promise<void> {
    await this.sql.run(
      'INSERT INTO consent_records (group_id, actor_user_id, kind, created_at) VALUES (?, ?, ?, ?)',
      [groupId, actorUserId, kind, now()],
    );
  }

  // ------------------------------------------------------------ relationships
  async getRelationship(groupId: string, userId: string): Promise<RelationshipRow | undefined> {
    return this.sql.get<RelationshipRow>(
      'SELECT * FROM relationships WHERE group_id = ? AND user_id = ?',
      [groupId, userId],
    );
  }

  async saveRelationship(rel: RelationshipRow): Promise<void> {
    await this.sql.run(
      `INSERT INTO relationships (group_id, user_id, familiarity, interaction_count, humor_compatibility,
         continuity, preferred_style, nickname, last_interaction_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id, user_id) DO UPDATE SET
         familiarity = excluded.familiarity, interaction_count = excluded.interaction_count,
         humor_compatibility = excluded.humor_compatibility, continuity = excluded.continuity,
         preferred_style = excluded.preferred_style, nickname = excluded.nickname,
         last_interaction_at = excluded.last_interaction_at, updated_at = excluded.updated_at`,
      [
        rel.group_id,
        rel.user_id,
        rel.familiarity,
        rel.interaction_count,
        rel.humor_compatibility,
        rel.continuity,
        rel.preferred_style,
        rel.nickname,
        rel.last_interaction_at,
        rel.updated_at,
      ],
    );
  }

  // ----------------------------------------------------------------- messages
  async insertMessage(m: InsertMessageInput): Promise<void> {
    await this.sql.run(
      `INSERT INTO messages_recent (chat_id, message_id, user_id, role, content, normalized, is_bot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        m.chatId,
        m.messageId,
        m.userId,
        m.role,
        m.content,
        normalizeForSearch(m.content),
        m.isBot ?? m.role === 'bot' ? 1 : 0,
        m.at ?? now(),
      ],
    );
  }

  /** Most recent messages, newest first. */
  async getRecentMessages(chatId: string, limit: number, before?: number): Promise<MessageRow[]> {
    if (before !== undefined) {
      return this.sql.all<MessageRow>(
        'SELECT * FROM messages_recent WHERE chat_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?',
        [chatId, before, limit],
      );
    }
    return this.sql.all<MessageRow>(
      'SELECT * FROM messages_recent WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?',
      [chatId, limit],
    );
  }

  async countMessagesSince(chatId: string, sinceTs: number): Promise<number> {
    const row = await this.sql.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM messages_recent WHERE chat_id = ? AND created_at >= ?',
      [chatId, sinceTs],
    );
    return row?.n ?? 0;
  }

  async countAllMessages(): Promise<number> {
    const row = await this.sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages_recent');
    return row?.n ?? 0;
  }

  async deleteMessagesBefore(ts: number): Promise<number> {
    const res = await this.sql.run('DELETE FROM messages_recent WHERE created_at < ?', [ts]);
    return res.changes;
  }

  // --------------------------------------------------------------- summaries
  async getLatestSummary(chatId: string): Promise<{ summary: string; window_end: number } | undefined> {
    return this.sql.get<{ summary: string; window_end: number }>(
      'SELECT summary, window_end FROM conversation_summaries WHERE chat_id = ? ORDER BY window_end DESC LIMIT 1',
      [chatId],
    );
  }

  async upsertSummary(input: {
    chatId: string;
    windowStart: number;
    windowEnd: number;
    summary: string;
  }): Promise<void> {
    await this.sql.run(
      `INSERT INTO conversation_summaries (chat_id, window_start, window_end, summary, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(chat_id, window_start) DO UPDATE SET summary = excluded.summary,
         window_end = excluded.window_end, created_at = excluded.created_at`,
      [input.chatId, input.windowStart, input.windowEnd, input.summary, now()],
    );
  }

  // -------------------------------------------------------------- personality
  async getPersonality(): Promise<PersonalityRow | undefined> {
    return this.sql.get<PersonalityRow>("SELECT * FROM personality_profiles WHERE id = 'default'");
  }

  async savePersonality(dna: string, mode: string, version: number): Promise<void> {
    await this.sql.run(
      `INSERT INTO personality_profiles (id, dna, mode, version, updated_at) VALUES ('default', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET dna = excluded.dna, mode = excluded.mode,
         version = excluded.version, updated_at = excluded.updated_at`,
      [dna, mode, version, now()],
    );
  }

  async addPersonalityVersion(version: number, dna: string, mode: string, reason: string): Promise<void> {
    await this.sql.run(
      'INSERT INTO personality_versions (version, dna, mode, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      [version, dna, mode, reason, now()],
    );
  }

  async listPersonalityVersions(limit = 20): Promise<
    Array<{ version: number; dna: string; mode: string; reason: string | null; created_at: number }>
  > {
    return this.sql.all(
      'SELECT version, dna, mode, reason, created_at FROM personality_versions ORDER BY version DESC LIMIT ?',
      [limit],
    );
  }

  async getPersonalityVersion(
    version: number,
  ): Promise<{ version: number; dna: string; mode: string; reason: string | null; created_at: number } | undefined> {
    return this.sql.get(
      'SELECT version, dna, mode, reason, created_at FROM personality_versions WHERE version = ?',
      [version],
    );
  }

  // ----------------------------------------------------------------- emotions
  async getEmotion(scope: string): Promise<EmotionRow | undefined> {
    return this.sql.get<EmotionRow>('SELECT * FROM emotional_states WHERE scope = ?', [scope]);
  }

  async saveEmotion(scope: string, data: string, baseline: string, lastDecayAt: number): Promise<void> {
    await this.sql.run(
      `INSERT INTO emotional_states (scope, data, baseline, last_decay_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(scope) DO UPDATE SET data = excluded.data, baseline = excluded.baseline,
         last_decay_at = excluded.last_decay_at`,
      [scope, data, baseline, lastDecayAt],
    );
  }

  // ----------------------------------------------------------------- memories
  async insertMemory(m: MemoryInsertInput): Promise<void> {
    const ts = m.at ?? now();
    await this.sql.run(
      `INSERT INTO memories (id, scope, group_id, user_id, type, content, normalized, source_ref,
         source_chat_id, confidence, importance, emotional_relevance, tags, created_at,
         last_accessed_at, expires_at, access_count, verified, embedding_ref, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 1, ?)`,
      [
        m.id,
        m.scope,
        m.groupId ?? null,
        m.userId ?? null,
        m.type,
        m.content,
        normalizeForMatch(m.content),
        m.sourceRef ?? null,
        m.sourceChatId ?? null,
        m.confidence ?? 0.7,
        m.importance ?? 0.5,
        m.emotionalRelevance ?? 0,
        JSON.stringify(m.tags ?? []),
        ts,
        ts,
        m.expiresAt ?? null,
        m.verified ? 1 : 0,
        ts,
      ],
    );
  }

  async getMemory(id: string): Promise<MemoryRow | undefined> {
    return this.sql.get<MemoryRow>('SELECT * FROM memories WHERE id = ?', [id]);
  }

  /** Build the scope-isolation SQL fragment for a visibility set. */
  private scopeFilter(v: MemoryVisibility): { sql: string; params: unknown[] } {
    const parts: string[] = [];
    const params: unknown[] = [];
    if (v.includeGlobal !== false) {
      parts.push("scope = 'GLOBAL_CORE'");
    }
    for (const gid of v.groupIds) {
      parts.push("(scope IN ('GROUP', 'TEMPORARY') AND group_id = ?)");
      params.push(gid);
      if (v.userId) {
        parts.push("(scope = 'GROUP_USER' AND group_id = ? AND user_id = ?)");
        params.push(gid, v.userId);
      }
    }
    if (v.userId && v.includeGlobal !== false) {
      parts.push("(scope = 'PRIVATE_USER' AND user_id = ?)");
      params.push(v.userId);
    }
    if (parts.length === 0) return { sql: '0 = 1', params: [] };
    return { sql: `(${parts.join(' OR ')})`, params };
  }

  private expiryFilter(): { sql: string; params: unknown[] } {
    return { sql: '(expires_at IS NULL OR expires_at > ?)', params: [now()] };
  }

  /** Recent important memories inside allowed scopes (candidates for ranking). */
  async listMemoryCandidates(v: MemoryVisibility, limit = 200): Promise<MemoryRow[]> {
    const sf = this.scopeFilter(v);
    const ef = this.expiryFilter();
    return this.sql.all<MemoryRow>(
      `SELECT * FROM memories WHERE ${sf.sql} AND ${ef.sql}
       ORDER BY importance DESC, created_at DESC LIMIT ?`,
      [...sf.params, ...ef.params, limit],
    );
  }

  /** Keyword search (OR over tokens) inside allowed scopes. */
  async searchMemoriesByKeywords(v: MemoryVisibility, tokens: string[], limit = 50): Promise<MemoryRow[]> {
    if (tokens.length === 0) return [];
    const sf = this.scopeFilter(v);
    const ef = this.expiryFilter();
    const likes = tokens.map(() => 'normalized LIKE ?').join(' OR ');
    // Normalize query tokens so Arabic-letter queries match Persian content.
    const likeParams = tokens.map((t) => `%${normalizeForMatch(t)}%`);
    return this.sql.all<MemoryRow>(
      `SELECT * FROM memories WHERE ${sf.sql} AND ${ef.sql} AND (${likes})
       ORDER BY importance DESC, created_at DESC LIMIT ?`,
      [...sf.params, ...ef.params, ...likeParams, limit],
    );
  }

  async listMemories(filter: {
    scope?: MemoryScope;
    groupId?: string;
    userId?: string;
    type?: MemoryType;
    limit?: number;
    offset?: number;
  }): Promise<MemoryRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.scope) {
      where.push('scope = ?');
      params.push(filter.scope);
    }
    if (filter.groupId) {
      where.push('group_id = ?');
      params.push(filter.groupId);
    }
    if (filter.userId) {
      where.push('user_id = ?');
      params.push(filter.userId);
    }
    if (filter.type) {
      where.push('type = ?');
      params.push(filter.type);
    }
    const sql =
      'SELECT * FROM memories' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    return this.sql.all<MemoryRow>(sql, [...params, filter.limit ?? 50, filter.offset ?? 0]);
  }

  async countMemories(filter: { scope?: MemoryScope; groupId?: string; userId?: string } = {}): Promise<number> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.scope) {
      where.push('scope = ?');
      params.push(filter.scope);
    }
    if (filter.groupId) {
      where.push('group_id = ?');
      params.push(filter.groupId);
    }
    if (filter.userId) {
      where.push('user_id = ?');
      params.push(filter.userId);
    }
    const row = await this.sql.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM memories' + (where.length ? ` WHERE ${where.join(' AND ')}` : ''),
      params,
    );
    return row?.n ?? 0;
  }

  async touchMemory(id: string, at = now()): Promise<void> {
    await this.sql.run(
      'UPDATE memories SET last_accessed_at = ?, access_count = access_count + 1 WHERE id = ?',
      [at, id],
    );
  }

  /** Correct/overwrite a memory with versioning. Never silently drops history. */
  async updateMemory(
    id: string,
    patch: { content?: string; importance?: number; confidence?: number; verified?: boolean; expiresAt?: number | null },
    reason = 'correction',
  ): Promise<void> {
    const current = await this.getMemory(id);
    if (!current) return;
    const nextContent = patch.content ?? current.content;
    const nextVersion = current.version + 1;
    const ts = now();
    await this.sql.run(
      `UPDATE memories SET content = ?, normalized = ?, importance = ?, confidence = ?, verified = ?,
         expires_at = ?, version = ?, updated_at = ? WHERE id = ?`,
      [
        nextContent,
        normalizeForMatch(nextContent),
        patch.importance ?? current.importance,
        patch.confidence ?? current.confidence,
        patch.verified !== undefined ? (patch.verified ? 1 : 0) : current.verified,
        patch.expiresAt !== undefined ? patch.expiresAt : current.expires_at,
        nextVersion,
        ts,
        id,
      ],
    );
    await this.sql.run(
      'INSERT INTO memory_versions (memory_id, version, content, changed_at, reason) VALUES (?, ?, ?, ?, ?)',
      [id, current.version, current.content, ts, reason],
    );
  }

  async listMemoryVersions(memoryId: string): Promise<Array<{ version: number; content: string; changed_at: number; reason: string | null }>> {
    return this.sql.all(
      'SELECT version, content, changed_at, reason FROM memory_versions WHERE memory_id = ? ORDER BY version DESC',
      [memoryId],
    );
  }

  async deleteMemory(id: string): Promise<number> {
    const res = await this.sql.run('DELETE FROM memories WHERE id = ?', [id]);
    await this.sql.run('DELETE FROM memory_versions WHERE memory_id = ?', [id]);
    return res.changes;
  }

  /** Delete every memory a user contributed to (privacy: user-level deletion). */
  async deleteMemoriesOfUser(userId: string): Promise<number> {
    const res = await this.sql.run(
      "DELETE FROM memories WHERE user_id = ? OR (scope = 'PRIVATE_USER' AND user_id = ?)",
      [userId, userId],
    );
    return res.changes;
  }

  /** Delete a group's namespace entirely. */
  async deleteMemoriesOfGroup(groupId: string): Promise<number> {
    const res = await this.sql.run('DELETE FROM memories WHERE group_id = ?', [groupId]);
    return res.changes;
  }

  async deleteExpiredMemories(): Promise<number> {
    const res = await this.sql.run('DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= ?', [now()]);
    return res.changes;
  }

  /** Low-value cleanup used by the Dream Engine (importance+confidence below cutoff). */
  async deleteLowValueMemories(minImportance: number, minConfidence: number, olderThanTs: number): Promise<number> {
    const res = await this.sql.run(
      `DELETE FROM memories WHERE importance < ? AND confidence < ? AND last_accessed_at < ?
         AND scope != 'GLOBAL_CORE' AND verified = 0`,
      [minImportance, minConfidence, olderThanTs],
    );
    return res.changes;
  }

  async addMemoryFeedback(memoryId: string, rating: number): Promise<void> {
    await this.sql.run('INSERT INTO memory_feedback (memory_id, rating, created_at) VALUES (?, ?, ?)', [
      memoryId,
      rating,
      now(),
    ]);
  }

  // ------------------------------------------------------------------ budget
  async getBudget(date: string): Promise<BudgetRow | undefined> {
    return this.sql.get<BudgetRow>('SELECT * FROM token_budgets WHERE date = ?', [date]);
  }

  async bumpBudget(
    date: string,
    delta: { aiRequests?: number; inputTokens?: number; outputTokens?: number; embeddingRequests?: number; imageRequests?: number },
  ): Promise<void> {
    await this.sql.run(
      `INSERT INTO token_budgets (date, ai_requests, input_tokens, output_tokens, embedding_requests, image_requests, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         ai_requests = ai_requests + excluded.ai_requests,
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         embedding_requests = embedding_requests + excluded.embedding_requests,
         image_requests = image_requests + excluded.image_requests,
         updated_at = excluded.updated_at`,
      [
        date,
        delta.aiRequests ?? 0,
        delta.inputTokens ?? 0,
        delta.outputTokens ?? 0,
        delta.embeddingRequests ?? 0,
        delta.imageRequests ?? 0,
        now(),
      ],
    );
  }

  async addBudgetEvent(date: string, fromState: string, toState: string): Promise<void> {
    await this.sql.run(
      'INSERT INTO budget_events (date, from_state, to_state, created_at) VALUES (?, ?, ?, ?)',
      [date, fromState, toState, now()],
    );
  }

  async listBudgetEvents(limit = 20): Promise<Array<{ from_state: string; to_state: string; created_at: number }>> {
    return this.sql.all(
      'SELECT from_state, to_state, created_at FROM budget_events ORDER BY created_at DESC LIMIT ?',
      [limit],
    );
  }

  // ---------------------------------------------------------------- providers
  async listProviders(): Promise<ProviderSettingRow[]> {
    return this.sql.all<ProviderSettingRow>('SELECT * FROM provider_settings ORDER BY priority ASC');
  }

  async getProvider(id: string): Promise<ProviderSettingRow | undefined> {
    return this.sql.get<ProviderSettingRow>('SELECT * FROM provider_settings WHERE id = ?', [id]);
  }

  async upsertProvider(p: {
    id: string;
    enabled?: number;
    priority?: number;
    model?: string | null;
    free_eligible?: number;
    base_url?: string | null;
    capabilities?: string[];
  }): Promise<void> {
    const existing = await this.getProvider(p.id);
    const ts = now();
    if (!existing) {
      await this.sql.run(
        `INSERT INTO provider_settings (id, enabled, priority, model, free_eligible, base_url, capabilities, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          p.id,
          p.enabled ?? 1,
          p.priority ?? 100,
          p.model ?? null,
          p.free_eligible ?? 0,
          p.base_url ?? null,
          JSON.stringify(p.capabilities ?? ['chat']),
          ts,
        ],
      );
      return;
    }
    await this.sql.run(
      `UPDATE provider_settings SET enabled = COALESCE(?, enabled), priority = COALESCE(?, priority),
         model = COALESCE(?, model), free_eligible = COALESCE(?, free_eligible),
         base_url = COALESCE(?, base_url), capabilities = COALESCE(?, capabilities), updated_at = ?
       WHERE id = ?`,
      [
        p.enabled ?? null,
        p.priority ?? null,
        p.model ?? null,
        p.free_eligible ?? null,
        p.base_url ?? null,
        p.capabilities ? JSON.stringify(p.capabilities) : null,
        ts,
        p.id,
      ],
    );
  }

  async getProviderHealth(id: string): Promise<ProviderHealthRow | undefined> {
    return this.sql.get<ProviderHealthRow>('SELECT * FROM provider_health WHERE provider_id = ?', [id]);
  }

  async saveProviderHealth(h: ProviderHealthRow): Promise<void> {
    await this.sql.run(
      `INSERT INTO provider_health (provider_id, consecutive_failures, last_failure_at, last_success_at,
         circuit_open_until, last_error, avg_latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         consecutive_failures = excluded.consecutive_failures, last_failure_at = excluded.last_failure_at,
         last_success_at = excluded.last_success_at, circuit_open_until = excluded.circuit_open_until,
         last_error = excluded.last_error, avg_latency_ms = excluded.avg_latency_ms`,
      [
        h.provider_id,
        h.consecutive_failures,
        h.last_failure_at,
        h.last_success_at,
        h.circuit_open_until,
        h.last_error,
        h.avg_latency_ms,
      ],
    );
  }

  async addProviderUsage(
    providerId: string,
    date: string,
    delta: { requests?: number; inputTokens?: number; outputTokens?: number; errors?: number; latencyMs?: number },
  ): Promise<void> {
    await this.sql.run(
      `INSERT INTO provider_usage (provider_id, date, requests, input_tokens, output_tokens, errors, total_latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, date) DO UPDATE SET
         requests = requests + excluded.requests,
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         errors = errors + excluded.errors,
         total_latency_ms = total_latency_ms + excluded.total_latency_ms`,
      [
        providerId,
        date,
        delta.requests ?? 0,
        delta.inputTokens ?? 0,
        delta.outputTokens ?? 0,
        delta.errors ?? 0,
        delta.latencyMs ?? 0,
      ],
    );
  }

  async listProviderUsage(date: string): Promise<ProviderUsageRow[]> {
    return this.sql.all<ProviderUsageRow>('SELECT * FROM provider_usage WHERE date = ?', [date]);
  }

  // --------------------------------------------------------------- cooldowns
  /** Returns expiry (ms) when an active cooldown exists, else null (and prunes). */
  async getCooldown(scope: string, key: string): Promise<number | null> {
    const row = await this.sql.get<{ expires_at: number }>(
      'SELECT expires_at FROM cooldowns WHERE scope = ? AND key = ?',
      [scope, key],
    );
    if (!row) return null;
    if (row.expires_at <= now()) {
      await this.sql.run('DELETE FROM cooldowns WHERE scope = ? AND key = ?', [scope, key]);
      return null;
    }
    return row.expires_at;
  }

  async setCooldown(scope: string, key: string, expiresAt: number): Promise<void> {
    await this.sql.run(
      'INSERT INTO cooldowns (scope, key, expires_at) VALUES (?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET expires_at = excluded.expires_at',
      [scope, key, expiresAt],
    );
  }

  async clearCooldown(scope: string, key: string): Promise<void> {
    await this.sql.run('DELETE FROM cooldowns WHERE scope = ? AND key = ?', [scope, key]);
  }

  async purgeCooldowns(): Promise<number> {
    const res = await this.sql.run('DELETE FROM cooldowns WHERE expires_at <= ?', [now()]);
    return res.changes;
  }

  // ------------------------------------------------------------ rate limiting
  /** Token bucket: returns null when the bucket does not exist yet. */
  async getBucket(bucket: string): Promise<{ tokens: number; updated_at: number } | undefined> {
    return this.sql.get<{ tokens: number; updated_at: number }>(
      'SELECT tokens, updated_at FROM rate_limits WHERE bucket = ?',
      [bucket],
    );
  }

  async setBucket(bucket: string, tokens: number): Promise<void> {
    await this.sql.run(
      `INSERT INTO rate_limits (bucket, tokens, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(bucket) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at`,
      [bucket, tokens, now()],
    );
  }

  // ---------------------------------------------------------------- stickers
  async findStickerByUniqueId(uniqueId: string, groupScope: string): Promise<StickerRow | undefined> {
    return this.sql.get<StickerRow>(
      'SELECT * FROM stickers WHERE file_unique_id = ? AND group_scope = ?',
      [uniqueId, groupScope],
    );
  }

  async getSticker(id: number): Promise<StickerRow | undefined> {
    return this.sql.get<StickerRow>('SELECT * FROM stickers WHERE id = ?', [id]);
  }

  async insertSticker(s: {
    fileId: string;
    fileUniqueId: string;
    setName?: string | null;
    emoji?: string | null;
    stickerType?: string;
    category?: string;
    emotionTags?: string[];
    semanticTags?: string[];
    groupScope?: string;
    confidence?: number;
  }): Promise<number> {
    const scope = s.groupScope ?? '';
    const existing = await this.findStickerByUniqueId(s.fileUniqueId, scope);
    if (existing) {
      // Refresh the reusable Telegram file_id (it can rotate).
      await this.sql.run('UPDATE stickers SET file_id = ? WHERE id = ?', [s.fileId, existing.id]);
      return existing.id;
    }
    const res = await this.sql.run(
      `INSERT INTO stickers (file_id, file_unique_id, set_name, emoji, sticker_type, category,
         emotion_tags, semantic_tags, usage_count, last_used_at, group_scope, feedback_score, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, 0, ?, ?)`,
      [
        s.fileId,
        s.fileUniqueId,
        s.setName ?? null,
        s.emoji ?? null,
        s.stickerType ?? 'static',
        s.category ?? 'RANDOM',
        JSON.stringify(s.emotionTags ?? []),
        JSON.stringify(s.semanticTags ?? []),
        scope,
        s.confidence ?? 0.5,
        now(),
      ],
    );
    if (res.changes > 0) {
      const row = await this.sql.get<{ id: number }>(
        'SELECT id FROM stickers WHERE file_unique_id = ? AND group_scope = ?',
        [s.fileUniqueId, scope],
      );
      return row?.id ?? 0;
    }
    return 0;
  }

  async listStickers(filter: { groupScope?: string; category?: string; limit?: number } = {}): Promise<StickerRow[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.groupScope !== undefined) {
      where.push('group_scope = ?');
      params.push(filter.groupScope);
    }
    if (filter.category) {
      where.push('category = ?');
      params.push(filter.category);
    }
    return this.sql.all<StickerRow>(
      'SELECT * FROM stickers' +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ' ORDER BY usage_count DESC, created_at DESC LIMIT ?',
      [...params, filter.limit ?? 100],
    );
  }

  async deleteSticker(id: number): Promise<void> {
    await this.sql.run('DELETE FROM stickers WHERE id = ?', [id]);
  }

  async updateStickerCategory(id: number, category: string): Promise<void> {
    await this.sql.run('UPDATE stickers SET category = ? WHERE id = ?', [category, id]);
  }

  async recordStickerUse(stickerId: number, groupId: string, at = now()): Promise<void> {
    await this.sql.run('UPDATE stickers SET usage_count = usage_count + 1, last_used_at = ? WHERE id = ?', [at, stickerId]);
    await this.sql.run('INSERT INTO sticker_usage (sticker_id, group_id, used_at) VALUES (?, ?, ?)', [
      stickerId,
      groupId,
      at,
    ]);
    // Keep the usage log bounded.
    await this.sql.run(
      `DELETE FROM sticker_usage WHERE group_id = ? AND id NOT IN (
         SELECT id FROM sticker_usage WHERE group_id = ? ORDER BY used_at DESC LIMIT 50
       )`,
      [groupId, groupId],
    );
  }

  /** Recently used sticker ids in a group (for anti-repetition), unique. */
  async recentStickerIds(groupId: string, limit = 5): Promise<number[]> {
    const rows = await this.sql.all<{ sticker_id: number }>(
      'SELECT sticker_id FROM sticker_usage WHERE group_id = ? ORDER BY used_at DESC LIMIT ?',
      [groupId, Math.max(limit * 3, 15)],
    );
    const seen = new Set<number>();
    const out: number[] = [];
    for (const r of rows) {
      if (seen.has(r.sticker_id)) continue;
      seen.add(r.sticker_id);
      out.push(r.sticker_id);
      if (out.length >= limit) break;
    }
    return out;
  }

  // -------------------------------------------------------------------- jobs
  /**
   * Idempotent job lease: true when the caller acquired the job.
   * A job already leased (lease_until > now) is skipped.
   */
  async acquireJob(name: string, leaseUntil: number): Promise<boolean> {
    await this.sql.run(
      'INSERT INTO scheduled_jobs (name, last_run_at, lease_until, run_count) VALUES (?, NULL, NULL, 0) ON CONFLICT DO NOTHING',
      [name],
    );
    const res = await this.sql.run(
      `UPDATE scheduled_jobs
       SET lease_until = ?, last_run_at = ?, run_count = run_count + 1
       WHERE name = ? AND (lease_until IS NULL OR lease_until <= ?)`,
      [leaseUntil, now(), name, now()],
    );
    return res.changes > 0;
  }

  async completeJob(name: string, status: string, checkpoint?: unknown): Promise<void> {
    await this.sql.run(
      'UPDATE scheduled_jobs SET last_status = ?, checkpoint = ?, lease_until = NULL WHERE name = ?',
      [status, checkpoint !== undefined ? JSON.stringify(checkpoint) : null, name],
    );
  }

  async getJob(name: string): Promise<JobRow | undefined> {
    return this.sql.get<JobRow>('SELECT * FROM scheduled_jobs WHERE name = ?', [name]);
  }

  // ------------------------------------------------------------------- audit
  async addAudit(entry: {
    actorId?: string | null;
    actorKind?: string;
    action: string;
    target?: string | null;
    detail?: string | null;
  }): Promise<void> {
    await this.sql.run(
      'INSERT INTO audit_logs (actor_id, actor_kind, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [entry.actorId ?? null, entry.actorKind ?? 'system', entry.action, entry.target ?? null, entry.detail ?? null, now()],
    );
  }

  async listAudit(limit = 50): Promise<AuditRow[]> {
    return this.sql.all<AuditRow>('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?', [limit]);
  }

  // ------------------------------------------------------------------- games
  async getGameSession(groupId: string): Promise<
    | { id: number; kind: string; state: string; score: string; expires_at: number; host_user_id: string | null }
    | undefined
  > {
    return this.sql.get(
      'SELECT id, kind, state, score, expires_at, host_user_id FROM game_sessions WHERE group_id = ? ORDER BY created_at DESC LIMIT 1',
      [groupId],
    );
  }

  async upsertGameSession(input: {
    groupId: string;
    kind: string;
    state: string;
    score: string;
    hostUserId?: string | null;
    expiresInMs: number;
  }): Promise<void> {
    const ts = now();
    await this.sql.run(
      `INSERT INTO game_sessions (group_id, kind, state, score, created_at, updated_at, expires_at, host_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET kind = excluded.kind, state = excluded.state,
         score = excluded.score, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
      [input.groupId, input.kind, input.state, input.score, ts, ts, ts + input.expiresInMs, input.hostUserId ?? null],
    );
  }

  async closeGameSession(groupId: string): Promise<void> {
    await this.sql.run('DELETE FROM game_sessions WHERE group_id = ?', [groupId]);
  }

  async addGameScore(groupId: string, userId: string, game: string, delta: number): Promise<void> {
    await this.sql.run(
      `INSERT INTO game_scores (group_id, user_id, game, score, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(group_id, user_id, game) DO UPDATE SET score = score + excluded.score, updated_at = excluded.updated_at`,
      [groupId, userId, game, delta, now()],
    );
  }

  async getGameScores(groupId: string, game: string): Promise<Array<{ user_id: string; score: number }>> {
    return this.sql.all(
      'SELECT user_id, score FROM game_scores WHERE group_id = ? AND game = ? ORDER BY score DESC LIMIT 20',
      [groupId, game],
    );
  }

  // ------------------------------------------------------------- vocabulary
  async upsertVocabulary(groupId: string, term: string, at = now()): Promise<void> {
    await this.sql.run(
      `INSERT INTO vocabulary (group_id, term, count, last_seen) VALUES (?, ?, 1, ?)
       ON CONFLICT(group_id, term) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen`,
      [groupId, term, at],
    );
  }

  async topVocabulary(groupId: string, limit = 30): Promise<Array<{ term: string; count: number }>> {
    return this.sql.all(
      'SELECT term, count FROM vocabulary WHERE group_id = ? ORDER BY count DESC LIMIT ?',
      [groupId, limit],
    );
  }

  // ---------------------------------------------------------- inside jokes
  async addInsideJoke(groupId: string, text: string, references: string[], score: number): Promise<void> {
    const ts = now();
    await this.sql.run(
      'INSERT INTO inside_jokes (group_id, text, refs, score, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
      [groupId, text, JSON.stringify(references), score, ts, ts],
    );
  }

  async listInsideJokes(groupId: string, limit = 10): Promise<Array<{ id: number; text: string; score: number }>> {
    return this.sql.all(
      'SELECT id, text, score FROM inside_jokes WHERE group_id = ? ORDER BY score DESC LIMIT ?',
      [groupId, limit],
    );
  }

  // ------------------------------------------------------------ deletion jobs
  async addDeletionJob(kind: string, targetId: string): Promise<void> {
    await this.sql.run('INSERT INTO deletion_jobs (kind, target_id, status, created_at) VALUES (?, ?, ?, ?)', [
      kind,
      targetId,
      'pending',
      now(),
    ]);
  }

  async listDeletionJobs(status: string, limit = 20): Promise<Array<{ id: number; kind: string; target_id: string }>> {
    return this.sql.all('SELECT id, kind, target_id FROM deletion_jobs WHERE status = ? ORDER BY created_at LIMIT ?', [
      status,
      limit,
    ]);
  }

  async completeDeletionJob(id: number): Promise<void> {
    await this.sql.run('UPDATE deletion_jobs SET status = ?, completed_at = ? WHERE id = ?', ['done', now(), id]);
  }

  // ------------------------------------------------------------------ stats
  async getOverviewStats(today: string): Promise<{
    groups: number;
    messages: number;
    memories: number;
    stickers: number;
    aiRequestsToday: number;
    inputTokensToday: number;
    outputTokensToday: number;
    failedOperations: number;
    duplicates: number;
  }> {
    const one = async (sql: string, params: unknown[] = []): Promise<number> => {
      const row = await this.sql.get<{ n: number }>(sql, params);
      return row?.n ?? 0;
    };
    const [groups, messages, memories, stickers, aiRequestsToday, inputTokensToday, outputTokensToday, failed] =
      await Promise.all([
        one('SELECT COUNT(*) AS n FROM groups'),
        one('SELECT COUNT(*) AS n FROM messages_recent'),
        one('SELECT COUNT(*) AS n FROM memories'),
        one('SELECT COUNT(*) AS n FROM stickers'),
        one('SELECT COALESCE(ai_requests, 0) AS n FROM token_budgets WHERE date = ?', [today]),
        one('SELECT COALESCE(input_tokens, 0) AS n FROM token_budgets WHERE date = ?', [today]),
        one('SELECT COALESCE(output_tokens, 0) AS n FROM token_budgets WHERE date = ?', [today]),
        one('SELECT COALESCE(SUM(errors), 0) AS n FROM provider_usage WHERE date = ?', [today]),
      ]);
    return {
      groups,
      messages,
      memories,
      stickers,
      aiRequestsToday,
      inputTokensToday,
      outputTokensToday,
      failedOperations: failed,
      duplicates: 0,
    };
  }
}
