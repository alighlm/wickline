import { openDatabase } from './database.mjs';
import { randomUUID } from 'node:crypto';
import { cleanName, cleanStyle } from '../public/js/templates.js';
import { isColorCell } from '../public/js/shared-preferences.js';
import { record, validStyle, validationError } from './record-validation.mjs';

const validName = name => /^[a-zA-Z0-9_-]{1,100}$/.test(name) && !Object.hasOwn(Object.prototype, name) && name !== 'prototype';
const invalid = message => validationError(message || 'Invalid preference edit');

export function cleanCell(entry) {
  if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') throw invalid();
  const [key, value] = entry;
  if (key === 'theme' && ['dark', 'light'].includes(value)) return entry;
  if (key === 'preset' && ['crimson', 'ember', 'dusk', 'signal', 'ink'].includes(value)) return entry;
  const [kind, name, extra] = key.split(':');
  if (!name || extra !== undefined || !validName(name)) throw invalid();
  if (isColorCell(kind, name) && (value === null || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)))) return entry;
  if (kind !== 'default' && kind !== 'template') throw invalid();
  if (value === null) return entry;
  if (!record(value)) throw invalid();
  if (kind === 'default') {
    if (!validStyle(value)) throw invalid('Invalid drawing default ' + key);
    return [key, cleanStyle(value)];
  }
  if (value.id !== name || typeof value.tool !== 'string' || !validName(value.tool) ||
      typeof value.name !== 'string' || !cleanName(value.name) || !validStyle(value.data)) throw invalid('Invalid drawing template ' + key);
  return [key, { id: name, name: cleanName(value.name), tool: value.tool, data: cleanStyle(value.data), at: Number(value.at) || 0 }];
}

export function openPreferences(file) {
  const db = openDatabase(file, 'preferences');
  const insert = db.prepare('INSERT OR IGNORE INTO preference_cells VALUES (?,?)');
  const update = db.prepare('INSERT OR REPLACE INTO preference_cells VALUES (?,?)');
  return {
    snapshot(known) {
      const { instance, revision } = db.prepare('SELECT * FROM preference_version').get();
      if (known === instance + '/' + revision) return null;
      const rows = db.prepare('SELECT * FROM preference_cells WHERE value IS NOT NULL ORDER BY key').all();
      return { instance, revision, reset: !!db.prepare("SELECT 1 FROM preference_edits WHERE id='restore-fence'").get(),
        entries: rows.map(row => [row.key, JSON.parse(row.value)]) };
    },
    apply(edit) {
      if (!edit || typeof edit.id !== 'string' || !/^[a-z0-9-]{8,100}$/i.test(edit.id) ||
          !Array.isArray(edit.entries) || edit.entries.length > 1000) throw invalid();
      const keys = new Set();
      const entries = edit.entries.map(entry => {
        const cleaned = cleanCell(entry);
        if (keys.has(cleaned[0])) throw invalid('Duplicate preference key ' + cleaned[0]);
        keys.add(cleaned[0]);
        return cleaned;
      });
      db.exec('BEGIN IMMEDIATE');
      try {
        const instance = db.prepare('SELECT instance FROM preference_version').get().instance;
        if (db.prepare("SELECT 1 FROM preference_edits WHERE id='restore-fence'").get() &&
            edit.instance !== instance) {
          throw Object.assign(new Error('Preferences were replaced. Recover this pending edit manually.'), { status: 409 });
        }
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
    resetGeneration() {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE preference_version SET instance=?, revision=0').run(randomUUID());
        db.prepare("INSERT OR IGNORE INTO preference_edits VALUES ('restore-fence')").run();
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); },
  };
}
