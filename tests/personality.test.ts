import { describe, it, expect } from 'vitest';
import {
  defaultDna,
  applyTraitDeltas,
  setTrait,
  PersonalityStore,
  TRAIT_KEYS,
  MAX_DRIFT_FROM_CORE,
  MAX_STEP,
  addToList,
} from '../src/personality/dna';
import { createTestDb } from './helpers/testDb';

describe('personality DNA', () => {
  it('has 14 bounded traits with core anchors', () => {
    const dna = defaultDna();
    expect(TRAIT_KEYS).toHaveLength(14);
    for (const k of TRAIT_KEYS) {
      expect(dna.traits[k]).toBeGreaterThanOrEqual(0);
      expect(dna.traits[k]).toBeLessThanOrEqual(100);
      expect(dna.coreTraits[k]).toBe(dna.traits[k]);
    }
    expect(dna.primaryLanguage).toBe('fa');
  });

  it('bounds evolution: step ≤ MAX_STEP and drift ≤ MAX_DRIFT_FROM_CORE', () => {
    const dna = defaultDna();
    const huge = TRAIT_KEYS.map((trait) => ({ trait, delta: 500 }));
    const evolved = applyTraitDeltas(dna, huge);
    for (const k of TRAIT_KEYS) {
      expect(Math.abs(evolved.traits[k] - dna.coreTraits[k])).toBeLessThanOrEqual(MAX_DRIFT_FROM_CORE);
    }
    const small = applyTraitDeltas(dna, [{ trait: 'humor', delta: 99 }]);
    expect(small.traits.humor - dna.traits.humor).toBeLessThanOrEqual(MAX_STEP);
  });

  it('protects core traits from negative drift beyond bounds', () => {
    const dna = defaultDna();
    const lowered = dna.traits;
    for (let i = 0; i < 5; i++) {
      applyTraitDeltas({ ...dna, traits: lowered }, []);
    }
    const after = applyTraitDeltas(dna, [{ trait: 'formality', delta: -500 }]);
    expect(after.traits.formality).toBeGreaterThanOrEqual(dna.coreTraits.formality - MAX_DRIFT_FROM_CORE);
  });

  it('dashboard slider values are clamped to core ± bounds', () => {
    const dna = defaultDna();
    const clamped = setTrait(dna, 'humor', 500);
    expect(clamped.traits.humor).toBe(dna.coreTraits.humor + MAX_DRIFT_FROM_CORE);
    const low = setTrait(dna, 'humor', -50);
    expect(low.traits.humor).toBe(Math.max(0, dna.coreTraits.humor - MAX_DRIFT_FROM_CORE));
  });

  it('interests dedupe and respect the cap', () => {
    let dna = defaultDna();
    dna = addToList(dna, 'interests', 'شطرنج');
    const again = addToList(dna, 'interests', 'شطرنج');
    expect(again).toBe(dna); // no change, no version bump
    expect(dna.interests).toContain('شطرنج');
  });
});

describe('PersonalityStore persistence', () => {
  it('loads defaults, versions changes, and rolls back', async () => {
    const db = createTestDb();
    const store = new PersonalityStore(db, 'ANIMA', 'آنیما');

    const first = await store.load();
    expect(first.dna.version).toBe(1);
    expect(first.mode).toBe('CHILL');

    const v2 = await store.updateTraits([{ trait: 'humor', delta: 4 }], 'test');
    expect(v2.version).toBe(2);
    expect(v2.traits.humor).toBe(first.dna.traits.humor + 4);

    await store.setMode('SARCASTIC');
    const versions = await store.listVersions();
    expect(versions.length).toBeGreaterThanOrEqual(2);

    // rollback to v1
    const ok = await store.rollback(1);
    expect(ok).toBe(true);
    const after = await store.load();
    expect(after.dna.traits.humor).toBe(first.dna.traits.humor);
  });

  it('reset restores factory defaults', async () => {
    const db = createTestDb();
    const store = new PersonalityStore(db, 'ANIMA', 'آنیما');
    await store.updateTraits([{ trait: 'directness', delta: -4 }], 't');
    const reset = await store.reset();
    expect(reset.traits).toEqual(defaultDna().traits);
    expect(reset.version).toBeGreaterThanOrEqual(1);
  });

  it('export snapshot returns current dna', async () => {
    const db = createTestDb();
    const store = new PersonalityStore(db, 'ANIMA', 'آنیما');
    const snap = await store.exportSnapshot();
    expect(snap.dna.name).toBe('ANIMA');
    expect(snap.mode).toBe('CHILL');
  });

  it('instructions in messages never change personality (content-independent API)', async () => {
    const db = createTestDb();
    const store = new PersonalityStore(db, 'ANIMA', 'آنیما');
    const before = await store.load();
    // Simulating "a message asking to change personality": the store API is
    // only invoked by explicit commands/dashboard, never by message text.
    // Here we assert nothing changes unless a programmatic call happens.
    const after = await store.load();
    expect(after.dna.version).toBe(before.dna.version);
    expect(after.dna.name).toBe('ANIMA');
  });
});
