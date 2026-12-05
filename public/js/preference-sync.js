import { cells, changes, preferenceKeys, unpack } from './shared-preferences.js';
import { newId } from './uuid.js';

const prefix = 'wickline.preferences.pending.';
const instanceKey = 'wickline.preferences.instance';
const acknowledgementKey = 'wickline.preferences.lastAcknowledgement';
const ordered = () => performance.timeOrigin + performance.now();

// Storage is per origin. Each pending write has its own key, including across tabs.
// The server acknowledges each write once; closing a tab never discards an unacknowledged edit.
export function preferenceSync({ storage, request, apply, warn, id = newId }) {
  let enabled = !!storage.getItem(instanceKey);
  let stopped = false, busy = false, version = '';
  const outstanding = () => Object.keys(storage).filter(key => key.startsWith(prefix));
  function queue(entries, seed = false) {
    if (!entries.length) return;
    const edit = { id: id(), order: ordered(), entries, seed };
    storage.setItem(prefix + edit.id, JSON.stringify(edit));
  }
  function record(key, previous, value) {
    if (enabled && preferenceKeys.includes(key)) queue(changes(key, previous, value));
  }
  async function flush() {
    const edits = outstanding().map(key => JSON.parse(storage.getItem(key))).filter(Boolean);
    for (const edit of edits.sort((a, b) => a.order - b.order)) {
      await request(edit);
      // Signal every successful POST before dropping its pending entry, including retries.
      storage.setItem(acknowledgementKey, id());
      storage.removeItem(prefix + edit.id);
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
      enabled = true;
      if (storage.getItem(instanceKey) !== snapshot.instance) {
        const entries = preferenceKeys.flatMap(key =>
          Object.entries(cells(key, JSON.parse(storage.getItem('wickline.' + key) || 'null'))));
        queue(entries, true);
        storage.setItem(instanceKey, snapshot.instance);
        await flush();
        acknowledgement = storage.getItem(acknowledgementKey);
        snapshot = await request(null, '');
        if (acknowledgement !== storage.getItem(acknowledgementKey)) { version = ''; return; }
      }
      // A user edit during the network request must be acknowledged before applying the remote view.
      if (outstanding().length) { version = ''; return; }
      const changed = [];
      for (const [key, value] of Object.entries(unpack(snapshot.entries))) {
        const raw = JSON.stringify(value);
        if (raw === storage.getItem('wickline.' + key)) continue;
        storage.setItem('wickline.' + key, raw);
        changed.push(key);
      }
      version = snapshot.instance + '/' + snapshot.revision;
      if (changed.length) apply(changed);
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
