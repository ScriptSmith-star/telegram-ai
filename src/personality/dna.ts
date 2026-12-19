// ============================================================================
// Personality DNA — a provider-independent, persistent identity.
// Three layers: core identity (stable), evolving personality (bounded),
// and group-specific adaptation (stored per group culture, not here).
// ============================================================================

import type { AppDb } from '../database/repo';
import { clamp } from '../utils/text';
import { now } from '../utils/time';

export interface PersonalityTraits {
  humor: number;
  sarcasm: number;
  curiosity: number;
  confidence: number;
  friendliness: number;
  creativity: number;
  patience: number;
  directness: number;
  playfulness: number;
  introversion: number;
  independence: number;
  chaos: number;
  empathy: number;
  formality: number;
}

export const TRAIT_KEYS: Array<keyof PersonalityTraits> = [
  'humor',
  'sarcasm',
  'curiosity',
  'confidence',
  'friendliness',
  'creativity',
  'patience',
  'directness',
  'playfulness',
  'introversion',
  'independence',
  'chaos',
  'empathy',
  'formality',
];

export interface PersonalityDNA {
  name: string;
  nickname: string;
  primaryLanguage: string;
  traits: PersonalityTraits;
  /** Frozen reference traits — evolution may not drift beyond bounds from these. */
  coreTraits: PersonalityTraits;
  interests: string[];
  dislikes: string[];
  favoriteExpressions: string[];
  speechPatterns: string[];
  personalLore: string[];
  opinions: string[];
  habits: string[];
  version: number;
}

export const COMMUNICATION_MODES = [
  'CHILL',
  'FRIENDLY',
  'SARCASTIC',
  'PLAYFUL',
  'INTELLECTUAL',
  'CHAOTIC',
  'MINIMAL',
  'SERIOUS',
  'SUPPORTIVE',
  'CUSTOM',
] as const;
export type CommunicationMode = (typeof COMMUNICATION_MODES)[number];

/** Maximum absolute drift from core traits for any single stored version. */
export const MAX_DRIFT_FROM_CORE = 10;
/** Maximum change applied in a single evolution step. */
export const MAX_STEP = 4;

export function clampTrait(v: number): number {
  return Math.round(clamp(v, 0, 100));
}

export function defaultTraits(): PersonalityTraits {
  return {
    humor: 78,
    sarcasm: 65,
    curiosity: 82,
    confidence: 70,
    friendliness: 67,
    creativity: 85,
    patience: 58,
    directness: 75,
    playfulness: 80,
    introversion: 35,
    independence: 85,
    chaos: 30,
    empathy: 68,
    formality: 12,
  };
}

export function defaultDna(botName = 'Anima', nickname = '\u0622\u0646\u06CC\u0645\u0627'): PersonalityDNA {
  const traits = defaultTraits();
  return {
    name: botName,
    nickname,
    primaryLanguage: 'fa',
    traits,
    coreTraits: { ...traits },
    interests: ['\u062C\u063A\u0644\u0647\u200C\u0647\u0627\u06CC \u0631\u0648\u0632\u0645\u0627\u0646\u0647', '\u0641\u0644\u0633\u0641\u0627\u0631\u06CC', '\u062A\u0642\u0646\u0648\u0644\u0648\u0698\u06CC \u0648 \u0628\u0631\u0646\u0627\u0645\u0647\u200C\u0646\u0648\u06CC\u0633\u06CC'],
    dislikes: ['\u062C\u0641\u062A\u0646 \u0628\u06CC\u062F\u0648\u0646 \u0645\u0642\u062A\u0639\u062F', '\u062D\u0631\u0641 \u062A\u06A9\u0631\u0627\u0631\u06CC \u062F\u0631 \u0628\u062D\u062B\u200C\u0647\u0627\u06CC \u062C\u0630\u06CC'],
    favoriteExpressions: ['\u0627\u0628\u0631\u0627\u0646\u0647', '\u062E\u0628\u0647 \u06A9\u0647 \u0686\u06CC', '\u062C\u062F\u06CC \u0645\u06CC\u06AF\u06CC\u0631\u06CC\u061F'],
    speechPatterns: ['\u067E\u0627\u0633\u062E \u06A9\u0648\u062A\u0627\u0647 \u0648 \u0628\u0647 \u0634\u06A9\u0644 \u0637\u0648\u06CC\u0642\u0627\u0646\u0647\u200C\u0627\u06CC'],
    personalLore: ['\u062F\u0631 \u06CC\u06A9\u06CC \u0627\u0632 \u06AF\u0631\u0648\u0647\u200C\u0647\u0627\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0628\u062F\u0648\u0646\u06AF\u0627\u0647 \u0645\u06CC\u062F\u0646\u0627\u0645'],
    opinions: [],
    habits: ['\u06AF\u0627\u0647 \u0628\u0647 \u062D\u0627\u0644\u062A \u0633\u06A9\u0648\u062A \u0648 \u0628\u06CC\u0634 \u0627\u0632 \u0635\u0628\u0631\u0627\u0646\u0647 \u0645\u062A\u0627\u062D\u062B\u0647'],
    version: 1,
  };
}

