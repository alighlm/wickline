import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openProfile } from '../lib/profile.mjs';
import { openPreferences } from '../lib/shared-preferences.mjs';
import { exportProfile, validatePortableProfile, previewPortableProfile } from '../lib/profile-export.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'wickline-records-'));
const profileFile = path.join(dir, 'profile.sqlite');
const prefsFile = path.join(dir, 'preferences.sqlite');
const profile = openProfile(profileFile);
const prefs = openPreferences(prefsFile);
const key = 'wickline.drawings.YAHOO:RY.TO';
const edit = (key, before, after, id = randomUUID()) => profile.apply({ id, key, before, after });
try {
  const pt = { time: 1710000000, price: 123.45 };
  const drawings = [
    { id: 'line', type: 'hline', p1: { price: 123.45 } },
    { id: 'vertical', type: 'vline', p1: { time: pt.time } },
    { id: 'channel', type: 'channel', p1: pt, p2: pt, p3: pt },
    { id: 'fib', type: 'fib', p1: pt, p2: pt, fib: { levels: [{ value: 0.5, color: '#ABCDEF', on: true }] } },
    { id: 'marker', type: 'arrowUp', p1: { price: 2 } },
    { id: 'position', type: 'long', p1: pt, p2: pt, p3: { price: 90 } },
  ];
  edit(key, [], drawings);
  edit('wickline.watchlist', [], ['§Canada', 'YAHOO:RY.TO', '§Crypto', 'COINBASE:BTC-USD']);
  assert.equal(profile.snapshot()[key].length, drawings.length);
  const many = Array.from({ length: 2500 }, (_, i) => ({ id: 'line-' + i, type: 'hline', p1: { price: i } }));
  edit('wickline.drawings.MANY', [], many);
  assert.equal(profile.snapshot()['wickline.drawings.MANY'].length, many.length);

  const bad = [
    [...drawings, drawings[0]],
    [{ id: 'bad', type: 'hline', p1: { time: pt.time } }],
    [{ id: 'bad', type: 'channel', p1: pt, p2: pt }],
    [{ id: 'bad', type: 'trend', p1: pt, p2: { time: 1, price: 'NaN' } }],
    [{ id: 'bad', type: 'trend', p1: pt, p2: { time: 1, price: 2 }, unknown: true }],
    [{ id: 'bad', type: 'fib', p1: pt, p2: pt, fib: { levels: [{ value: Infinity }] } }],
  ];
  const receipts = new DatabaseSync(profileFile);
  for (const after of bad) {
    const id = randomUUID();
    assert.throws(() => edit(key, drawings, after, id), error => error.status === 400);
    assert.equal(receipts.prepare('SELECT 1 FROM applied WHERE id=?').get(id), undefined);
    assert.deepEqual(profile.snapshot()[key], drawings);
  }
  assert.throws(() => edit('wickline.watchlist', [], ['YAHOO:AAPL', 'YAHOO:AAPL']), /duplicate/);
  assert.throws(() => edit('wickline.watchlist', [], ['§']), /invalid/);
  assert.throws(() => edit('wickline.alerts', [], [{ id: 'bad', symbol: 'YAHOO:AAPL', condition: 'up', price: 1, active: true, created: 'yesterday' }]), /invalid/);

  // The old server stored this drawing. Its unrelated sibling can still be added or removed.
  const legacy = { id: 'old', type: 'trend', p1: { price: 1 } };
  receipts.prepare('INSERT OR REPLACE INTO entries VALUES (?,?)').run(key, JSON.stringify([legacy]));
  edit(key, [legacy], [legacy, drawings[0]]);
  assert.equal(profile.snapshot()[key].length, 2);
  edit(key, [legacy, drawings[0]], [drawings[0]]);
  assert.deepEqual(profile.snapshot()[key], [drawings[0]]);
  receipts.close();

  const theme = { id: 'valid-0001', entries: [['theme', 'light']] };
  prefs.apply(theme);
  assert.throws(() => prefs.apply({ id: 'bad-00001', entries: [['theme', 'dark'], ['theme', 'light']] }), /Duplicate/);
  assert.throws(() => prefs.apply({ id: 'bad-00002', entries: [['default:hline', { width: Infinity }]] }), /Invalid/);
  assert.equal(prefs.snapshot().revision, 1);
  const unrecognized = new DatabaseSync(prefsFile);
  unrecognized.prepare('INSERT INTO preference_cells VALUES (?,?)').run('provider:token', '"secret"');
  unrecognized.close();
  const exported = exportProfile(profile, prefs, '2026-01-01T00:00:00.000Z');
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.profile.preferences.theme, 'light');
  assert.equal(exported.profile.preferences['provider:token'], undefined);
  assert(!JSON.stringify(exported).includes('secret'));
  assert.deepEqual(exported.profile.drawings['YAHOO:RY.TO'], [drawings[0]]);
  assert.deepEqual(validatePortableProfile(exported), exported.profile);
  const preview = previewPortableProfile(exported, exported);
  assert.deepEqual(preview.incoming, preview.existing);
  assert.equal(preview.incoming.drawings, 2501);
  assert.equal(preview.incoming.watchlist, 4);
  const duplicate = structuredClone(exported);
  duplicate.profile.alerts = [{ id: 'a', symbol: 'YAHOO:AAPL', condition: 'up', price: 1, active: true },
    { id: 'a', symbol: 'YAHOO:AAPL', condition: 'up', price: 1, active: true }];
  assert.throws(() => validatePortableProfile(duplicate), /Duplicate alert/);
  const unsafe = structuredClone(exported);
  unsafe.profile.preferences['provider:token'] = 'secret';
  assert.throws(() => validatePortableProfile(unsafe), /Invalid preference key/);
  console.log('Persistent record validation passed.');
} finally {
  prefs.close(); profile.close();
  rmSync(dir, { recursive: true, force: true });
}
