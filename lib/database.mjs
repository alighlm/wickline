import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

// The version-one definitions are also the DDL used by the unversioned stores.
// Keep this historical definition intact when adding the next migration.
const versionOne = {
  profile: {
    entries: 'key TEXT PRIMARY KEY, value TEXT NOT NULL',
    applied: 'id TEXT PRIMARY KEY',
    alerts: 'id TEXT PRIMARY KEY, rule TEXT, previous REAL, observed INTEGER, armed INTEGER NOT NULL DEFAULT 0',
    telegram_queue: 'id INTEGER PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER DEFAULT 0, failure TEXT',
  },
  preferences: {
    preference_cells: 'key TEXT PRIMARY KEY, value TEXT',
    preference_edits: 'id TEXT PRIMARY KEY',
    preference_version: 'instance TEXT, revision INTEGER',
  },
  sessions: {
    owner_sessions: 'id TEXT PRIMARY KEY, token_digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL',
    owner_credential: 'fingerprint TEXT NOT NULL',
  },
};

const tableSql = (name, columns) => 'CREATE TABLE ' + name + ' (' + columns + ')';
// SQLite retains the original table definition. Ignore casing and spacing around SQL punctuation.
const normalize = sql => sql.toLowerCase().trim().replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1');

export function inspectSchema(db, kind, allowEmpty = false) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version !== 0 && version !== 1) throw Error(kind + ' has unsupported schema version ' + version);
  const expected = versionOne[kind];
  const objects = db.prepare("SELECT name,type,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
  const names = new Set();
  for (const { name, type, sql } of objects) {
    if (type !== 'table' || !Object.hasOwn(expected, name) || normalize(sql) !== normalize(tableSql(name, expected[name]))) {
      throw Error(kind + ' schema version ' + version + ' has an unrecognized definition for ' + name);
    }
    names.add(name);
  }
  const missing = Object.keys(expected).filter(name => !names.has(name));
  const earlyProfile = kind === 'profile' && names.size === 2 && names.has('entries') && names.has('applied');
  if (missing.length && !(version === 0 && ((allowEmpty && !names.size) || earlyProfile))) {
    throw Error(kind + ' schema version ' + version + ' missing table ' + missing.join(', '));
  }
  if (kind === 'preferences' && names.has('preference_version')) {
    const rows = db.prepare('SELECT instance, revision FROM preference_version LIMIT 2').all();
    if ((version === 1 || rows.length) && (rows.length !== 1 || typeof rows[0].instance !== 'string' ||
        !rows[0].instance || !Number.isSafeInteger(rows[0].revision) || rows[0].revision < 0)) {
      throw Error(kind + ' schema version ' + version + ' has invalid revision metadata');
    }
  }
  return { version, missing };
}

export function migrateDatabase(db, kind) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { version, missing } = inspectSchema(db, kind, true);
    if (version === 0) {
      for (const name of missing) db.exec(tableSql(name, versionOne[kind][name]));
      if (kind === 'preferences' && !db.prepare('SELECT 1 FROM preference_version').get()) {
        db.prepare('INSERT INTO preference_version VALUES (?,0)').run(randomUUID());
      }
      db.exec('PRAGMA user_version=1');
    }
    db.exec('COMMIT');
  } catch (error) {
    // SQLITE_FULL and some I/O errors may already have rolled the transaction back.
    try { db.exec('ROLLBACK'); } catch { /* SQLite already rolled back. */ }
    throw error;
  }
}

export function openDatabase(file, kind) {
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
    migrateDatabase(db, kind);
    const { journal_mode: mode } = db.prepare('PRAGMA journal_mode=WAL').get();
    if (mode !== 'wal' && !(file === ':memory:' && mode === 'memory')) throw Error('WAL mode unavailable');
    return db;
  } catch (error) {
    db?.close();
    throw new Error('Could not open ' + kind + ' database ' + file + ': ' + error.message, { cause: error });
  }
}