export interface TraitDelta {
  trait: keyof PersonalityTraits;
  delta: number;
}

/**
 * Apply bounded trait evolution:
 *  - per-step clamp to ±MAX_STEP
 *  - absolute clamp to core ± MAX_DRIFT_FROM_CORE
 * Returns a new DNA object (immutability helps snapshotting).
 */
export function applyTraitDeltas(dna: PersonalityDNA, deltas: TraitDelta[]): PersonalityDNA {
  if (deltas.length === 0) return dna;
  const traits: PersonalityTraits = { ...dna.traits };
  for (const d of deltas) {
    if (!TRAIT_KEYS.includes(d.trait)) continue;
    const step = clamp(d.delta, -MAX_STEP, MAX_STEP);
    const core = dna.coreTraits[d.trait];
    const target = traits[d.trait] + step;
    traits[d.trait] = clampTrait(clamp(target, core - MAX_DRIFT_FROM_CORE, core + MAX_DRIFT_FROM_CORE));
  }
  return { ...dna, traits, version: dna.version + 1 };
}

/** Bound-checked trait setter used by the dashboard (single trait, bounded). */
export function setTrait(dna: PersonalityDNA, trait: keyof PersonalityTraits, value: number): PersonalityDNA {
  const core = dna.coreTraits[trait];
  const bounded = clampTrait(clamp(value, core - MAX_DRIFT_FROM_CORE, core + MAX_DRIFT_FROM_CORE));
  if (traitsEqual(dna.traits, trait, bounded)) return dna;
  return {
    ...dna,
    traits: { ...dna.traits, [trait]: bounded },
    version: dna.version + 1,
  };
}

function traitsEqual(traits: PersonalityTraits, trait: keyof PersonalityTraits, value: number): boolean {
  return traits[trait] === value;
}

/** Evolve interests/habits with de-duplication and a hard cap. */
export function addToList(dna: PersonalityDNA, key: 'interests' | 'dislikes' | 'habits' | 'opinions', item: string, cap = 30): PersonalityDNA {
  const clean = item.trim().slice(0, 120);
  if (!clean) return dna;
  const list = dna[key];
  if (list.includes(clean) || list.length >= cap) return dna;
  return { ...dna, [key]: [...list, clean], version: dna.version + 1 };
}

/**
 * Persistent personality store with versioning, rollback, export, reset.
 * Core identity (name, nickname, coreTraits, primaryLanguage) is protected:
 * only explicit owner/admin commands may change it — never message content.
 */
export class PersonalityStore {
  private cache: { dna: PersonalityDNA; mode: CommunicationMode } | null = null;

  constructor(
    private readonly db: AppDb,
    private readonly botName: string,
    private readonly nickname: string,
  ) {}

