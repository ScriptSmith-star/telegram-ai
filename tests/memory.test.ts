import { describe, it, expect } from 'vitest';
import { createTestDb } from './helpers/testDb';
import { retrieveMemories, scoreImportance, shouldStore, keywordRelevance } from '../src/memory/retrieval';
import { buildVisibilityForUser, scopeFor, isPrivacyEligible, sanitizeForStorage } from '../src/memory/privacy';
import { testConfig } from './helpers/testDb';
import { newId } from '../src/utils/text';
import { now } from '../src/utils/time';

describe('memory storage & retrieval (real SQL)', () => {
  it('stores and retrieves a memory with hybrid ranking', async () => {
    const db = createTestDb();
    await db.insertMemory({
      id: newId('m'),
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'دیروز رفتیم کوه کلاردشت',
      importance: 0.8,
      at: now() - 1000,
    });
    await db.insertMemory({
      id: newId('m'),
      scope: 'GROUP',
      groupId: 'g1',
      type: 'semantic',
      content: 'علی عاشق فوتبال است',
      importance: 0.4,
      at: now() - 5000,
    });

    const hits = await retrieveMemories(db, { groupIds: ['g1'] }, { query: 'کوه کلاردشت', limit: 5, touch: false });
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]!.row.content).toContain('کلاردشت');
    expect(hits[0]!.score).toBeGreaterThan(0);
  });

  it('isolates memories between groups', async () => {
    const db = createTestDb();
    await db.insertMemory({
      id: 'secret-a',
      scope: 'GROUP',
      groupId: 'group-a',
      type: 'episodic',
      content: 'موضوع مخفی گروه الف',
      importance: 0.9,
    });

    const visibleToB = await db.listMemoryCandidates({ groupIds: ['group-b'] });
    expect(visibleToB.find((m) => m.id === 'secret-a')).toBeUndefined();

    const visibleToA = await db.listMemoryCandidates({ groupIds: ['group-a'] });
    expect(visibleToA.find((m) => m.id === 'secret-a')).toBeDefined();
  });

  it('keeps private-chat memories out of group retrieval and vice versa', async () => {
    const db = createTestDb();
    await db.insertMemory({
      id: 'priv-1',
      scope: 'PRIVATE_USER',
      userId: 'u1',
      type: 'long_term',
      content: 'من راز خصوصی دارم',
      importance: 0.9,
    });
    await db.insertMemory({
      id: 'grp-1',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'خاطره گروهی',
      importance: 0.9,
    });

    // private chat of u1: sees own private + global, NOT group memories
    const privVis = { groupIds: [], userId: 'u1' };
    const privRows = await db.listMemoryCandidates(privVis);
    expect(privRows.find((m) => m.id === 'priv-1')).toBeDefined();
    expect(privRows.find((m) => m.id === 'grp-1')).toBeUndefined();

    // group chat: sees group + global, NOT anyone's private memories
    const grpRows = await db.listMemoryCandidates({ groupIds: ['g1'] });
    expect(grpRows.find((m) => m.id === 'grp-1')).toBeDefined();
    expect(grpRows.find((m) => m.id === 'priv-1')).toBeUndefined();
  });

  it('excludes opted-out users from personalized visibility', async () => {
    const config = testConfig({ ENABLE_PERSONAL_MEMORY: 'true' });
    const optedOut = buildVisibilityForUser({
      config,
      chatId: 'g1',
      isPrivateChat: false,
      userAllowsPersonalMemory: false,
      groupConsent: true,
      userId: 'u1',
    });
    expect(optedOut.userId).toBeNull();

    const optedIn = buildVisibilityForUser({
      config,
      chatId: 'g1',
      isPrivateChat: false,
      userAllowsPersonalMemory: true,
      groupConsent: true,
      userId: 'u1',
    });
    expect(optedIn.userId).toBe('u1');
  });

  it('scopeFor requires consent for group learning', () => {
    const config = testConfig({ ENABLE_PERSONAL_MEMORY: 'true' });
    expect(
      scopeFor({
        config,
        chatId: 'g1',
        isPrivateChat: false,
        userAllowsPersonalMemory: true,
        groupConsent: false,
        userId: 'u1',
      }),
    ).toBeNull();
    expect(
      scopeFor({
        config,
        chatId: 'g1',
        isPrivateChat: false,
        userAllowsPersonalMemory: true,
        groupConsent: true,
        userId: 'u1',
      }),
    ).toBe('GROUP_USER');
    expect(
      scopeFor({
        config,
        chatId: null,
        isPrivateChat: true,
        userAllowsPersonalMemory: true,
        groupConsent: false,
        userId: 'u1',
      }),
    ).toBe('PRIVATE_USER');
  });

  it('deletes all memories of a user (privacy request)', async () => {
    const db = createTestDb();
    await db.insertMemory({ id: 'a', scope: 'PRIVATE_USER', userId: 'u1', type: 'long_term', content: 'x' });
    await db.insertMemory({
      id: 'b',
      scope: 'GROUP_USER',
      groupId: 'g1',
      userId: 'u1',
      type: 'social',
      content: 'y',
    });
    await db.insertMemory({ id: 'c', scope: 'GROUP', groupId: 'g1', type: 'episodic', content: 'z' });

    const deleted = await db.deleteMemoriesOfUser('u1');
    expect(deleted).toBe(2);
    expect(await db.getMemory('a')).toBeUndefined();
    expect(await db.getMemory('b')).toBeUndefined();
    expect(await db.getMemory('c')).toBeDefined(); // group memory untouched
  });

  it('deletes a whole group namespace without touching other groups', async () => {
    const db = createTestDb();
    await db.insertMemory({ id: 'g1m', scope: 'GROUP', groupId: 'g1', type: 'episodic', content: 'a' });
    await db.insertMemory({ id: 'g2m', scope: 'GROUP', groupId: 'g2', type: 'episodic', content: 'b' });
    await db.deleteMemoriesOfGroup('g1');
    expect(await db.getMemory('g1m')).toBeUndefined();
    expect(await db.getMemory('g2m')).toBeDefined();
  });

  it('correction keeps version history (no silent overwrite)', async () => {
    const db = createTestDb();
    await db.insertMemory({ id: 'm1', scope: 'GROUP', groupId: 'g1', type: 'semantic', content: 'قدیمی' });
    await db.updateMemory('m1', { content: 'جدید' }, 'correction');
    const versions = await db.listMemoryVersions('m1');
    expect(versions).toHaveLength(1);
    expect(versions[0]!.content).toBe('قدیمی');
    const current = await db.getMemory('m1');
    expect(current!.content).toBe('جدید');
    expect(current!.version).toBe(2);
  });

  it('expired memories are excluded from retrieval', async () => {
    const db = createTestDb();
    await db.insertMemory({
      id: 'old',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'episodic',
      content: 'منقضی',
      expiresAt: now() - 1000,
    });
    const rows = await db.listMemoryCandidates({ groupIds: ['g1'] });
    expect(rows.find((m) => m.id === 'old')).toBeUndefined();
    const removed = await db.deleteExpiredMemories();
    expect(removed).toBe(1);
  });

  it('keyword search normalizes Arabic characters in queries', async () => {
    const db = createTestDb();
    await db.insertMemory({ id: 'k1', scope: 'GROUP', groupId: 'g1', type: 'semantic', content: 'کتابخانه شهر' });
    // Arabic Yeh/Kaf in the query must still match Persian letters
    const hits = await db.searchMemoriesByKeywords({ groupIds: ['g1'] }, ['كتابخانه']);
    expect(hits.find((m) => m.id === 'k1')).toBeDefined();
  });

  it('keywordRelevance scores token overlap', () => {
    const row = {
      normalized: 'علی عاشق فوتبال است',
    } as never;
    expect(keywordRelevance(row as never, ['فوتبال'])).toBeCloseTo(1);
    expect(keywordRelevance(row as never, ['فوتبال', 'شنا'])).toBeCloseTo(0.5);
    expect(keywordRelevance(row as never, [])).toBe(0);
  });

  it('ranks important recent memories higher', async () => {
    const db = createTestDb();
    await db.insertMemory({
      id: 'imp',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'long_term',
      content: 'یادآوری مهم',
      importance: 0.95,
      at: now() - 1000,
    });
    await db.insertMemory({
      id: 'weak',
      scope: 'GROUP',
      groupId: 'g1',
      type: 'short_term',
      content: 'یادآوری کم‌اهمیت',
      importance: 0.1,
      at: now() - 1000,
    });
    const hits = await retrieveMemories(db, { groupIds: ['g1'] }, { query: 'یادآوری', limit: 5, touch: false });
    expect(hits[0]!.row.id).toBe('imp');
  });
});

