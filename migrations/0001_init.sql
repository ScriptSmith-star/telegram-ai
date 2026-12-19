-- ============================================================================
-- ANIMA — مهاجرت اولیه پایگاه‌داده Cloudflare D1 (SQLite)
-- طراحی: نرمال‌شده، با ایندکس ترکیبی، محدودیت‌های یکتایی و فیلدهای انقضا
-- شناسه‌های تلگرام به‌صورت TEXT ذخیره می‌شوند (امن در برابر بزرگ‌تر از int64).
-- ============================================================================

-- تنظیمات سراسری کلید/مقدار (کش، پرچم‌ها، کش ادمین)
CREATE TABLE IF NOT EXISTS bot_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- پرچم‌های قابلیت
CREATE TABLE IF NOT EXISTS feature_flags (
  name       TEXT PRIMARY KEY,
  enabled    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- گروه‌ها
CREATE TABLE IF NOT EXISTS groups (
  id                  TEXT PRIMARY KEY,          -- chat id تلگرام
  title               TEXT,
  username            TEXT,
  language            TEXT NOT NULL DEFAULT 'fa',
  is_private          INTEGER NOT NULL DEFAULT 0,
  joined_at           INTEGER NOT NULL,
  last_activity_at    INTEGER,
  enabled             INTEGER NOT NULL DEFAULT 1,
  consent             INTEGER NOT NULL DEFAULT 0,   -- فعال‌سازی یادگیری توسط ادمین
  disclosure_sent     INTEGER NOT NULL DEFAULT 0,   -- ارسال افشاگری حریم‌خصوصی
  autonomous_enabled  INTEGER NOT NULL DEFAULT 0,
  timezone            TEXT NOT NULL DEFAULT 'Asia/Tehran'
);

CREATE TABLE IF NOT EXISTS group_settings (
  group_id TEXT NOT NULL,
  key      TEXT NOT NULL,
  value    TEXT NOT NULL,
  PRIMARY KEY (group_id, key)
);

-- فرهنگ گروه (پروفایل اجتماعی)
CREATE TABLE IF NOT EXISTS group_culture (
  group_id            TEXT PRIMARY KEY,
  formality           INTEGER NOT NULL DEFAULT 10,
  humor_level         INTEGER NOT NULL DEFAULT 75,
  sarcasm_level       INTEGER NOT NULL DEFAULT 60,
  sticker_frequency   INTEGER NOT NULL DEFAULT 70,
  avg_message_length  INTEGER NOT NULL DEFAULT 24,
  engagement_level    INTEGER NOT NULL DEFAULT 25,
  active_hours        TEXT NOT NULL DEFAULT '[]',
  common_expressions  TEXT NOT NULL DEFAULT '[]',
  inside_jokes        TEXT NOT NULL DEFAULT '[]',
  preferred_topics    TEXT NOT NULL DEFAULT '[]',
  quiet_hours         TEXT NOT NULL DEFAULT '[]',
  updated_at          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  username   TEXT,
  first_name TEXT,
  language   TEXT NOT NULL DEFAULT 'fa',
  is_bot     INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id      TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member',
  joined_at     INTEGER NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id    TEXT PRIMARY KEY,
  prefs      TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- ترجیحات حریم‌خصوصی کاربران (opt-out از حافظه شخصی‌سازی‌شده)
CREATE TABLE IF NOT EXISTS privacy_preferences (
  user_id              TEXT PRIMARY KEY,
  memory_opt_out       INTEGER NOT NULL DEFAULT 0,
  personalized_memory  INTEGER NOT NULL DEFAULT 0,
  paused               INTEGER NOT NULL DEFAULT 0,
  updated_at           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS consent_records (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id      TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  kind          TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- شخصیت
CREATE TABLE IF NOT EXISTS personality_profiles (
  id         TEXT PRIMARY KEY,
  dna        TEXT NOT NULL,
  mode       TEXT NOT NULL DEFAULT 'CHILL',
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS personality_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  version    INTEGER NOT NULL,
  dna        TEXT NOT NULL,
  mode       TEXT NOT NULL DEFAULT 'CHILL',
  reason     TEXT,
  created_at INTEGER NOT NULL
);

-- حالت عاطفی (scope: 'global' یا 'group:<id>')
CREATE TABLE IF NOT EXISTS emotional_states (
  scope         TEXT PRIMARY KEY,
  data          TEXT NOT NULL,
  baseline      TEXT NOT NULL,
  last_decay_at INTEGER NOT NULL
);

-- روابط اجتماعی
CREATE TABLE IF NOT EXISTS relationships (
  group_id             TEXT NOT NULL,
  user_id              TEXT NOT NULL,
  familiarity          REAL NOT NULL DEFAULT 0,
  interaction_count    INTEGER NOT NULL DEFAULT 0,
  humor_compatibility  REAL NOT NULL DEFAULT 0.5,
  continuity           REAL NOT NULL DEFAULT 0,
  preferred_style      TEXT,
  nickname             TEXT,
  last_interaction_at  INTEGER,
  updated_at           INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, user_id)
);

-- پیام‌های اخیر (کاری/کوتاه‌مدت) — با اتوماسیون پاک‌سازی
CREATE TABLE IF NOT EXISTS messages_recent (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id     TEXT NOT NULL,
  message_id  INTEGER NOT NULL,
  user_id     TEXT,
  role        TEXT NOT NULL,             -- user | bot | system
  content     TEXT NOT NULL,
  normalized  TEXT,
  is_bot      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_time ON messages_recent (chat_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages_recent (created_at);

CREATE TABLE IF NOT EXISTS conversation_summaries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id      TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  window_end   INTEGER NOT NULL,
  summary      TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (chat_id, window_start)
);

CREATE TABLE IF NOT EXISTS topics (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    TEXT NOT NULL,
  title      TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  score      INTEGER NOT NULL DEFAULT 0
);

-- حافظه بلندمدت (چندلایه، با namespace سخت‌گیرانه)
CREATE TABLE IF NOT EXISTS memories (
  id                  TEXT PRIMARY KEY,
  scope               TEXT NOT NULL,     -- GLOBAL_CORE|GROUP|GROUP_USER|PRIVATE_USER|TEMPORARY
  group_id            TEXT,
  user_id             TEXT,
  type                TEXT NOT NULL,     -- short_term|long_term|episodic|semantic|social|procedural|self
  content             TEXT NOT NULL,
  normalized          TEXT NOT NULL,
  source_ref          TEXT,
  source_chat_id      TEXT,
  confidence          REAL NOT NULL DEFAULT 0.7,
  importance          REAL NOT NULL DEFAULT 0.5,
  emotional_relevance REAL NOT NULL DEFAULT 0,
  tags                TEXT NOT NULL DEFAULT '[]',
  created_at          INTEGER NOT NULL,
  last_accessed_at    INTEGER NOT NULL,
  expires_at          INTEGER,
  access_count        INTEGER NOT NULL DEFAULT 0,
  verified            INTEGER NOT NULL DEFAULT 0,
  embedding_ref       TEXT,
  version             INTEGER NOT NULL DEFAULT 1,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories (scope, group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories (user_id, scope);
CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories (expires_at);

CREATE TABLE IF NOT EXISTS memory_versions (
  memory_id  TEXT NOT NULL,
  version    INTEGER NOT NULL,
  content    TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  reason     TEXT,
  PRIMARY KEY (memory_id, version)
);

CREATE TABLE IF NOT EXISTS memory_feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id  TEXT NOT NULL,
  rating     INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vocabulary (
  group_id  TEXT NOT NULL,
  term      TEXT NOT NULL,
  count     INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (group_id, term)
);

CREATE TABLE IF NOT EXISTS inside_jokes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   TEXT NOT NULL,
  text       TEXT NOT NULL,
  refs       TEXT NOT NULL DEFAULT '[]',
  score      REAL NOT NULL DEFAULT 0.5,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);

-- استیکرها
CREATE TABLE IF NOT EXISTS stickers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id        TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  set_name       TEXT,
  emoji          TEXT,
  sticker_type   TEXT NOT NULL DEFAULT 'static',   -- static|animated|video
  category       TEXT NOT NULL DEFAULT 'RANDOM',
  emotion_tags   TEXT NOT NULL DEFAULT '[]',
  semantic_tags  TEXT NOT NULL DEFAULT '[]',
  usage_count    INTEGER NOT NULL DEFAULT 0,
  last_used_at   INTEGER,
  group_scope    TEXT NOT NULL DEFAULT '',         -- '' = سراسری، وگرنه chat id
  feedback_score REAL NOT NULL DEFAULT 0,
  confidence     REAL NOT NULL DEFAULT 0.5,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stickers_scope_cat ON stickers (group_scope, category);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stickers_unique ON stickers (file_unique_id, group_scope);

CREATE TABLE IF NOT EXISTS sticker_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sticker_id INTEGER NOT NULL,
  group_id   TEXT NOT NULL,
  used_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sticker_usage ON sticker_usage (group_id, used_at DESC);

-- اقدامات و اهداف عامل
CREATE TABLE IF NOT EXISTS agent_goals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   TEXT,
  goal       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS agent_actions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id         TEXT,
  action           TEXT NOT NULL,
  payload          TEXT NOT NULL DEFAULT '{}',
  status           TEXT NOT NULL DEFAULT 'pending',
  created_at       INTEGER NOT NULL,
  executed_at      INTEGER,
  idempotency_key  TEXT UNIQUE
);

-- کارهای زمان‌بندی‌شده (قفل و checkpoint برای idempotency)
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  name         TEXT PRIMARY KEY,
  last_run_at  INTEGER,
  last_status  TEXT,
  checkpoint   TEXT,
  lease_until  INTEGER,
  run_count    INTEGER NOT NULL DEFAULT 0
);

-- آپدیت‌های پردازش‌شده (idempotency وب‌هوک)
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id    INTEGER PRIMARY KEY,
  processed_at INTEGER NOT NULL
);

-- پیکربندی و سلامت ارائه‌دهندگان AI
CREATE TABLE IF NOT EXISTS provider_settings (
  id           TEXT PRIMARY KEY,
  enabled      INTEGER NOT NULL DEFAULT 1,
  priority     INTEGER NOT NULL DEFAULT 100,
  model        TEXT,
  free_eligible INTEGER NOT NULL DEFAULT 0,
  base_url     TEXT,
  capabilities TEXT NOT NULL DEFAULT '["chat"]',
  updated_at   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS provider_usage (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id    TEXT NOT NULL,
  date           TEXT NOT NULL,
  requests       INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  errors         INTEGER NOT NULL DEFAULT 0,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (provider_id, date)
);

CREATE TABLE IF NOT EXISTS provider_health (
  provider_id            TEXT PRIMARY KEY,
  consecutive_failures   INTEGER NOT NULL DEFAULT 0,
  last_failure_at        INTEGER,
  last_success_at        INTEGER,
  circuit_open_until     INTEGER,
  last_error             TEXT,
  avg_latency_ms         REAL NOT NULL DEFAULT 0
);

-- بودجه توکن/درخواست روزانه
CREATE TABLE IF NOT EXISTS token_budgets (
  date              TEXT PRIMARY KEY,
  ai_requests       INTEGER NOT NULL DEFAULT 0,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  embedding_requests INTEGER NOT NULL DEFAULT 0,
  image_requests    INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS budget_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- محدودیت‌های زمانی (cooldownها)
CREATE TABLE IF NOT EXISTS cooldowns (
  scope      TEXT NOT NULL,
  key        TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key)
);

-- بازی‌ها
CREATE TABLE IF NOT EXISTS game_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id     TEXT NOT NULL,
  kind         TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT '{}',
  score        TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  host_user_id TEXT
);

CREATE TABLE IF NOT EXISTS game_scores (
  group_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  game       TEXT NOT NULL,
  score      INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id, game)
);

-- مدیریت دسترسی و حسابرسی
CREATE TABLE IF NOT EXISTS admin_users (
  user_id    TEXT PRIMARY KEY,
  role       TEXT NOT NULL DEFAULT 'owner',
  granted_at INTEGER NOT NULL,
  granted_by TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   TEXT,
  actor_kind TEXT NOT NULL DEFAULT 'system',
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs (created_at DESC);

-- سطل‌های نرخ محدودیت
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket     TEXT PRIMARY KEY,
  tokens     REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- مشاغل حذف داده (پاک‌سازی حریم‌خصوصی)
CREATE TABLE IF NOT EXISTS deletion_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,             -- user | group | memory
  target_id   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at  INTEGER NOT NULL,
  completed_at INTEGER
);
