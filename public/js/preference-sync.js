import { cells, changes, preferenceKeys, unpack } from './shared-preferences.js';
import { newId } from './uuid.js';

const prefix = 'wickline.preferences.pending.';
const instanceKey = 'wickline.preferences.instance';
const appliedVersionKey = 'wickline.preferences.appliedVersion';
const acknowledgementKey = 'wickline.preferences.lastAcknowledgement';
const failedPrefix = 'wickline.preferences.failed.';
const ordered = () => performance.timeOrigin + performance.now();

// Storage is per origin. Each pending write has its own key, including across tabs.
// The server acknowledges each write once; closing a tab never discards an unacknowledged edit.
export function preferenceSync({ storage, request, apply, warn, id = newId }) {
  let enabled = !!storage.getItem(instanceKey);
  let tabInstance = storage.getItem(instanceKey);
  let stopped = false, busy = false, version = '';
  const outstanding = () => Object.keys(storage).filter(key => key.startsWith(prefix));
  function queue(entries, seed = false, instance = tabInstance) {
    if (!entries.length) return;
    const edit = { id: id(), order: ordered(), entries, seed, instance };
    storage.setItem(prefix + edit.id, JSON.stringify(edit));
  }
  function record(key, previous, value) {
    if (enabled && preferenceKeys.includes(key)) queue(changes(key, previous, value));
  }
  async function flush() {
    const edits = outstanding().map(key => JSON.parse(storage.getItem(key))).filter(Boolean);
    for (const edit of edits.sort((a, b) => a.order - b.order)) {
      try {
        await request(edit);
        // Signal every successful POST before dropping its pending entry, including retries.
        storage.setItem(acknowledgementKey, id());
        storage.removeItem(prefix + edit.id);
      } catch (error) {
        if (![400, 409, 413].includes(error.status)) throw error;
        storage.setItem(failedPrefix + edit.id, JSON.stringify({ edit, reason: error.message }));
        storage.removeItem(prefix + edit.id);
        warn(error);
      }
    }
  }
  async function sync() {
    if (busy || stopped) return;
    busy = true;
    try {
      if (enabled) await flush();
      let acknowledgement = storage.getItem(acknowledgementKey);
      let snapshot = await request(null, version);
      if (acknowledgement !== storage.getItem(acknowledgementKey)) { version = ''; return; }
      if (!snapshot) return;
      const applied = storage.getItem(appliedVersionKey);
      if (applied) {
        const [appliedInstance, appliedRevision] = applied.split('/');
        if ((snapshot.instance === appliedInstance && snapshot.revision < Number(appliedRevision)) ||
            (snapshot.instance !== appliedInstance && snapshot.instance === tabInstance)) {
          version = '';
          return;
        }
      }
      enabled = true;
      if (tabInstance !== snapshot.instance) {
        const entries = preferenceKeys.flatMap(key =>
          Object.entries(cells(key, JSON.parse(storage.getItem('wickline.' + key) || 'null'))));
        if (!snapshot.reset) queue(entries, true, snapshot.instance);
        await flush();
        acknowledgement = storage.getItem(acknowledgementKey);
        snapshot = await request(null, '');
        if (acknowledgement !== storage.getItem(acknowledgementKey)) { version = ''; return; }
      }
      const commit = () => {
        // Recheck after waiting for another tab's snapshot commit.
        if (acknowledgement !== storage.getItem(acknowledgementKey) || outstanding().length) {
          version = '';
          return;
        }
        const latest = storage.getItem(appliedVersionKey);
        if (latest) {
          const [latestInstance, latestRevision] = latest.split('/');
          if ((snapshot.instance === latestInstance && snapshot.revision < Number(latestRevision)) ||
              (snapshot.instance !== latestInstance && snapshot.instance === tabInstance)) {
            version = '';
            return;
          }
        }
        const changed = [];
        for (const [key, value] of Object.entries(unpack(snapshot.entries))) {
          const raw = JSON.stringify(value);
          if (raw === storage.getItem('wickline.' + key)) continue;
          storage.setItem('wickline.' + key, raw);
          changed.push(key);
        }
        version = snapshot.instance + '/' + snapshot.revision;
        tabInstance = snapshot.instance;
        storage.setItem(instanceKey, tabInstance);
        storage.setItem(appliedVersionKey, version);
        if (changed.length) apply(changed);
      };
      if (globalThis.navigator?.locks?.request) await navigator.locks.request('wickline-preference-snapshot', commit);
      else commit();
    } catch (error) {
      if (error.status === 404 && !enabled) stopped = true;
      else if (enabled) warn(error);
    } finally { busy = false; }
  }
  return { record, sync };
}

export async function preferenceRequest(edit, version) {
  const headers = { 'X-Wickline': '1' };
  if (version) headers['X-Wickline-Version'] = version;
  if (edit) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/preferences', { method: edit ? 'POST' : 'GET',
    headers, body: edit ? JSON.stringify(edit) : undefined, cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error('Preference sync returned HTTP ' + response.status), { status: response.status });
  if (response.status === 204) return null;
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Object.assign(new Error('No preference service on this origin'), { status: 404 });
  }
  return response.json();
}
