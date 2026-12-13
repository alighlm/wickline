import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

class Storage {
  getItem(key) { return this[key] ?? null; }
  setItem(key, value) { this[key] = String(value); }
  removeItem(key) { delete this[key]; }
}
const storage = new Storage();
const notices = [];
globalThis.localStorage = storage;
globalThis.document = {
  createElement: () => ({ style: {}, hidden: false, children: [], setAttribute() {}, append(...nodes) { this.children.push(...nodes); }, click() {} }),
  body: { append(element) { notices.push(element); } },
  hidden: false,
};
const listeners = new Map();
globalThis.window = {
  addEventListener(type, callback) { (listeners.get(type) || listeners.set(type, []).get(type)).push(callback); },
  dispatchEvent() {},
};
globalThis.StorageEvent = class { constructor(type, init) { Object.assign(this, init, { type }); } };
globalThis.location = { replace() { throw Error('Unexpected sign-in redirect'); } };
let locked = Promise.resolve();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true, locks: {
  request(_name, callback) {
    const next = locked.then(callback);
    locked = next.catch(() => {});
    return next;
  },
} } });
const originalInterval = globalThis.setInterval;
globalThis.setInterval = () => 1;

let revision = 0, offline = false, badId, instance = 'instance', fenced = false;
let delayedGet;
const state = { 'wickline.watchlist': [], 'wickline.alerts': [] };
const accepted = new Set();
const getVersion = () => instance + '/' + revision;
globalThis.fetch = async (_url, options) => {
  if (offline) throw Error('Offline');
  if (options.method === 'POST') {
    const edit = JSON.parse(options.body);
    if (edit.id === badId) return Response.json({ error: 'Invalid' }, { status: 400 });
    if (fenced && edit.instance !== instance) return Response.json({ error: 'Stale generation' }, { status: 409 });
    if (!accepted.has(edit.id)) {
      accepted.add(edit.id);
      const current = state[edit.key] || [];
      const old = new Set(edit.before);
      const next = new Set(edit.after);
      state[edit.key] = [...current.filter(item => !old.has(item) || next.has(item)),
        ...edit.after.filter(item => !current.includes(item))];
      revision++;
    }
    return Response.json({ saved: true });
  }
  const response = options.headers['X-Wickline-Version'] === getVersion()
    ? new Response(null, { status: 204 })
    : Response.json({ version: getVersion(), entries: structuredClone(state) });
  if (delayedGet) {
    const delayed = delayedGet;
    delayedGet = null;
    delayed.started.resolve();
    await delayed.release.promise;
  }
  return response;
};

globalThis.__testSequence = 0;
const source = (await readFile(new URL('../public/js/profile-client.js', import.meta.url), 'utf8'))
  .replace("import { newId } from './uuid.js';",
    "const newId = () => (++globalThis.__testSequence).toString(16).padStart(32, '0');")
  .replace("await import('./app.js');", 'await Promise.resolve();') + '\nexport { sync, refresh };';
const loadTab = async () => {
  const module = await import('data:text/javascript,' + encodeURIComponent(source) + '#' + Math.random());
  await new Promise(resolve => setImmediate(resolve));
  return { module, save: window.wicklineSaveProfile };
};

try {
  const a = await loadTab();
  const b = await loadTab();
  assert.equal(notices.length, 2);
  offline = true;
  a.save('wickline.watchlist', JSON.stringify(['YAHOO:AAPL']));
  b.save('wickline.watchlist', JSON.stringify(['YAHOO:MSFT']));
  storage.setItem('wickline.watchlist', JSON.stringify(['YAHOO:AAPL', 'YAHOO:MSFT']));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Object.keys(storage).filter(key => key.startsWith('wickline.profile.pending.')).length, 2);
  offline = false;
  await a.module.sync();
  await b.module.sync();
  assert.deepEqual(new Set(state['wickline.watchlist']), new Set(['YAHOO:AAPL', 'YAHOO:MSFT']));
  assert.equal(Object.keys(storage).filter(key => key.startsWith('wickline.profile.pending.')).length, 0);
  assert(storage.getItem('wickline.profile.lastSuccess'));
  assert.match(notices[0].children[0].textContent, /Synced at/);

  // A permanently rejected edit is retained for download, while a later edit is saved.
  a.save('wickline.watchlist', JSON.stringify(['YAHOO:AAPL', 'YAHOO:MSFT', 'YAHOO:BAD']));
  badId = JSON.parse(storage.getItem(Object.keys(storage).find(key => key.startsWith('wickline.profile.pending.')))).id;
  a.save('wickline.watchlist', JSON.stringify(['YAHOO:AAPL', 'YAHOO:MSFT', 'YAHOO:NVDA']));
  await a.module.sync();
  assert(Object.keys(storage).some(key => key.startsWith('wickline.profile.failed.')));
  assert(state['wickline.watchlist'].includes('YAHOO:NVDA'));
  assert.equal(notices[0].hidden, false);
  assert.equal(notices[0].children[1].hidden, false);

  // A delayed old response must not overwrite a newer snapshot applied by B.
  state['wickline.watchlist'] = ['YAHOO:OLDER'];
  revision++;
  delayedGet = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const held = delayedGet;
  const oldRead = a.module.sync();
  await held.started.promise;
  state['wickline.watchlist'] = ['YAHOO:NEWER'];
  revision++;
  await b.module.sync();
  held.release.resolve();
  await oldRead;
  assert.deepEqual(JSON.parse(storage.getItem('wickline.watchlist')), ['YAHOO:NEWER']);

  storage.setItem('wickline.drawings.YAHOO:OLD', JSON.stringify([{ id: 'stale' }]));
  revision++;
  delayedGet = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const preRestoreRead = delayedGet;
  const staleRead = b.module.sync();
  await preRestoreRead.started.promise;
  a.save('wickline.watchlist', JSON.stringify(['YAHOO:OLD']));
  instance = 'restored';
  fenced = true;
  revision = 0;
  state['wickline.watchlist'] = ['YAHOO:NEW'];
  await a.module.sync();
  preRestoreRead.release.resolve();
  await staleRead;
  assert.equal(storage.getItem('wickline.drawings.YAHOO:OLD'), null);
  assert(Object.keys(storage).filter(key => key.startsWith('wickline.profile.failed.')).length >= 2);
  assert.deepEqual(state['wickline.watchlist'], ['YAHOO:NEW']);
  // B has not read the replacement. Shared storage now names its generation,
  // but B's edit must still carry B's older, tab-local generation.
  b.save('wickline.watchlist', JSON.stringify(['YAHOO:OLD']));
  await b.module.sync();
  assert.deepEqual(state['wickline.watchlist'], ['YAHOO:NEW']);

  // An offline reload can still open the cached app and queue recoverable work.
  offline = true;
  const reloaded = await loadTab();
  assert.equal(typeof reloaded.save, 'function');
  reloaded.save('wickline.watchlist', JSON.stringify(['YAHOO:NEW', 'YAHOO:NVDA']));
  assert(Object.keys(storage).some(key => key.startsWith('wickline.profile.pending.')));
  offline = false;
  await reloaded.module.sync();
  assert(state['wickline.watchlist'].includes('YAHOO:NVDA'));
  console.log('Profile client passed offline retry, shared-tab queue and permanent failure recovery.');
} finally {
  globalThis.setInterval = originalInterval;
}
