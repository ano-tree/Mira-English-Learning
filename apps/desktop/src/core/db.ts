import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

export const SCHEMA_VERSION = 2

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  normalized TEXT NOT NULL,
  type TEXT NOT NULL,
  action TEXT NOT NULL,
  result_json TEXT NOT NULL,
  context_json TEXT,
  source_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_created_at ON events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_normalized ON events (normalized);

CREATE TABLE IF NOT EXISTS profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  goal TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO profile (id, goal, updated_at) VALUES (1, '', '');

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preset', 'custom')),
  preset_key TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  base_url TEXT NOT NULL DEFAULT '',
  api_format TEXT NOT NULL DEFAULT 'openai',
  auth_style TEXT NOT NULL DEFAULT 'bearer',
  sort_order INTEGER NOT NULL DEFAULT 0,
  has_key INTEGER NOT NULL DEFAULT 0,
  last_test_status TEXT,
  last_test_at TEXT,
  last_test_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  display_name TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_models_provider ON ai_models (provider_id);

CREATE TABLE IF NOT EXISTS learning_decks (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL UNIQUE,
  goal_snapshot TEXT NOT NULL DEFAULT '',
  provider_id TEXT,
  model_id TEXT,
  cards_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_reviews (
  id TEXT PRIMARY KEY,
  deck_id TEXT NOT NULL REFERENCES learning_decks(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  grade INTEGER NOT NULL,
  interval_days REAL NOT NULL DEFAULT 1,
  due_at TEXT NOT NULL,
  reviewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learning_reviews_deck ON learning_reviews (deck_id);

CREATE TABLE IF NOT EXISTS dictionaries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT,
  path TEXT NOT NULL,
  source TEXT,
  entries INTEGER,
  size_bytes INTEGER,
  status TEXT NOT NULL DEFAULT 'ready',
  imported_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_cards (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  word TEXT NOT NULL,
  normalized TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('word', 'phrase')),
  ipa_uk TEXT,
  ipa_us TEXT,
  source TEXT,
  source_label TEXT,
  senses_json TEXT NOT NULL DEFAULT '[]',
  examples_json TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learning_cards_day ON learning_cards (day);

CREATE TABLE IF NOT EXISTS learning_skills (
  card_id TEXT NOT NULL REFERENCES learning_cards(id) ON DELETE CASCADE,
  skill TEXT NOT NULL CHECK (skill IN ('recognition', 'spelling')),
  state TEXT NOT NULL DEFAULT 'new',
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_review_at TEXT,
  last_rating TEXT,
  wrong_weight REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (card_id, skill)
);
CREATE INDEX IF NOT EXISTS idx_learning_skills_due ON learning_skills (due_at);

CREATE TABLE IF NOT EXISTS learning_review_logs (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  skill TEXT NOT NULL,
  rating TEXT NOT NULL,
  mode TEXT NOT NULL,
  correct INTEGER NOT NULL DEFAULT 1,
  question_kind TEXT,
  elapsed_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learning_review_logs_card ON learning_review_logs (card_id, created_at);
CREATE INDEX IF NOT EXISTS idx_learning_review_logs_created ON learning_review_logs (created_at);

CREATE TABLE IF NOT EXISTS learning_mistakes (
  id TEXT PRIMARY KEY,
  card_id TEXT,
  word_id TEXT NOT NULL,
  word TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('Choice', 'Spelling')),
  your_answer TEXT NOT NULL,
  correct_answer TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (word_id, kind)
);
`

export class LocalDatabase {
  readonly filePath: string
  readonly db: DatabaseSync
  private writeChain: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(filePath: string) {
    this.filePath = filePath
    if (filePath !== ":memory:") {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
    }
    this.db = new DatabaseSync(filePath)
    this.db.exec("PRAGMA journal_mode = WAL;")
    this.db.exec("PRAGMA foreign_keys = ON;")
    this.db.exec("PRAGMA busy_timeout = 5000;")
    this.db.exec("PRAGMA cache_size = -1024;")
    this.migrate()
  }

  private migrate(): void {
    const row = this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined
    const current = Number(row?.user_version ?? 0)
    if (current >= SCHEMA_VERSION) return
    this.db.exec("BEGIN IMMEDIATE;")
    try {
      this.db.exec(SCHEMA_SQL)
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`)
      this.db.exec("COMMIT;")
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;")
      } catch {
        // ignore rollback failure
      }
      throw error
    }
  }

  /**
   * All mutations are queued and run inside an immediate transaction, so concurrent bridge
   * writes and UI writes cannot interleave or lose updates.
   */
  write<T>(task: (db: DatabaseSync) => T): Promise<T> {
    const run = this.writeChain
      .catch(() => undefined)
      .then(() => {
        if (this.closed) throw new Error("Database is closed")
        this.db.exec("BEGIN IMMEDIATE;")
        try {
          const result = task(this.db)
          this.db.exec("COMMIT;")
          return result
        } catch (error) {
          try {
            this.db.exec("ROLLBACK;")
          } catch {
            // ignore rollback failure
          }
          throw error
        }
      })
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** Reads wait for queued writes first so callers always see their own recent writes. */
  read<T>(task: (db: DatabaseSync) => T): Promise<T> {
    return this.writeChain
      .catch(() => undefined)
      .then(() => {
        if (this.closed) throw new Error("Database is closed")
        return task(this.db)
      })
  }

  /** Raw transaction helper for import/migration code; still serialized with normal writes. */
  transaction<T>(task: (db: DatabaseSync) => T): Promise<T> {
    return this.write(task)
  }

  async close(): Promise<void> {
    await this.writeChain.catch(() => undefined)
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // ignore close failures
    }
  }
}
