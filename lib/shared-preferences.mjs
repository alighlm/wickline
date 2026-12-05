import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { cleanName, cleanStyle } from '../public/js/templates.js';
import { isColorCell } from '../public/js/shared-preferences.js';

const validName = name => /^[a-zA-Z0-9_-]{1,100}$/.test(name) && !Object.hasOwn(Object.prototype, name) && name !== 'prototype';
const invalid = () => Object.assign(new Error('Invalid preference edit'), { status: 400 });

function cleanCell(entry) {
  if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') throw invalid();
  const [key, value] = entry;
  if (key === 'theme' && ['dark', 'light'].includes(value)) return entry;
  if (key === 'preset' && ['crimson', 'ember', 'dusk', 'signal', 'ink'].includes(value)) return entry;
  const [kind, name, extra] = key.split(':');
  if (!name || extra !== undefined || !validName(name)) throw invalid();
  if (isColorCell(kind, name) && (value === null || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)))) return entry;
  if (kind !== 'default' && kind !== 'template') throw invalid();
  if (value === null) return entry;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  if (kind === 'default') return [key, cleanStyle(value)];
  if (value.id !== name || typeof value.tool !== 'string' || !validName(value.tool) ||
      typeof value.name !== 'string' || !cleanName(value.name) || !value.data) throw invalid();
  return [key, { id: name, name: cleanName(value.name), tool: value.tool, data: cleanStyle(value.data), at: Number(value.at) || 0 }];
}

export function openPreferences(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS preference_cells (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS preference_edits (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS preference_version (instance TEXT, revision INTEGER);`);
  if (!db.prepare('SELECT 1 FROM preference_version').get()) {
    db.prepare('INSERT INTO preference_version VALUES (?,0)').run(randomUUID());
  }
  const insert = db.prepare('INSERT OR IGNORE INTO preference_cells VALUES (?,?)');
  const update = db.prepare('INSERT OR REPLACE INTO preference_cells VALUES (?,?)');
  return {
    snapshot(known) {
      const { instance, revision } = db.prepare('SELECT * FROM preference_version').get();
      if (known === instance + '/' + revision) return null;
      const rows = db.prepare('SELECT * FROM preference_cells WHERE value IS NOT NULL ORDER BY key').all();
      return { instance, revision, entries: rows.map(row => [row.key, JSON.parse(row.value)]) };
    },
    apply(edit) {
      if (!edit || typeof edit.id !== 'string' || !/^[a-z0-9-]{8,100}$/i.test(edit.id) ||
          !Array.isArray(edit.entries) || edit.entries.length > 1000) throw invalid();
      const entries = edit.entries.map(cleanCell);
      db.exec('BEGIN IMMEDIATE');
      try {
        if (db.prepare('INSERT OR IGNORE INTO preference_edits VALUES (?)').run(edit.id).changes) {
          const seeded = db.prepare("SELECT 1 FROM preference_cells WHERE key='theme'").get();
          for (const [key, value] of entries) {
            if (edit.seed && seeded && !key.startsWith('template:') && !key.startsWith('default:')) continue;
            // A tombstone prevents an old browser from importing a deleted template or default.
            (edit.seed ? insert : update).run(key, value === null ? null : JSON.stringify(value));
          }
          db.exec('UPDATE preference_version SET revision=revision+1');
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
