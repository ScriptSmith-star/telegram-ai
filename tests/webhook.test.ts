import { describe, it, expect } from 'vitest';
import { createTestDb, testConfig } from './helpers/testDb';
import { handleWebhook, validateSecret, readUpdate, parseCallbackUpdate } from '../src/telegram/webhook';
import { parseUpdate, textMentionsBot } from '../src/telegram/events';

function makeRequest(body: unknown, secret?: string, headers: Record<string, string> = {}): Request {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request('https://example.com/telegram/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': String(new TextEncoder().encode(text).length),
      ...(secret !== undefined ? { 'x-telegram-bot-api-secret-token': secret } : {}),
      ...headers,
    },
    body: text,
  });
}

const baseUpdate = {
  update_id: 1001,
  message: {
    message_id: 10,
    date: Math.floor(Date.now() / 1000),
    chat: { id: -100123, type: 'supergroup', title: 'گروه تست' },
    from: { id: 42, is_bot: false, first_name: 'علی' },
    text: 'سلام',
  },
};

describe('webhook security', () => {
  it('rejects missing or wrong secrets (fail closed)', async () => {
    expect(validateSecret(makeRequest(baseUpdate), 'test-secret')).toBe(false);
    expect(validateSecret(makeRequest(baseUpdate, 'wrong'), 'test-secret')).toBe(false);
    expect(validateSecret(makeRequest(baseUpdate, 'test-secret'), 'test-secret')).toBe(true);
  });

  it('fails closed when no secret is configured', () => {
    expect(validateSecret(makeRequest(baseUpdate, 'anything'), '')).toBe(false);
  });

  it('rejects non-POST', async () => {
    const db = createTestDb();
    const req = new Request('https://x/telegram/webhook', { method: 'GET' });
    const res = await handleWebhook(req, { db, config: testConfig(), onEvent: async () => {} });
    expect(res.status).toBe(405);
  });

  it('rejects oversized payloads', async () => {
    const db = createTestDb();
    const big = 'x'.repeat(1_100_000);
    const req = makeRequest(big, 'test-secret');
    const res = await handleWebhook(req, { db, config: testConfig(), onEvent: async () => {} });
    expect(res.status).toBe(400);
  });

  it('rejects invalid JSON', async () => {
    const db = createTestDb();
    const req = makeRequest('{not json', 'test-secret');
    const res = await handleWebhook(req, { db, config: testConfig(), onEvent: async () => {} });
    expect(res.status).toBe(400);
  });

  it('unauthorized attempts never reach the handler', async () => {
    const db = createTestDb();
    let called = 0;
    const res = await handleWebhook(makeRequest(baseUpdate, 'bad'), {
      db,
      config: testConfig(),
      onEvent: async () => {
        called++;
      },
    });
    expect(res.status).toBe(401);
    expect(called).toBe(0);
  });
});

describe('update deduplication (Telegram retries)', () => {
  it('processes the same update only once', async () => {
    const db = createTestDb();
    let called = 0;
    const deps = {
      db,
      config: testConfig(),
      onEvent: async () => {
        called++;
      },
    };
    const r1 = await handleWebhook(makeRequest(baseUpdate, 'test-secret'), deps);
    const r2 = await handleWebhook(makeRequest(baseUpdate, 'test-secret'), deps);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(called).toBe(1);
  });

  it('releases the claim when handling fails so Telegram can retry', async () => {
    const db = createTestDb();
    const deps = {
      db,
      config: testConfig(),
      onEvent: async () => {
        throw new Error('boom');
      },
    };
    const r1 = await handleWebhook(makeRequest(baseUpdate, 'test-secret'), deps);
    expect(r1.status).toBe(500);
    // claim released → a retry can be processed again
    let called = 0;
    const r2 = await handleWebhook(makeRequest(baseUpdate, 'test-secret'), {
      ...deps,
      onEvent: async () => {
        called++;
      },
    });
    expect(r2.status).toBe(200);
    expect(called).toBe(1);
  });

  it('acks unknown update shapes without processing', async () => {
    const db = createTestDb();
    let called = 0;
    const res = await handleWebhook(makeRequest({ update_id: 5, unrelated: true }, 'test-secret'), {
      db,
      config: testConfig(),
      onEvent: async () => {
        called++;
      },
    });
    expect(res.status).toBe(200);
    expect(called).toBe(0);
  });
});

