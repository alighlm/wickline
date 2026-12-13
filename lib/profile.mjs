import { openDatabase } from './database.mjs';
import { randomUUID } from 'node:crypto';

import { alertStore, validAlert } from './server-alerts.mjs';
import { record, recordId, validDrawing, validWatchEntry, validWatchlistRecord, validationError } from './record-validation.mjs';
import { mergeWatchlists } from '../public/js/watchlist.js';

export function openProfile(file) {
  const db = openDatabase(file, 'profile');
  const seen = db.prepare('SELECT 1 FROM applied WHERE id=?');
  const mark = db.prepare('INSERT INTO applied VALUES (?)');
  const read = db.prepare('SELECT value FROM entries WHERE key=?');
  const write = db.prepare('INSERT OR REPLACE INTO entries VALUES (?,?)');
  const versionKey = '\0profile-version';
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!read.get(versionKey)) write.run(versionKey, JSON.stringify({ instance: randomUUID(), revision: 0 }));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  const version = () => JSON.parse(read.get(versionKey).value);
  const bump = () => {
    const current = version();
    write.run(versionKey, JSON.stringify({ ...current, revision: current.revision + 1 }));
  };
  const alerts = alertStore(db, bump);
  return {
    alerts,
    snapshot(known) {
      const current = version();
      const token = current.instance + '/' + current.revision;
      if (known != null && known === token) return null;
      const entries = { 'wickline.alerts': alerts.rules(), ...Object.fromEntries(db.prepare('SELECT key,value FROM entries WHERE key<>?').all(versionKey)
        .map(row => [row.key, JSON.parse(row.value)])) };
      return known == null ? entries : { version: token, entries };
    },
    apply(edit) {
      if (!record(edit)) throw validationError('Invalid profile edit');
      const { id, key, before, after, importing = false } = edit;
      const watch = key === 'wickline.watchlist';
      const isAlerts = key === 'wickline.alerts';
      if (typeof key !== 'string' || (!watch && !isAlerts && !/^wickline\.drawings\.[^\s<>]{1,200}$/.test(key)) ||
          typeof id !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(id) ||
          !Array.isArray(before) || !Array.isArray(after) || typeof importing !== 'boolean') {
        throw validationError('Invalid profile edit');
      }
      const validIdentity = item => watch ? typeof item === 'string' || record(item) && recordId(item.id) : record(item) && recordId(item.id);
      for (const [name, list] of [['before', before], ['after', after]]) {
        const seenIds = new Set();
        for (const [index, item] of list.entries()) {
          if (!validIdentity(item)) throw validationError(key + ' ' + name + '[' + index + '] has an invalid identity');
          const identity = watch ? typeof item === 'string' ? item : item.id : item.id;
          if (seenIds.has(identity)) throw validationError(key + ' ' + name + ' has duplicate identity ' + identity);
          seenIds.add(identity);
          if (name === 'before' && !watch) continue;
          if (watch && name === 'after' && !(typeof item === 'string' ? validWatchEntry(item) || before.includes(item) : validWatchlistRecord(item))) {
            throw validationError(key + ' ' + name + '[' + index + '] is invalid');
          }
        }
      }
      // A legacy item carried through unchanged remains readable and removable.
      if (!watch) {
        const old = new Map(before.map(item => [item.id, item]));
        for (const [index, item] of after.entries()) {
          if (JSON.stringify(old.get(item.id)) === JSON.stringify(item)) continue;
          if (isAlerts ? !validAlert(item) : !validDrawing(item)) {
            throw validationError(key + ' after[' + index + '] is invalid');
          }
        }
      }
      const identity = item => watch ? typeof item === 'string' ? item : item.id : item.id;
      db.exec('BEGIN IMMEDIATE');
      try {
        const currentVersion = version();
        if (currentVersion.requireGeneration && edit.instance !== currentVersion.instance) {
          throw Object.assign(new Error('Profile was replaced. Recover this pending edit manually.'), { status: 409 });
        }
        if (isAlerts && !seen.get(id)) {
          alerts.edit(before, after);
          mark.run(id);
          bump();
        } else if (!seen.get(id)) {
          const current = JSON.parse(read.get(key)?.value || '[]');
          const old = new Map(before.map(item => [identity(item), item]));
          const next = new Set(after.map(identity));
          const items = new Map(current.map(item => [identity(item), item]));
          for (const previous of old.keys()) if (!next.has(previous)) items.delete(previous);
          for (const item of after) {
            const k = identity(item);
            if (importing && items.has(k)) continue;
            // A stale edit of a drawing that another client deleted must not recreate it.
            if (!watch && old.has(k) && !items.has(k)) continue;
            if (JSON.stringify(old.get(k)) !== JSON.stringify(item)) items.set(k, item);
          }
          const multiWatch = watch && (current.some(item => typeof item !== 'string') || after.some(item => typeof item !== 'string'));
          let result = multiWatch
            ? mergeWatchlists(current, before, after, importing) : [...items.values()];
          // Preserve a concurrent reorder unless this edit actually changes order or inserts a symbol.
          const retained = before.filter(item => next.has(identity(item)));
          if (watch && !multiWatch && !importing && JSON.stringify(retained) !== JSON.stringify(after)) {
            result = [...after.filter(item => items.has(item)), ...result.filter(item => !next.has(item))];
          }
          write.run(key, JSON.stringify(result));
          mark.run(id);
          bump();
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    resetGeneration() {
      db.exec('BEGIN IMMEDIATE');
      try {
        write.run(versionKey, JSON.stringify({ instance: randomUUID(), revision: 0, requireGeneration: true }));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
