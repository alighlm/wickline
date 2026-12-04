import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openProfile } from '../lib/profile.mjs';

const temp = mkdtempSync(path.join(tmpdir(), 'wickline-profile-'));
const file = path.join(temp, 'profile.sqlite');
let db = openProfile(file);
const apply = (key, before, after, importing = false) => {
  const edit = { id: randomUUID(), key, before, after, importing };
  db.apply(edit);
  return edit;
};
try {
  const watch = 'wickline.watchlist';
  apply(watch, [], ['§Canada', 'YAHOO:RY.TO'], true);
  apply(watch, [], ['§Crypto', 'COINBASE:BTC-USD'], true);
  assert.deepEqual(db.snapshot()[watch], ['§Canada', 'YAHOO:RY.TO', '§Crypto', 'COINBASE:BTC-USD']);
  const key = 'wickline.drawings.YAHOO:RY.TO';
  const entry = { id: 'a', type: 'arrowUp', p1: { price: 125.4 }, label: 'Breakout' };
  const other = { ...entry, id: 'b' };
  const first = apply(key, [], [entry]);
  apply(key, [], [other]);
  assert.deepEqual(db.snapshot()[key], [entry, other]);
  apply(key, [entry], []);
  db.apply(first);
  db.close();
  db = openProfile(file);
  assert.deepEqual(db.snapshot()[key], [other]);
  assert.throws(() => apply('wickline.apiKey', [], []));
  console.log('Profile migration, concurrent edits, deletion, retry and persistence passed.');
} finally {
  db.close();
  rmSync(temp, { recursive: true, force: true });
}
