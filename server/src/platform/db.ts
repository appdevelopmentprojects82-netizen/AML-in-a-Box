import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type Db = DatabaseSync;
type Param = string | number | null;

const MIGRATIONS_DIR = path.join(import.meta.dirname, '..', '..', 'migrations');

export function openDb(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'aml.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(all(db, 'SELECT name FROM schema_migrations').map((r) => r.name));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    // A migration that rebuilds a table other tables point to must run with foreign keys off (SQLite cannot switch
    // them inside a transaction). Such a file says so on its first line; keys are checked and switched back on after.
    const noFk = sql.startsWith('-- migrate:no-fk');
    if (noFk) db.exec('PRAGMA foreign_keys = OFF');
    try {
      tx(db, () => {
        db.exec(sql);
        if (noFk && all(db, 'PRAGMA foreign_key_check').length > 0) throw new Error(`Migration ${f} left broken foreign keys`);
        run(db, 'INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', f, now());
      });
    } finally {
      if (noFk) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  // Internal marker: the reset script refuses to run unless the database carries it.
  run(db, "INSERT OR IGNORE INTO meta (key, value) VALUES ('data_class', 'SYNTHETIC_DEMO')");
}

export function one(db: Db, sql: string, ...params: Param[]): any {
  return db.prepare(sql).get(...params);
}
export function all(db: Db, sql: string, ...params: Param[]): any[] {
  return db.prepare(sql).all(...params);
}
export function run(db: Db, sql: string, ...params: Param[]): void {
  db.prepare(sql).run(...params);
}

/** Runs fn in a single write transaction (joining the current one if there is one). The driver is synchronous, so transactions never interleave. */
export function tx<T>(db: Db, fn: () => T): T {
  // Called from code that already runs inside a transaction (for example risk-rule seeding during a CDD submission):
  // join it, so everything commits or rolls back together.
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const now = (): string => new Date().toISOString();
export const newId = (): string => crypto.randomUUID();
