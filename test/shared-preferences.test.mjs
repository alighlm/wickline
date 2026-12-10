// Run the browser sync client with independent storage for each device and a real SQLite file.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openPreferences } from '../lib/shared-preferences.mjs';
import { preferenceSync } from '../public/js/preference-sync.js';
import { createTemplates } from '../public/js/templates.js';

import { store } from '../public/js/util.js';

class Storage {
  getItem(key) { return this[key] ?? null; }
  setItem(key, value) { this[key] = String(value); }
  removeItem(key) { delete this[key]; }
}
const dir = mkdtempSync(path.join(tmpdir(), 'wickline-preferences-'));
const file = path.join(dir, 'preferences.sqlite');
let db = openPreferences(file);
const original = { preset: 'dusk', custom: { dark: { up: '#112233' }, light: {} } };
function device(storage = new Storage()) {
  const updates = [];
  const get = (key, fallback) => JSON.parse(storage.getItem('wickline.' + key)) ?? fallback;
  let failAfterCommit = false;
  const client = preferenceSync({ storage, apply: keys => updates.push(keys),
    request: async (edit, version) => {
      if (!edit) return db.snapshot(version);
      db.apply(edit);
      if (failAfterCommit) { failAfterCommit = false; throw new Error('Lost acknowledgement'); }
    }, warn: e => assert.equal(e.message, 'Lost acknowledgement') });
  function set(key, value) {
    client.record(key, get(key), value);
    storage.setItem('wickline.' + key, JSON.stringify(value));
  }
  return { storage, get, set, templates: createTemplates({ get, set }), sync: client.sync,
    updates, disconnectAfterCommit: () => { failAfterCommit = true; } };
}

