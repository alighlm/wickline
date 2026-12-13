import { previewPortableProfile, validatePortableProfile } from './profile-export.mjs';
import { validationError } from './record-validation.mjs';
import { mergeWatchEntries } from '../public/js/watchlist.js';

const clone = value => structuredClone(value);

function mergeById(existing, incoming, conflicts) {
  const ids = new Set(existing.map(item => item.id));
  const additions = incoming.filter(item => {
    if (!ids.has(item.id)) return true;
    conflicts.push(item.id);
    return false;
  });
  return [...existing, ...additions];
}

function importedAlert(rule) {
  // A fresh observation establishes the baseline after import. A historical
  // trigger remains visible but never creates a new notification queue entry.
  return rule.active
    ? { ...rule, triggerPrice: null, triggeredAt: null }
    : { ...rule, active: false };
}

/**
 * Prepare a fully validated import without mutating either database.
 * The caller must compare the source snapshot again while writes are quiesced
 * and commit both stores through its recovery coordinator.
 */
export function planPortableImport(portable, current, mode) {
  if (mode !== 'merge' && mode !== 'replace') throw validationError('Import mode must be merge or replace');
  const incoming = validatePortableProfile(portable);
  const existing = validatePortableProfile(current);
  const preview = previewPortableProfile(portable, current);
  const conflicts = { drawings: {}, alerts: [], preferences: [] };
  let next;
  if (mode === 'merge') {
    const watchlist = clone(existing.watchlist);
    for (const list of incoming.watchlist) {
      const found = watchlist.find(item => item.id === list.id);
      if (found) found.entries = mergeWatchEntries(found.entries, found.entries,
        [...found.entries, ...list.entries.filter(entry => !found.entries.includes(entry))]);
      else watchlist.push(clone(list));
    }
    const drawings = clone(existing.drawings);
    for (const [symbol, items] of Object.entries(incoming.drawings)) {
      const clashes = [];
      drawings[symbol] = mergeById(drawings[symbol] || [], items, clashes);
      if (clashes.length) conflicts.drawings[symbol] = clashes;
    }
    const alerts = mergeById(existing.alerts, incoming.alerts.map(importedAlert), conflicts.alerts);
    const preferences = clone(existing.preferences);
    for (const [key, value] of Object.entries(incoming.preferences)) {
      if (Object.hasOwn(preferences, key)) conflicts.preferences.push(key);
      else Object.defineProperty(preferences, key, { value: clone(value), enumerable: true, writable: true, configurable: true });
    }
    next = { watchlist, drawings, preferences, alerts };
  } else {
    next = {
      watchlist: clone(incoming.watchlist),
      drawings: clone(incoming.drawings),
      preferences: clone(incoming.preferences),
      alerts: incoming.alerts.map(importedAlert),
    };
  }
  return {
    mode,
    preview,
    conflicts,
    next,
    source: JSON.stringify(current.profile),
    portable,
  };
}

import { DatabaseSync, backup } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { copyFile, link, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { inspectSchema } from './database.mjs';
import { exportProfile } from './profile-export.mjs';

const journalName = '.wickline-import-pending.json';
const rollbackName = '.wickline-import-rollback';
const lockName = '.wickline-import-lock.sqlite';

// SQLite releases this cross-process filesystem lock on crash. A separate lock
// database lets recovery replace the profile database without losing the lock.
export async function withImportLock(dataDir, work) {
  const db = new DatabaseSync(path.join(dataDir, lockName));
  try {
    db.exec('PRAGMA busy_timeout=30000');
    db.exec('CREATE TABLE IF NOT EXISTS import_lock (id INTEGER PRIMARY KEY)');
    db.exec('BEGIN EXCLUSIVE');
    try { return await work(); }
    finally { if (db.isTransaction) db.exec('ROLLBACK'); }
  } finally { db.close(); }
}

async function syncFile(file) {
  const handle = await open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function verifySnapshot(file, kind) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    inspectSchema(db, kind);
    const result = db.prepare('PRAGMA integrity_check').get();
    if (result.integrity_check !== 'ok') throw Error(kind + ' rollback snapshot failed integrity check');
  } finally { db.close(); }
}