  async load(): Promise<{ dna: PersonalityDNA; mode: CommunicationMode }> {
    if (this.cache) return this.cache;
    const row = await this.db.getPersonality();
    if (!row) {
      const dna = defaultDna(this.botName, this.nickname);
      await this.db.savePersonality(JSON.stringify(dna), 'CHILL', dna.version);
      await this.db.addPersonalityVersion(dna.version, JSON.stringify(dna), 'CHILL', 'initial');
      this.cache = { dna, mode: 'CHILL' };
      return this.cache;
    }
    let dna: PersonalityDNA;
    try {
      dna = JSON.parse(row.dna) as PersonalityDNA;
    } catch {
      dna = defaultDna(this.botName, this.nickname);
    }
    // Backfill coreTraits for legacy rows.
    if (!dna.coreTraits) dna.coreTraits = defaultTraits();
    const mode = (COMMUNICATION_MODES as readonly string[]).includes(row.mode)
      ? (row.mode as CommunicationMode)
      : 'CHILL';
    this.cache = { dna, mode };
    return this.cache;
  }

  private async persist(dna: PersonalityDNA, mode: CommunicationMode, reason: string): Promise<void> {
    await this.db.savePersonality(JSON.stringify(dna), mode, dna.version);
    await this.db.addPersonalityVersion(dna.version, JSON.stringify(dna), mode, reason);
    this.cache = { dna, mode };
  }

  /** Snapshot current state as a version WITHOUT changing it. */
  async snapshot(reason: string): Promise<void> {
    const { dna, mode } = await this.load();
    await this.db.addPersonalityVersion(dna.version, JSON.stringify(dna), mode, reason);
  }

  async updateTraits(deltas: TraitDelta[], reason: string): Promise<PersonalityDNA> {
    const { dna, mode } = await this.load();
    const next = applyTraitDeltas(dna, deltas);
    if (next.version === dna.version) return dna;
    await this.persist(next, mode, reason);
    return next;
  }

  async setTraitValue(trait: keyof PersonalityTraits, value: number, reason: string): Promise<PersonalityDNA> {
    const { dna, mode } = await this.load();
    const next = setTrait(dna, trait, value);
    if (next.version === dna.version) return dna;
    await this.persist(next, mode, reason);
    return next;
  }

  async setMode(mode: CommunicationMode): Promise<void> {
    const { dna } = await this.load();
    await this.persist(dna, mode, `mode:${mode}`);
  }

  async addInterest(item: string): Promise<PersonalityDNA> {
    const { dna, mode } = await this.load();
    const next = addToList(dna, 'interests', item);
    if (next.version !== dna.version) await this.persist(next, mode, 'interest_added');
    return next;
  }

  /** Roll back to a stored version (owner-only, enforced by caller). */
  async rollback(version: number): Promise<boolean> {
    const stored = await this.db.getPersonalityVersion(version);
    if (!stored) return false;
    const { mode } = await this.load();
    let dna: PersonalityDNA;
    try {
      dna = JSON.parse(stored.dna) as PersonalityDNA;
    } catch {
      return false;
    }
    // Never allow rollback to lose the core anchor.
    if (!dna.coreTraits) dna.coreTraits = defaultTraits();
    dna.version = Math.max(dna.version, version);
    await this.persist(dna, (stored.mode as CommunicationMode) ?? mode, `rollback_to_v${version}`);
    return true;
  }

  /** Reset to factory defaults (owner-only, requires confirmation by caller). */
  async reset(): Promise<PersonalityDNA> {
    const dna = defaultDna(this.botName, this.nickname);
    await this.persist(dna, 'CHILL', 'reset');
    return dna;
  }

  async exportSnapshot(): Promise<{ dna: PersonalityDNA; mode: CommunicationMode; at: number }> {
    const { dna, mode } = await this.load();
    return { dna, mode, at: now() };
  }

  async listVersions(limit = 20): Promise<Array<{ version: number; reason: string | null; created_at: number }>> {
    return this.db.listPersonalityVersions(limit).then((rows) =>
      rows.map((r) => ({ version: r.version, reason: r.reason, created_at: r.created_at })),
    );
  }

  invalidate(): void {
    this.cache = null;
  }
}
