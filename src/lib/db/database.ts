// SQLite through Node's built-in `node:sqlite` (no native dependency).
// One file in the data directory; WAL mode; migrations applied in order.

import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Database = DatabaseSync;

export function openDatabase(file: string, migrationsDir: string): Database {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  migrate(db, migrationsDir);
  return db;
}

export function migrate(db: Database, migrationsDir: string): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    (db.prepare("SELECT name FROM schema_migrations").all() as Array<{ name: string }>).map((row) => row.name),
  );
  const pending = readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort()
    .filter((name) => !applied.has(name));
  for (const name of pending) {
    const sql = readFileSync(path.join(migrationsDir, name), "utf8");
    if (FOREIGN_KEYS_OFF.test(sql)) {
      applyWithoutForeignKeys(db, name, sql);
      continue;
    }
    transaction(db, () => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(name, nowIso());
    });
  }
  return pending;
}

/** A migration that rebuilds a table other tables point at (SQLite cannot alter a CHECK). */
const FOREIGN_KEYS_OFF = /^--\s*firelight:foreign-keys-off\b/m;

/**
 * SQLite's procedure for rebuilding a table: foreign keys off before the
 * transaction (the pragma does nothing inside one), so dropping the old table
 * cascades to nothing; every reference checked before COMMIT; foreign keys
 * back on whatever happens.
 */
function applyWithoutForeignKeys(db: Database, name: string, sql: string) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    transaction(db, () => {
      db.exec(sql);
      const broken = db.prepare("PRAGMA foreign_key_check").all();
      if (broken.length) throw new Error(`Migration ${name} would leave ${broken.length} broken references.`);
      db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(name, nowIso());
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  const state = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number } | undefined;
  if (state?.foreign_keys !== 1) throw new Error("Foreign keys could not be turned back on.");
}

export function transaction<T>(db: Database, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