function liveDocument(db) {
  const entries = Object.fromEntries(db.prepare('SELECT key,value FROM main.entries').all()
    .map(({ key, value }) => [key, JSON.parse(value)]));
  const alerts = db.prepare('SELECT rule FROM main.alerts WHERE rule IS NOT NULL ORDER BY rowid DESC').all()
    .map(({ rule }) => JSON.parse(rule));
  const preferenceRows = db.prepare('SELECT key,value FROM prefs.preference_cells WHERE value IS NOT NULL ORDER BY key').all();
  return exportProfile(
    { snapshot: () => ({ 'wickline.alerts': alerts, ...entries }) },
    { snapshot: () => ({ entries: preferenceRows.map(({ key, value }) => [key, JSON.parse(value)]) }) },
  );
}

/**
 * Call only after the web server and alert worker have stopped writing and their
 * profile/preference connections are closed. Recover any pending import before
 * reopening either database. The on-disk rollback marker makes a crash before
 * the final acknowledgement recover to the prior pair of database snapshots.
 */
export async function applyPortableImportOffline(options) {
  return options.lockHeld
    ? applyPortableImportUnlocked(options)
    : withImportLock(options.dataDir, () => applyPortableImportUnlocked(options));
}

async function applyPortableImportUnlocked({ dataDir, profileFile, plan, now = Date.now,
  onRollbackReady, onMarkerPublished }) {
  if (plan.mode === 'replace' && typeof plan.generationFence !== 'string') {
    throw Error('Replace requires a profile generation fence for stale browser edits');
  }
  const marker = path.join(dataDir, journalName);
  const rollback = path.join(dataDir, rollbackName);
  await stat(marker).then(() => { throw Error('Recover the pending import before starting another'); },
    error => { if (error.code !== 'ENOENT') throw error; });
  await stat(rollback).then(() => { throw Error('An import rollback directory already exists'); },
    error => { if (error.code !== 'ENOENT') throw error; });
  const preferencesFile = path.join(dataDir, 'preferences.sqlite');
  const stage = path.join(dataDir, '.wickline-import-stage-' + randomUUID());
  await mkdir(stage, { mode: 0o700 });
  let marked = false;
  try {
    for (const [kind, source] of [['profile', profileFile], ['preferences', preferencesFile]]) {
      const db = new DatabaseSync(source, { readOnly: true });
      try { await backup(db, path.join(stage, kind + '.sqlite')); }
      finally { db.close(); }
      await verifySnapshot(path.join(stage, kind + '.sqlite'), kind);
      await syncFile(path.join(stage, kind + '.sqlite'));
    }
    const markerPayload = path.join(stage, 'marker.json');
    const markerHandle = await open(markerPayload, 'wx', 0o600);
    try {
      await markerHandle.writeFile(JSON.stringify({ profileFile: path.resolve(profileFile) }));
      await markerHandle.sync();
    } finally { await markerHandle.close(); }
    await syncFile(stage);
    await rename(stage, rollback);
    await syncFile(dataDir);
    await onRollbackReady?.();
    // The marker hardlinks an already synced complete file. It is absent or
    // valid after a crash, never a partially written JSON document.
    await link(path.join(rollback, 'marker.json'), marker);
    marked = true;
    await syncFile(dataDir);
    await onMarkerPublished?.();

    const db = new DatabaseSync(profileFile);
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL');
      if (db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete') {
        throw Error('Profile database is still in use');
      }
      db.prepare('ATTACH DATABASE ? AS prefs').run(preferencesFile);
      db.exec('PRAGMA prefs.synchronous=FULL');
      if (db.prepare('PRAGMA prefs.journal_mode=DELETE').get().journal_mode !== 'delete') {
        throw Error('Preferences database is still in use');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        if (JSON.stringify(liveDocument(db).profile) !== plan.source) {
          throw Error('Import preview is stale. Preview the current profile again.');
        }
        const versionKey = '\0profile-version';
        const versionRow = db.prepare('SELECT value FROM main.entries WHERE key=?').get(versionKey);
        const version = versionRow ? JSON.parse(versionRow.value) : { instance: randomUUID(), revision: 0 };
        if (plan.mode === 'replace' && plan.generationFence !== version.instance) {
          throw Error('Profile generation changed since replace preview');
        }
        if (plan.mode === 'replace') {
          db.exec("DELETE FROM main.entries WHERE key='wickline.watchlist' OR key LIKE 'wickline.drawings.%'");
          db.exec('DELETE FROM main.alerts');
          db.exec('DELETE FROM prefs.preference_cells');
        }
        db.prepare('INSERT OR REPLACE INTO main.entries VALUES (?,?)')
          .run('wickline.watchlist', JSON.stringify(plan.next.watchlist));
        const putEntry = db.prepare('INSERT OR REPLACE INTO main.entries VALUES (?,?)');
        for (const [symbol, drawings] of Object.entries(plan.next.drawings)) {
          putEntry.run('wickline.drawings.' + symbol, JSON.stringify(drawings));
        }
        const putAlert = db.prepare('INSERT OR IGNORE INTO main.alerts(id,rule,armed) VALUES (?,?,?)');
        for (const rule of plan.next.alerts) putAlert.run(rule.id, JSON.stringify(rule), now());
        if (plan.operationId) {
          db.prepare('INSERT OR IGNORE INTO main.applied(id) VALUES (?)').run('import-' + plan.operationId);
        }
        const putCell = db.prepare('INSERT OR REPLACE INTO prefs.preference_cells VALUES (?,?)');
        for (const [key, value] of Object.entries(plan.next.preferences)) putCell.run(key, JSON.stringify(value));
        db.prepare('INSERT OR REPLACE INTO main.entries VALUES (?,?)').run(versionKey, JSON.stringify({
          instance: plan.mode === 'replace' ? randomUUID() : version.instance,
          revision: version.revision + 1,
          requireGeneration: plan.mode === 'replace' || version.requireGeneration === true,
        }));
        if (plan.mode === 'replace') {
          db.prepare('UPDATE prefs.preference_version SET instance=?, revision=0').run(randomUUID());
          db.prepare('INSERT OR IGNORE INTO prefs.preference_edits(id) VALUES (?)').run('restore-fence');
        } else {
          db.exec('UPDATE prefs.preference_version SET revision=revision+1');
        }
        db.exec('COMMIT');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    } finally { db.close(); }
    await rm(marker);
    await syncFile(dataDir);
    await rm(rollback, { recursive: true });
    await syncFile(dataDir);
    marked = false;
  } finally {
    if (!marked) await rm(stage, { recursive: true, force: true });
  }
}

