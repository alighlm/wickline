import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, migrateDatabase } from '../lib/database.mjs';
import { createBackup, restore, verify } from '../scripts/recovery.mjs';
import { createWorker, runLoop } from '../lib/alert-worker.mjs';

// Independent fixtures from the original CREATE TABLE statements.
const early = `CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE applied (id TEXT PRIMARY KEY);`;
const ddl = {
  profile: early + `CREATE TABLE alerts(id TEXT PRIMARY KEY, rule TEXT, previous REAL, observed INTEGER, armed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE telegram_queue(id INTEGER PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER DEFAULT 0, failure TEXT);`,
  preferences: `CREATE TABLE preference_cells(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE preference_edits(id TEXT PRIMARY KEY);
    CREATE TABLE preference_version(instance TEXT,revision INTEGER);`,
  sessions: `CREATE TABLE owner_sessions(id TEXT PRIMARY KEY,token_digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE owner_credential(fingerprint TEXT NOT NULL);`,
};
const seed = {
  profile: `INSERT INTO entries VALUES ('wickline.watchlist','["YAHOO:RY.TO"]'), ('wickline.drawings.TEST','[{"type":"hline","id":"a"}]');
    INSERT INTO applied VALUES ('receipt'); INSERT INTO alerts VALUES ('a','{"id":"a","active":false}',4,100,80);
    INSERT INTO telegram_queue VALUES (7,'pending',11,2,NULL);`,
  preferences: `INSERT INTO preference_cells VALUES ('theme','"dark"'),('template:deleted',NULL);
    INSERT INTO preference_edits VALUES ('receipt'); INSERT INTO preference_version VALUES ('original-instance',42);`,
  sessions: `INSERT INTO owner_sessions VALUES ('browser','digest','Mac',10,20);
    INSERT INTO owner_credential VALUES ('fingerprint');`,
};
function contents(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all()]));
}
const tmp = mkdtempSync(path.join(tmpdir(), 'wickline-migration-'));
try {
  const data = path.join(tmp, 'data');
  mkdirSync(data);
  const file = kind => path.join(data, kind + '.sqlite');
  const expected = {};
  for (const kind of Object.keys(ddl)) {
    const db = new DatabaseSync(file(kind));
    db.exec(ddl[kind] + seed[kind]);
    expected[kind] = contents(db);
    db.close();
  }
  for (const version of [0, 1]) {
    const set = await createBackup(data, file('profile'), path.join(tmp, 'sets'), 3);
    await verify(set);
    const restored = await restore(set, path.join(tmp, 'restored-' + version));
    for (const kind of Object.keys(ddl)) {
      const raw = new DatabaseSync(path.join(restored, kind + '.sqlite'));
      assert.equal(raw.prepare('PRAGMA user_version').get().user_version, version);
      raw.close();
      const fromBackup = openDatabase(path.join(restored, kind + '.sqlite'), kind);
      const recovered = contents(fromBackup);
      assert.deepEqual(recovered, kind === 'sessions' ? { ...expected.sessions, owner_sessions: [] } : expected[kind]);
      fromBackup.close();
      const db = openDatabase(file(kind), kind);
      assert.deepEqual(contents(db), expected[kind]);
      for (const [pragma, value] of Object.entries({ user_version: 1, journal_mode: 'wal', synchronous: 2, foreign_keys: 1 })) {
        assert.equal(db.prepare('PRAGMA ' + pragma).get()[pragma], value);
      }
      assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 3000);
      db.close();
    }
  }

  const future = new DatabaseSync(file('profile'));
  future.exec('PRAGMA user_version=7');
  future.close();
  await assert.rejects(createBackup(data, file('profile'), path.join(tmp, 'sets'), 1), /unsupported schema version 7/);

  const older = path.join(tmp, 'pre-alert.sqlite');
  const old = new DatabaseSync(older);
  old.exec(early + "INSERT INTO applied VALUES ('kept')");
  const pages = old.prepare('PRAGMA page_count').get().page_count;
  // Permit the first CREATE, force SQLITE_FULL before the version change can commit.
  old.exec('PRAGMA max_page_count=' + (pages + 2));
  assert.throws(() => migrateDatabase(old, 'profile'), /full/i);
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 0);
  assert.deepEqual(Object.keys(contents(old)), ['applied', 'entries']);
  old.close();
  const upgraded = openDatabase(older, 'profile');
  assert.equal(contents(upgraded).applied[0].id, 'kept');
  assert.deepEqual(contents(upgraded).telegram_queue, []);
  upgraded.close();

  for (const [sql, diagnostic] of [
    ['PRAGMA user_version=2', /unsupported schema version 2/],
    ['CREATE TABLE applied(id TEXT PRIMARY KEY)', /missing table/],
    [early.replace('id TEXT PRIMARY KEY', 'id TEXT'), /definition for applied/],
    [early + 'PRAGMA user_version=1', /missing table/],
    ['CREATE TABLE other(id TEXT)', /definition for other/],
  ]) {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    const before = contents(db), version = db.prepare('PRAGMA user_version').get();
    assert.throws(() => migrateDatabase(db, 'profile'), diagnostic);
    assert.deepEqual(contents(db), before);
    assert.deepEqual(db.prepare('PRAGMA user_version').get(), version);
    db.close();
  }
  const invalidPrefs = new DatabaseSync(':memory:');
  invalidPrefs.exec(ddl.preferences + seed.preferences + "INSERT INTO preference_version VALUES ('second',9)");
  assert.throws(() => migrateDatabase(invalidPrefs, 'preferences'), /invalid revision metadata/);
  assert.equal(invalidPrefs.prepare('PRAGMA user_version').get().user_version, 0);
  invalidPrefs.close();
  const locked = new DatabaseSync(older);
  locked.exec('BEGIN IMMEDIATE');
  try { assert.throws(() => openDatabase(older, 'profile'), /profile database .*locked/); }
  finally { locked.close(); }
  openDatabase(older, 'profile').close();

  // Stopping during a Telegram send waits for its acknowledgement and skips the next message.
  let complete, sent = [];
  const worker = createWorker({ due: () => [{ id: 1 }, { id: 2 }], sent: id => sent.push(id) },
    null, () => new Promise(resolve => { complete = resolve; }));
  const stop = runLoop(worker.deliver, 5000);
  const drained = stop();
  assert.deepEqual(sent, []);
  complete();
  await drained;
  assert.deepEqual(sent, [1]);
  await stop();
  const observed = [];
  const pollingWorker = createWorker({
    rules: () => ['A', 'B'].map(symbol => ({ symbol, active: true })),
    observe: (symbol, quote) => observed.push([symbol, quote]),
  }, () => new Promise(resolve => { complete = resolve; }));
  const stopPolling = runLoop(pollingWorker.poll, 60000);
  const pollingDrained = stopPolling();
  complete(4);
  await pollingDrained;
  assert.deepEqual(observed, [['A', 4]]);
  console.log('Database migrations, rollback, recovery compatibility, lock handling and worker drain passed.');
} finally { rmSync(tmp, { recursive: true, force: true }); }