describe('memory privacy gates', () => {
  it('rejects sensitive content before storage', () => {
    expect(isPrivacyEligible('شماره من 09121234567 است')).toBe(false);
    expect(isPrivacyEligible('ایمیلم ali@example.com هست')).toBe(false);
    expect(isPrivacyEligible('رمز عبورم 12345 است')).toBe(false);
    expect(isPrivacyEligible('فردا با هم کوه می‌رویم')).toBe(true);
  });

  it('redacts PII when storing', () => {
    const stored = sanitizeForStorage('با شماره 09121234567 تماس بگیر');
    expect(stored).not.toContain('09121234567');
    expect(stored).toContain('[PII]');
  });

  it('importance gate: sensitive data never passes', () => {
    const sensitive = scoreImportance({
      explicitRemember: true,
      repetitionCount: 5,
      novelty: 1,
      groupRelevance: 1,
      emotionalRelevance: 1,
      privacyEligible: false,
      confidence: 1,
    });
    expect(sensitive).toBe(0);
    expect(shouldStore(sensitive, false)).toBe(false);
  });

  it('explicit remember requests score high enough to store', () => {
    const imp = scoreImportance({
      explicitRemember: true,
      repetitionCount: 1,
      novelty: 0.5,
      groupRelevance: 0.5,
      emotionalRelevance: 0.2,
      privacyEligible: true,
      confidence: 0.9,
    });
    expect(imp).toBeGreaterThanOrEqual(0.35);
    expect(shouldStore(imp, true)).toBe(true);
  });
});