try {
  const mac = device(), phone = device();
  mac.set('theme', 'light');
  mac.set('appearance', original);
  phone.set('appearance', { preset: 'ink' });
  const line = mac.templates.save('drawing', 'Entry', { color: '#ABCDEF', width: 3 }, 'hline');
  const fib = phone.templates.save('drawing', 'Retracement', { fib: { levels: [{ value: 0.5 }] } }, 'fib');
  await mac.sync();
  await phone.sync();
  await mac.sync();
  assert.equal(phone.get('theme'), 'light');
  assert.deepEqual(phone.get('appearance'), original);
  assert.equal(mac.templates.get('drawing', fib.id).name, 'Retracement');
  assert.equal(phone.templates.get('drawing', line.id).data.width, 3);

  // Two users edit separate colors starting with the same old snapshot.
  mac.set('appearance', { ...original, custom: { ...original.custom, dark: { up: '#123456' } } });
  phone.set('appearance', { ...original, custom: { ...original.custom, light: { grid: '#654321' } } });
  phone.set('theme', 'dark');
  phone.templates.setDefaultStyle('hline', { color: '#004488', width: 2 });
  await Promise.all([mac.sync(), phone.sync()]);
  await mac.sync(); await phone.sync();
  assert.deepEqual(mac.get('appearance').custom, { dark: { up: '#123456' }, light: { grid: '#654321' } });
  assert.equal(mac.get('theme'), 'dark');
  assert.deepEqual(mac.templates.defaultStyle('hline'), { color: '#004488', width: 2 });
  assert(mac.updates.some(keys => keys.includes('theme')));

  const stale = device();
  stale.set('drawingTemplates', [line]);
  stale.templates.setDefaultStyle('hline', { width: 1 });
  mac.templates.remove('drawing', line.id);
  mac.templates.setDefaultStyle('hline', null);
  mac.disconnectAfterCommit();
  await mac.sync();
  const reloaded = device(mac.storage);
  await reloaded.sync();
  await stale.sync();
  db.close(); db = openPreferences(file);
  const fresh = device();
  await fresh.sync();
  assert.equal(fresh.templates.get('drawing', line.id), null);
  assert.equal(fresh.templates.defaultStyle('hline'), null);
  assert.equal(fresh.templates.get('drawing', fib.id).name, 'Retracement');
  assert.deepEqual(fresh.get('appearance'), mac.get('appearance'));
  assert.throws(() => db.apply({ id: 'bad-color', entries: [['dark:accent', ['#123456']]] }));
  assert.throws(() => db.apply({ id: 'bad-value', entries: [['default:__proto__', {}]] }));
  // One origin, two tabs. Hold A's GET until B has committed and removed its pending key.
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const slowTab = preferenceSync({ storage: fresh.storage,
    request: async () => {
      const old = db.snapshot();
      entered.resolve();
      await release.promise;
      return old;
    },
    apply: () => assert.fail('An outdated response reached the UI'),
    warn: error => { throw error; },
  });
  const slowRead = slowTab.sync();
  await entered.promise;
  fresh.set('theme', 'light');
  await fresh.sync();
  release.resolve();
  await slowRead;
  // A closes. B now gets 204; no future poll from A should be needed to restore the cache.
  await fresh.sync();
  assert.equal(fresh.get('theme'), 'light');
  // A worker-style revision has no browser POST acknowledgement. A delayed
  // older tab response still must not replace the newer shared cache.
  const oldReadEntered = Promise.withResolvers(), oldReadRelease = Promise.withResolvers();
  const olderTab = preferenceSync({ storage: fresh.storage,
    request: async edit => {
      assert.equal(edit, null);
      const old = db.snapshot();
      oldReadEntered.resolve();
      await oldReadRelease.promise;
      return old;
    },
    apply: () => assert.fail('Older preference snapshot reached the UI'),
    warn: error => { throw error; },
  });
  const oldRead = olderTab.sync();
  await oldReadEntered.promise;
  db.apply({ id: 'worker-like-revision', instance: db.snapshot().instance, entries: [['theme', 'dark']] });
  await fresh.sync();
  oldReadRelease.resolve();
  await oldRead;
  assert.equal(fresh.get('theme'), 'dark');
  const oldInstance = db.snapshot().instance;
  const staleTab = preferenceSync({ storage: fresh.storage,
    request: async (edit, version) => edit ? db.apply(edit) : db.snapshot(version),
    apply: () => {}, warn: error => assert.equal(error.status, 409),
  });
  db.apply({ id: 'pre-reset-receipt', instance: oldInstance, entries: [['theme', 'light']] });
  db.resetGeneration();
  await fresh.sync();
  staleTab.record('theme', 'dark', 'light');
  const stalePending = Object.keys(fresh.storage).find(key => key.startsWith('wickline.preferences.pending.'));
  assert.equal(JSON.parse(fresh.storage.getItem(stalePending)).instance, oldInstance);
  await staleTab.sync();
  assert(Object.keys(fresh.storage).some(key => key.startsWith('wickline.preferences.failed.')));
  assert.throws(() => db.apply({ id: 'pre-reset-receipt', instance: oldInstance, entries: [['theme', 'light']] }),
    error => error.status === 409);
  assert.throws(() => db.apply({ id: 'stale-edit-1', instance: oldInstance, entries: [['theme', 'dark']] }),
    error => error.status === 409);
  db.apply({ id: 'fresh-edit-1', instance: db.snapshot().instance, entries: [['theme', 'dark']] });
  assert.throws(() => db.apply({ id: 'fresh-edit-1', instance: oldInstance, entries: [['theme', 'dark']] }),
    error => error.status === 409);
  assert.equal(Object.fromEntries(db.snapshot().entries).theme, 'dark');
  // A browser at quota may still have room to replace an existing value.
  class FullStorage extends Storage {
    setItem(key, value) {
      if (key.startsWith('wickline.preferences.pending.')) throw new DOMException('Storage full', 'QuotaExceededError');
      super.setItem(key, value);
    }
  }
  const full = new FullStorage();
  full.setItem('wickline.preferences.instance', 'already-enabled');
  full.setItem('wickline.theme', '"light"');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: full });
  try {
    store.preferenceChanged = preferenceSync({ storage: full }).record;
    store.set('theme', 'dark');
    assert.equal(store.get('theme'), 'dark');
  } finally {
    delete store.preferenceChanged;
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
  console.log('Shared preferences passed migration, independent edits, retries, deletion and SQLite restart checks.');
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