describe('update parsing', () => {
  const names = ['ANIMA', 'آنیما'];

  it('parses plain text messages', () => {
    const ev = parseUpdate(baseUpdate, names);
    expect(ev?.type).toBe('TEXT_MESSAGE');
    expect(ev?.chatId).toBe('-100123');
    expect(ev?.text).toBe('سلام');
  });

  it('parses commands with args', () => {
    const ev = parseUpdate(
      {
        update_id: 2,
        message: {
          message_id: 1,
          date: 1,
          chat: { id: 5, type: 'private' },
          from: { id: 7, is_bot: false, first_name: 'x' },
          text: '/remember فردا جلسه دارم',
          entities: [{ type: 'bot_command', offset: 0, length: 9 }],
        },
      },
      names,
    );
    expect(ev?.type).toBe('COMMAND');
    expect(ev?.command).toBe('remember');
    expect(ev?.args).toBe('فردا جلسه دارم');
  });

  it('detects replies to the bot', () => {
    const ev = parseUpdate(
      {
        update_id: 3,
        message: {
          message_id: 9,
          date: 1,
          chat: { id: -100, type: 'supergroup' },
          from: { id: 42, is_bot: false, first_name: 'a' },
          text: 'خب نظرت چیه؟',
          reply_to_message: {
            message_id: 8,
            date: 1,
            chat: { id: -100, type: 'supergroup' },
            from: { id: 777, is_bot: true, first_name: 'ANIMA', username: 'anima_bot' },
            text: 'من اینجام',
          },
        },
      },
      names,
    );
    expect(ev?.type).toBe('REPLY_TO_BOT');
    expect(ev?.replyToMessageId).toBe(8);
  });

  it('detects mentions of the bot name (Persian & Latin)', () => {
    expect(textMentionsBot('آنیما چیکار میکنی؟', names)).toBe(true);
    expect(textMentionsBot('ANIMA help', names)).toBe(true);
    expect(textMentionsBot('خیلی خوبه', names)).toBe(false);

    const ev = parseUpdate(
      {
        update_id: 4,
        message: {
          message_id: 2,
          date: 1,
          chat: { id: -100, type: 'supergroup' },
          from: { id: 42, is_bot: false, first_name: 'a' },
          text: 'آنیما بیا بگو چی می‌گی',
        },
      },
      names,
    );
    expect(ev?.type).toBe('MENTION');
  });

  it('parses stickers with metadata', () => {
    const ev = parseUpdate(
      {
        update_id: 5,
        message: {
          message_id: 3,
          date: 1,
          chat: { id: -100, type: 'supergroup' },
          from: { id: 42, is_bot: false, first_name: 'a' },
          sticker: {
            file_id: 'CAAC123',
            file_unique_id: 'U123',
            set_name: 'pack',
            emoji: '😂',
            type: 'regular',
          },
        },
      },
      names,
    );
    expect(ev?.type).toBe('STICKER');
    expect(ev?.sticker?.fileId).toBe('CAAC123');
    expect(ev?.sticker?.emoji).toBe('😂');
  });

  it('parses private messages', () => {
    const ev = parseUpdate(
      {
        update_id: 6,
        message: {
          message_id: 4,
          date: 1,
          chat: { id: 42, type: 'private' },
          from: { id: 42, is_bot: false, first_name: 'a' },
          text: 'سلام',
        },
      },
      names,
    );
    expect(ev?.type).toBe('PRIVATE_MESSAGE');
  });

  it('parses callback queries', () => {
    const cb = parseCallbackUpdate({
      update_id: 7,
      callback_query: {
        id: 'cb1',
        from: { id: 42, is_bot: false, first_name: 'a' },
        data: 'cmd:reset_personality confirm',
        message: {
          message_id: 55,
          date: 1,
          chat: { id: -100, type: 'supergroup' },
          text: 'آیا مطمئنی؟',
        },
      },
    });
    expect(cb?.callbackData).toBe('cmd:reset_personality confirm');
    expect(cb?.fromId).toBe(42);
  });

  it('parses membership changes', () => {
    const ev = parseUpdate({
      update_id: 8,
      my_chat_member: {
        chat: { id: -100, type: 'supergroup' },
        from: { id: 999, is_bot: false, first_name: 'admin' },
        new_chat_member: {
          status: 'member',
          user: { id: 777, is_bot: true, first_name: 'ANIMA', username: 'anima_bot' },
        },
      },
    }, names);
    expect(ev?.type).toBe('MEMBER_JOINED');
    expect(ev?.isBot).toBe(true);
  });
});

describe('readUpdate size guard', () => {
  it('throws BodyError beyond the cap', async () => {
    const big = 'y'.repeat(2_000_000);
    const req = new Request('https://x', {
      method: 'POST',
      headers: { 'content-length': String(big.length) },
      body: big,
    });
    await expect(readUpdate(req)).rejects.toThrow('payload too large');
  });
});
