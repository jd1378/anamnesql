import type { DatabaseSync } from "node:sqlite";

/**
 * Rebuilds tables so row ids are never reused (AUTOINCREMENT): an extraction that outlives a
 * purge must not reach rows created since with the same ids. SQLite's table-rebuild procedure;
 * foreign keys must be off and no transaction open.
 */
function makeIdsPermanent(db: DatabaseSync, tables: readonly string[]): void {
  for (const table of tables) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as
      | { sql: string }
      | undefined;
    if (!row || /AUTOINCREMENT/i.test(row.sql)) continue;
    const create = row.sql.replace(/\bid\s+INTEGER\s+PRIMARY\s+KEY\b/i, "id INTEGER PRIMARY KEY AUTOINCREMENT");
    const extras = db.prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL",
    ).all(table) as Array<{ sql: string }>;
    db.exec(create.replace(new RegExp(`^CREATE TABLE\\s+"?${table}"?`, "i"), `CREATE TABLE ${table}__rebuild`));
    db.exec(`INSERT INTO ${table}__rebuild SELECT * FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}__rebuild RENAME TO ${table}`);
    for (const e of extras) db.exec(e.sql);
  }
  if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("foreign key check failed after rebuild");
}

/** Each entry upgrades the schema by one version. Append only; never edit a shipped migration. */
const MIGRATIONS: ReadonlyArray<string | ((db: DatabaseSync) => void)> = [
  `
  CREATE TABLE episodes (
    id INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    observed_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    trust TEXT NOT NULL,
    source TEXT,
    extracted INTEGER NOT NULL DEFAULT 0,
    extract_attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX episodes_pending ON episodes(scope, extracted, id);

  CREATE TABLE entities (
    id INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    name TEXT NOT NULL,
    norm TEXT NOT NULL,
    type TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (scope, norm)
  );

  CREATE TABLE aliases (
    entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    norm TEXT NOT NULL,
    PRIMARY KEY (entity_id, norm)
  );
  CREATE INDEX aliases_norm ON aliases(norm);

  CREATE TABLE facts (
    id INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    subject_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    predicate TEXT NOT NULL,
    object_id INTEGER REFERENCES entities(id) ON DELETE CASCADE,
    value TEXT,
    text TEXT NOT NULL,
    positive INTEGER NOT NULL DEFAULT 1,
    importance INTEGER NOT NULL DEFAULT 3,
    trust TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'fact',
    valid_at INTEGER,
    invalid_at INTEGER,
    created_at INTEGER NOT NULL,
    expired_at INTEGER,
    superseded_by INTEGER REFERENCES facts(id) ON DELETE SET NULL,
    access_count INTEGER NOT NULL DEFAULT 0,
    last_accessed_at INTEGER
  );
  CREATE INDEX facts_subject ON facts(scope, subject_id, predicate) WHERE expired_at IS NULL;
  CREATE INDEX facts_object ON facts(object_id) WHERE expired_at IS NULL;

  CREATE TABLE fact_episodes (
    fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    quote TEXT,
    PRIMARY KEY (fact_id, episode_id)
  );
  CREATE INDEX fact_episodes_episode ON fact_episodes(episode_id);

  CREATE VIRTUAL TABLE facts_fts USING fts5(
    text, content='facts', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
    INSERT INTO facts_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER facts_ad AFTER DELETE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE TRIGGER facts_au AFTER UPDATE OF text ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO facts_fts(rowid, text) VALUES (new.id, new.text);
  END;

  CREATE VIRTUAL TABLE episodes_fts USING fts5(
    content, content='episodes', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER episodes_ai AFTER INSERT ON episodes BEGIN
    INSERT INTO episodes_fts(rowid, content) VALUES (new.id, new.content);
  END;
  CREATE TRIGGER episodes_ad AFTER DELETE ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, content) VALUES ('delete', old.id, old.content);
  END;

  CREATE VIRTUAL TABLE entity_names_fts USING fts5(
    name, entity_id UNINDEXED, tokenize='unicode61 remove_diacritics 2'
  );

  CREATE TABLE embeddings (
    owner TEXT NOT NULL,
    owner_id INTEGER NOT NULL,
    model TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    vector BLOB NOT NULL,
    PRIMARY KEY (owner, owner_id, model)
  );

  CREATE TABLE profiles (
    scope TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE llm_cache (
    hash TEXT PRIMARY KEY,
    reply TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE recall_log (
    id INTEGER PRIMARY KEY,
    scope TEXT NOT NULL,
    query TEXT NOT NULL,
    at INTEGER NOT NULL,
    fact_ids TEXT NOT NULL
  );
  `,
  // v2: ids are never reused.
  (db) => makeIdsPermanent(db, ["episodes", "entities", "facts", "recall_log"]),
];

/** Schema version this library creates and expects (stored in PRAGMA user_version). */
export const SCHEMA_VERSION: number = MIGRATIONS.length;

/** Brings the database to the latest schema inside one transaction per step. Idempotent. */
export function migrate(db: DatabaseSync): void {
  // Off while migrating: rebuilding a table that others reference needs it.
  db.exec("PRAGMA foreign_keys = OFF");
  const current = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (current > MIGRATIONS.length) {
    throw new Error(`database schema v${current} is newer than this library (v${MIGRATIONS.length})`);
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    const step = MIGRATIONS[version];
    db.exec("BEGIN IMMEDIATE");
    try {
      if (typeof step === "function") step(db);
      else db.exec(step);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  db.exec("PRAGMA foreign_keys = ON");
}
