// ============================================================================
// SQL executor abstraction.
//
// Production uses Cloudflare D1 (D1Executor). Tests run the *same* SQL against
// node:sqlite through NodeSqliteExecutor (tests/helpers), so migrations and
// repository queries are exercised for real.
// ============================================================================

export interface SqlExecutor {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
}

/** Adapter over Cloudflare D1. */
export class D1Executor implements SqlExecutor {
  constructor(private readonly db: D1Database) {}

  async all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = params.length > 0 ? this.db.prepare(sql).bind(...params) : this.db.prepare(sql);
    const res = await stmt.all();
    return (res.results ?? []) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const stmt = params.length > 0 ? this.db.prepare(sql).bind(...params) : this.db.prepare(sql);
    const row = await stmt.first();
    return (row ?? undefined) as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const stmt = params.length > 0 ? this.db.prepare(sql).bind(...params) : this.db.prepare(sql);
    const res = await stmt.run();
    return { changes: res.meta.changes ?? 0 };
  }
}
