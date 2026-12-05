import { DatabaseSync } from 'node:sqlite';

import { alertStore, validAlert } from './server-alerts.mjs';

export function openProfile(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS applied (id TEXT PRIMARY KEY);`);
  const seen = db.prepare('SELECT 1 FROM applied WHERE id=?');
  const mark = db.prepare('INSERT INTO applied VALUES (?)');
  const read = db.prepare('SELECT value FROM entries WHERE key=?');
  const write = db.prepare('INSERT OR REPLACE INTO entries VALUES (?,?)');
  const alerts = alertStore(db);
  return {
    alerts,
    snapshot() {
      return { 'wickline.alerts': alerts.rules(), ...Object.fromEntries(db.prepare('SELECT key,value FROM entries').all()
        .map(row => [row.key, JSON.parse(row.value)])) };
    },
    apply({ id, key, before, after, importing = false }) {
      const watch = key === 'wickline.watchlist';
      const isAlerts = key === 'wickline.alerts';
      const valid = item => isAlerts ? validAlert(item) : watch ? typeof item === 'string' : item && typeof item.id === 'string' && typeof item.type === 'string';
      if (typeof key !== 'string' || (!isAlerts && !watch && !/^wickline\.drawings\..{1,200}$/.test(key)) ||
          typeof id !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(id) ||
          ![before, after].every(list => Array.isArray(list) && list.every(valid))) {
        throw Object.assign(new Error('Invalid profile edit'), { status: 400 });
      }
      const identity = item => watch ? item : item.id;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (isAlerts && !seen.get(id)) {
          alerts.edit(before, after);
          mark.run(id);
        } else if (!seen.get(id)) {
          const current = JSON.parse(read.get(key)?.value || '[]');
          const old = new Map(before.map(item => [identity(item), item]));
          const next = new Set(after.map(identity));
          const items = new Map(current.map(item => [identity(item), item]));
          for (const previous of old.keys()) if (!next.has(previous)) items.delete(previous);
          for (const item of after) {
            const k = identity(item);
            if (importing && items.has(k)) continue;
            if (JSON.stringify(old.get(k)) !== JSON.stringify(item)) items.set(k, item);
          }
          let result = [...items.values()];
          // Preserve a concurrent reorder unless this edit actually changes order or inserts a symbol.
          const retained = before.filter(item => next.has(identity(item)));
          if (watch && !importing && JSON.stringify(retained) !== JSON.stringify(after)) {
            result = [...after.filter(item => items.has(item)), ...result.filter(item => !next.has(item))];
          }
          write.run(key, JSON.stringify(result));
          mark.run(id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
