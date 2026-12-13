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
  const initial = db.snapshot('');
  assert(initial.version);
  assert.equal(db.snapshot(initial.version), null);
  apply(watch, [], ['§Canada', 'YAHOO:RY.TO'], true);
  const firstRevision = db.snapshot('');
  assert.notEqual(firstRevision.version, initial.version);
  assert.equal(db.snapshot(firstRevision.version), null);
  const alert = { id: 'revision-check', symbol: 'YAHOO:RY.TO', condition: 'up', price: 200,
    active: true, created: Date.now() };
  apply('wickline.alerts', [], [alert]);
  const beforeQuote = db.snapshot('').version;
  const observed = Date.now() + 1;
  db.alerts.observe('YAHOO:RY.TO', { price: 190, time: observed }, observed);
  assert.notEqual(db.snapshot('').version, beforeQuote);
  assert.equal(db.snapshot('').entries['wickline.alerts'][0].active, true);
  apply(watch, [], ['§Crypto', 'COINBASE:BTC-USD'], true);
  assert.deepEqual(db.snapshot()[watch], ['§Canada', 'YAHOO:RY.TO', '§Crypto', 'COINBASE:BTC-USD']);
  const key = 'wickline.drawings.YAHOO:RY.TO';
  const entry = { id: 'a', type: 'arrowUp', p1: { price: 125.4 }, label: 'Breakout' };
  const other = { ...entry, id: 'b' };
  const first = apply(key, [], [entry]);
  apply(key, [], [other]);
  assert.deepEqual(db.snapshot()[key], [entry, other]);
  apply(key, [entry], [{ ...entry, label: 'first writer' }]);
  apply(key, [entry], [{ ...entry, label: 'second writer' }]);
  assert.equal(db.snapshot()[key].find(item => item.id === 'a').label, 'second writer');
  apply(key, [entry], []);
  db.apply(first);
  apply(key, [entry], [{ ...entry, label: 'stale edit' }]);
  assert.deepEqual(db.snapshot()[key], [other]);
  assert.equal(db.snapshot(db.snapshot('').version), null);
  db.close();
  db = openProfile(file);
  assert.deepEqual(db.snapshot()[key], [other]);
  const concurrentWatch = db.snapshot()[watch];
  apply(watch, concurrentWatch, [...concurrentWatch, 'YAHOO:MSFT']);
  apply(watch, concurrentWatch, [...concurrentWatch, 'YAHOO:NVDA']);
  assert(db.snapshot()[watch].includes('YAHOO:MSFT'));
  assert(db.snapshot()[watch].includes('YAHOO:NVDA'));
  const legacy = db.snapshot()[watch];
  const named = [{ id: 'default', name: 'Default', entries: legacy },
    { id: 'crypto', name: 'Crypto', entries: ['BINANCE:BTCUSDT'] }];
  apply(watch, legacy, named);
  assert.deepEqual(db.snapshot()[watch], named);
  const sameSnapshot = db.snapshot()[watch];
  apply(watch, sameSnapshot, sameSnapshot.map(list => list.id === 'default'
    ? { ...list, entries: [...list.entries, 'YAHOO:GOOG'] } : list));
  apply(watch, sameSnapshot, sameSnapshot.map(list => list.id === 'crypto'
    ? { ...list, entries: [...list.entries, 'BINANCE:ETHUSDT'] } : list));
  assert(db.snapshot()[watch][0].entries.includes('YAHOO:GOOG'));
  assert(db.snapshot()[watch][1].entries.includes('BINANCE:ETHUSDT'));
  const sameList = db.snapshot()[watch];
  apply(watch, sameList, sameList.map(list => list.id === 'crypto'
    ? { ...list, entries: [...list.entries, 'BINANCE:SOLUSDT'] } : list));
  apply(watch, sameList, sameList.map(list => list.id === 'crypto'
    ? { ...list, entries: [...list.entries, 'BINANCE:ADAUSDT'] } : list));
  assert(db.snapshot()[watch][1].entries.includes('BINANCE:SOLUSDT'));
  assert(db.snapshot()[watch][1].entries.includes('BINANCE:ADAUSDT'));
  assert.throws(() => apply('wickline.apiKey', [], []));
  const oldInstance = db.snapshot('').version.split('/')[0];
  db.resetGeneration();
  const stale = { id: randomUUID(), key: watch, before: [], after: ['YAHOO:STALE'], instance: oldInstance };
  assert.throws(() => db.apply(stale), error => error.status === 409);
  assert.throws(() => db.apply({ ...first, instance: oldInstance }), error => error.status === 409);
  const fresh = { ...stale, id: randomUUID(), instance: db.snapshot('').version.split('/')[0] };
  db.apply(fresh);
  assert(db.snapshot()[watch][0].entries.includes('YAHOO:STALE'));
  db.apply(fresh);
  assert.equal(db.snapshot()[watch][0].entries.filter(value => value === 'YAHOO:STALE').length, 1);
  const replacedVersion = db.snapshot('').version;
  db.apply({ ...fresh, id: randomUUID(), after: ['YAHOO:NEW'] });
  assert.notEqual(db.snapshot('').version, replacedVersion);
  assert.throws(() => db.apply({ id: randomUUID(), key: watch, before: [], after: ['YAHOO:OLD'] }), error => error.status === 409);
  console.log('Profile migration, concurrent edits, deletion, retry and persistence passed.');
} finally {
  db.close();
  rmSync(temp, { recursive: true, force: true });
}
