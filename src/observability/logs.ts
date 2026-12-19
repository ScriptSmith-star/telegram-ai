// ============================================================================
// Structured, privacy-preserving logging.
// Message content and secrets are NEVER logged by default.
// ============================================================================

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

const SENSITIVE_KEYS = new Set([
  'token',
  'apikey',
  'api_key',
  'authorization',
  'password',
  'secret',
  'content',
  'text',
  'message',
  'prompt',
]);

function sanitize(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = '[redacted]';
      continue;
    }
    if (typeof v === 'string' && v.length > 300) {
      out[k] = `${v.slice(0, 60)}…`;
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function createLogger(minLevel: LogLevel = 'info'): Logger {
  const min = LEVEL_ORDER[minLevel];
  const emit = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
    if (LEVEL_ORDER[level] < min) return;
    const line = JSON.stringify({
      level,
      msg,
      ts: new Date().toISOString(),
      ...(fields ? sanitize(fields) : {}),
    });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}

/** Counter helpers persisted in bot_settings (best-effort, coarse metrics). */
export async function bumpCounter(
  get: (k: string) => Promise<string | null>,
  set: (k: string, v: string) => Promise<void>,
  name: string,
  by = 1,
): Promise<void> {
  const key = `metric:${name}`;
  const cur = Number((await get(key)) ?? '0');
  const next = (Number.isFinite(cur) ? cur : 0) + by;
  await set(key, String(next));
}
