// ============================================================================
// Memory importance scoring + hybrid retrieval & ranking.
// Formula (weights renormalized when semantic search is unavailable):
//   score = semantic*0.35 + keyword*0.20 + importance*0.20 + recency*0.15
//           + interaction*0.10
// ============================================================================

import type { AppDb, MemoryVisibility } from '../database/repo';
import type { MemoryRow } from '../database/types';
import { tokenize } from '../utils/persian';
import { now } from '../utils/time';

export interface RankingWeights {
  semantic: number;
  keyword: number;
  importance: number;
  recency: number;
  interaction: number;
}

export const DEFAULT_WEIGHTS: RankingWeights = {
  semantic: 0.35,
  keyword: 0.2,
  importance: 0.2,
  recency: 0.15,
  interaction: 0.1,
};

/** Half-life for recency decay (7 days). */
export const RECENCY_HALF_LIFE_MS = 7 * 24 * 3600_000;

/** Optional semantic index (Vectorize when enabled; null-object otherwise). */
export interface SemanticIndex {
  upsert(id: string, text: string): Promise<void>;
  query(text: string, k: number): Promise<Array<{ id: string; score: number }>>;
  delete(id: string): Promise<void>;
}

export class NullSemanticIndex implements SemanticIndex {
  async upsert(): Promise<void> {}
  async query(): Promise<Array<{ id: string; score: number }>> {
    return [];
  }
  async delete(): Promise<void> {}
}

export interface RetrievedMemory {
  row: MemoryRow;
  score: number;
  parts: { semantic: number; keyword: number; importance: number; recency: number; interaction: number };
}

/** Fraction of query tokens present in the memory's normalized content. */
export function keywordRelevance(row: MemoryRow, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const haystack = row.normalized;
  let hits = 0;
  for (const t of queryTokens) {
    if (haystack.includes(t)) hits++;
  }
  return hits / queryTokens.length;
}

export function recencyScore(createdAt: number, ts = now()): number {
  const age = Math.max(0, ts - createdAt);
  return Math.pow(0.5, age / RECENCY_HALF_LIFE_MS);
}

export function interactionScore(row: MemoryRow): number {
  const usage = Math.min(1, row.access_count / 5);
  const verified = row.verified ? 0.2 : 0;
  return Math.min(1, usage + verified);
}

export interface RetrieveOptions {
  query?: string;
  limit?: number;
  semantic?: SemanticIndex;
  weights?: RankingWeights;
  now?: number;
  /** Mark retrieved memories as accessed (default true). */
  touch?: boolean;
}

/**
 * Hybrid retrieval: keyword + recency candidates from D1, ranked with
 * redistributed weights when semantic search is unavailable.
 */
export async function retrieveMemories(
  db: AppDb,
  visibility: MemoryVisibility,
  opts: RetrieveOptions = {},
): Promise<RetrievedMemory[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 20));
  const ts = opts.now ?? now();
  const w = { ...DEFAULT_WEIGHTS, ...(opts.weights ?? {}) };
  const query = (opts.query ?? '').trim();
  const tokens = query ? tokenize(query, 16) : [];

  // Candidate generation (union of keyword matches and important recent rows).
  const candidateMap = new Map<string, MemoryRow>();
  if (tokens.length > 0) {
    for (const row of await db.searchMemoriesByKeywords(visibility, tokens, 80)) {
      candidateMap.set(row.id, row);
    }
  }
  for (const row of await db.listMemoryCandidates(visibility, 200)) {
    if (!candidateMap.has(row.id)) candidateMap.set(row.id, row);
  }

  // Semantic pass (optional).
  const semanticHits = new Map<string, number>();
  if (opts.semantic && query) {
    try {
      for (const hit of await opts.semantic.query(query, limit * 4)) {
        semanticHits.set(hit.id, Math.max(0, Math.min(1, hit.score)));
      }
      for (const [id, score] of semanticHits) {
        if (!candidateMap.has(id)) {
          const row = await db.getMemory(id);
          if (row) candidateMap.set(row.id, row);
        }
        void score;
      }
    } catch {
      // Semantic unavailable → weights are redistributed below.
    }
  }

  const semanticAvailable = semanticHits.size > 0;
  const effWeights: RankingWeights = { ...w };
  if (!semanticAvailable) {
    const total = w.keyword + w.importance + w.recency + w.interaction;
    if (total > 0) {
      const scale = 1 / total;
      effWeights.keyword = w.keyword * scale;
      effWeights.importance = w.importance * scale;
      effWeights.recency = w.recency * scale;
      effWeights.interaction = w.interaction * scale;
      effWeights.semantic = 0;
    }
  }

  const scored: RetrievedMemory[] = [];
  for (const row of candidateMap.values()) {
    const parts = {
      semantic: semanticAvailable ? (semanticHits.get(row.id) ?? 0) : 0,
      keyword: keywordRelevance(row, tokens),
      importance: Math.max(0, Math.min(1, row.importance)),
      recency: recencyScore(row.created_at, ts),
      interaction: interactionScore(row),
    };
    const score =
      parts.semantic * effWeights.semantic +
      parts.keyword * effWeights.keyword +
      parts.importance * effWeights.importance +
      parts.recency * effWeights.recency +
      parts.interaction * effWeights.interaction;
    scored.push({ row, score, parts });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);

  if (opts.touch !== false) {
    for (const item of top) {
      if (item.score > 0.05) await db.touchMemory(item.row.id, ts);
    }
  }
  return top;
}

// ----------------------------------------------------------- importance model

export interface ImportanceInput {
  explicitRemember: boolean;
  repetitionCount: number; // how many times this fact appeared
  novelty: number; // 0..1 — how new vs existing memories
  groupRelevance: number; // 0..1
  emotionalRelevance: number; // 0..1
  privacyEligible: boolean;
  confidence: number; // 0..1
}

/** 0..1 importance score for a candidate memory. */
export function scoreImportance(input: ImportanceInput): number {
  if (!input.privacyEligible) return 0;
  let score = 0.15;
  if (input.explicitRemember) score += 0.4;
  score += Math.min(0.15, input.repetitionCount * 0.05);
  score += input.novelty * 0.1;
  score += input.groupRelevance * 0.1;
  score += input.emotionalRelevance * 0.1;
  score *= 0.5 + input.confidence * 0.5;
  return Math.max(0, Math.min(1, score));
}

/** Gate: store only when important enough AND privacy-eligible. */
export function shouldStore(importance: number, privacyEligible: boolean, minImportance = 0.35): boolean {
  return privacyEligible && importance >= minImportance;
}