export async function recoverPortableImport(dataDir, expectedProfileFile, { lockHeld = false } = {}) {
  return lockHeld
    ? recoverPortableImportUnlocked(dataDir, expectedProfileFile)
    : withImportLock(dataDir, () => recoverPortableImportUnlocked(dataDir, expectedProfileFile));
}

async function recoverPortableImportUnlocked(dataDir, expectedProfileFile) {
  const marker = path.join(dataDir, journalName);
  let metadata;
  try { metadata = JSON.parse(await readFile(marker, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // A crash before publishing the marker left only an unused snapshot.
    await rm(path.join(dataDir, rollbackName), { recursive: true, force: true });
    return false;
  }
  const rollback = path.join(dataDir, rollbackName);
  const files = [
    ['profile', metadata.profileFile],
    ['preferences', path.join(dataDir, 'preferences.sqlite')],
  ];
  if (typeof metadata.profileFile !== 'string' || !path.isAbsolute(metadata.profileFile) ||
      (expectedProfileFile && metadata.profileFile !== path.resolve(expectedProfileFile))) {
    throw Error('Invalid import recovery marker');
  }
  for (const [kind] of files) await verifySnapshot(path.join(rollback, kind + '.sqlite'), kind);
  for (const [kind, target] of files) {
    const temp = target + '.wickline-restore';
    await copyFile(path.join(rollback, kind + '.sqlite'), temp);
    await syncFile(temp);
    await rm(target + '-wal', { force: true });
    await rm(target + '-shm', { force: true });
    await rename(temp, target);
  }
  await rm(marker);
  await syncFile(dataDir);
  await rm(rollback, { recursive: true });
  await syncFile(dataDir);
  return true;
}

/**
 * Keep one validated preview in memory until the owner confirms it. A restart
 * discards it. The offline coordinator rechecks the source state under its
 * transaction, so expiration and concurrent edits both fail safely.
 */
export function createImportPreviewSession({ ttlMs = 10 * 60 * 1000, clock = Date.now } = {}) {
  let pending;
  return {
    preview(portable, current, mode) {
      const plan = planPortableImport(portable, current, mode);
      const token = randomUUID();
      pending = { token, plan, expires: clock() + ttlMs };
      return {
        token,
        mode,
        counts: plan.preview,
        conflicts: plan.conflicts,
      };
    },
    get(token) {
      if (typeof token !== 'string' || !pending || pending.token !== token || clock() >= pending.expires) {
        throw validationError('Import preview expired. Preview the file again.');
      }
      return pending.plan;
    },
    consume(token) {
      const plan = this.get(token);
      pending = undefined;
      return plan;
    },
    clear() { pending = undefined; },
  };
}
