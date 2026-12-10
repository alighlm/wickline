// Browser entry point when the server enables a shared SQLite profile.
import { newId } from './uuid.js';

const watch = 'wickline.watchlist';
const pendingPrefix = 'wickline.profile.pending.';
const imported = 'wickline.profile.imported.v1';
const failedPrefix = 'wickline.profile.failed.';
const acknowledged = 'wickline.profile.lastAcknowledgement';
const instanceKey = 'wickline.profile.instance';
const appliedVersionKey = 'wickline.profile.appliedVersion';
const lastSuccessKey = 'wickline.profile.lastSuccess';
const shared = key => key === watch || key.startsWith('wickline.drawings.');
let serial = 0;
let running = false;
let version = '';
// Keep this tab's generation separate from localStorage, which other tabs update.
let tabInstance = localStorage.getItem(instanceKey);
let retryAt = 0;
let failures = 0;

const notice = document.createElement('aside');
notice.setAttribute('role', 'status');
Object.assign(notice.style, { position: 'fixed', bottom: '2rem', left: '1rem',
  zIndex: '10000', background: '#282828', color: '#fff', padding: '8px' });
notice.hidden = true;
const statusText = document.createElement('span');
const recover = document.createElement('button');
recover.type = 'button';
recover.textContent = 'Download failed edits';
recover.hidden = true;
recover.style.marginLeft = '8px';
recover.onclick = () => {
  const edits = Object.keys(localStorage).filter(key => key.startsWith(failedPrefix))
    .map(key => JSON.parse(localStorage.getItem(key))).filter(Boolean);
  const url = URL.createObjectURL(new Blob([JSON.stringify(edits, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'wickline-failed-edits.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
notice.append(statusText, recover);
document.body.append(notice);
function status(message) {
  notice.hidden = !message;
  statusText.textContent = message;
  recover.hidden = !Object.keys(localStorage).some(key => key.startsWith(failedPrefix));
}

function enqueue(key, before, after, importing = false) {
  const id = newId();
  const order = Date.now() + (++serial % 1000) / 1000;
  localStorage.setItem(pendingPrefix + id, JSON.stringify({ id, key, before, after, importing, order, instance: tabInstance }));
}
async function request(edit) {
  const headers = { 'X-Wickline': '1', 'Content-Type': 'application/json' };
  if (!edit) headers['X-Wickline-Version'] = version;
  const response = await fetch('/api/profile', {
    method: edit ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(10000),
    headers,
    body: edit ? JSON.stringify(edit) : undefined,
  });
  if (response.status === 401) location.replace('/account/login');
  if (!response.ok) throw Object.assign(new Error('Profile request failed: ' + response.status), { status: response.status });
  return response.status === 204 ? null : response.json();
}
const pending = () => Object.keys(localStorage).filter(key => key.startsWith(pendingPrefix));
async function sync() {
  if (running) return;
  running = true;
  if (pending().length || !version) status('Synchronizing profile… ' + pending().length + ' pending.');
  try {
    const edits = pending().map(key => JSON.parse(localStorage.getItem(key))).filter(Boolean);
    for (const edit of edits.sort((a, b) => a.order - b.order)) {
      try {
        await request(edit);
        localStorage.setItem(acknowledged, newId());
        localStorage.removeItem(pendingPrefix + edit.id);
      } catch (error) {
        if (![400, 409, 413].includes(error.status)) throw error;
        localStorage.setItem(failedPrefix + edit.id, JSON.stringify({ edit, reason: error.message }));
        localStorage.removeItem(pendingPrefix + edit.id);
      }
    }
    const acknowledgement = localStorage.getItem(acknowledged);
    const response = await request();
    const commit = () => {
      if (acknowledgement !== localStorage.getItem(acknowledged) || pending().length) {
        version = '';
        return;
      }
      if (!response) {
        failures = 0;
        retryAt = 0;
        localStorage.setItem(lastSuccessKey, String(Date.now()));
        const failedCount = Object.keys(localStorage).filter(key => key.startsWith(failedPrefix)).length;
        status(failedCount ? failedCount + ' profile changes need review.' :
          'Synced at ' + new Date(Number(localStorage.getItem(lastSuccessKey))).toLocaleTimeString());
        return;
      }
      const snapshot = response.entries || response;
      const incomingInstance = response.version?.split('/')[0];
      const applied = localStorage.getItem(appliedVersionKey);
      if (response.version && applied) {
        const [appliedInstance, appliedRevision] = applied.split('/');
        const incomingRevision = Number(response.version.split('/')[1]);
        if ((incomingInstance === appliedInstance && incomingRevision < Number(appliedRevision)) ||
            (incomingInstance !== appliedInstance && incomingInstance === tabInstance)) {
          version = '';
          return;
        }
      }
      if (incomingInstance && localStorage.getItem(instanceKey) !== incomingInstance) {
        for (const key of Object.keys(localStorage).filter(key => key.startsWith('wickline.drawings.') && !(key in snapshot))) {
          localStorage.removeItem(key);
          window.dispatchEvent(new StorageEvent('storage', { key, newValue: null }));
        }
      }
      for (const [key, value] of Object.entries(snapshot)) {
        const raw = JSON.stringify(value);
        if (localStorage.getItem(key) === raw) continue;
        localStorage.setItem(key, raw);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }));
      }
      if (response.version) {
        version = response.version;
        tabInstance = incomingInstance;
        localStorage.setItem(instanceKey, version.split('/')[0]);
        localStorage.setItem(appliedVersionKey, version);
      }
      failures = 0;
      retryAt = 0;
      localStorage.setItem(lastSuccessKey, String(Date.now()));
      const failedCount = Object.keys(localStorage).filter(key => key.startsWith(failedPrefix)).length;
      status(failedCount ? failedCount + ' profile changes need review.' :
        'Synced at ' + new Date(Number(localStorage.getItem(lastSuccessKey))).toLocaleTimeString());
    };
    if (navigator.locks?.request) await navigator.locks.request('wickline-profile-snapshot', commit);
    else commit();
  } catch (error) {
    failures++;
    retryAt = Date.now() + Math.min(60000, 1000 * 2 ** Math.min(failures, 6));
    throw error;
  } finally { running = false; }
}

function refresh() {
  if (Date.now() < retryAt) return;
  sync().catch(() => {
    const count = pending().length;
    status((navigator.onLine ? 'Profile sync unavailable.' : 'Offline.') +
      ' ' + count + ' pending changes. Retrying soon.');
  });
}

async function start() {
  if (!localStorage.getItem(imported)) {
    for (const key of Object.keys(localStorage).filter(shared)) {
      enqueue(key, [], JSON.parse(localStorage.getItem(key)), true);
    }
    localStorage.setItem(imported, '1');
  }
  if (!localStorage.getItem('wickline.profile.alerts-imported')) {
    enqueue('wickline.alerts', [], JSON.parse(localStorage.getItem('wickline.alerts') || '[]'), true);
    localStorage.setItem('wickline.profile.alerts-imported', '1');
  }
  try { await sync(); }
  catch (error) {
    if (error.status && error.status < 500) throw error;
    status('Offline profile. Local changes will sync when the connection returns.');
  }
  window.wicklineSaveProfile = (key, value) => {
    const previous = localStorage.getItem(key);
    if (previous === value) return;
    try {
      enqueue(key, JSON.parse(previous || '[]'), JSON.parse(value));
      queueMicrotask(refresh);
    } catch (error) {
      status('Could not queue this change. Check browser storage before closing Wickline.');
      throw error;
    }
  };
  await import('./app.js');
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, 3000);
}
start().catch(error => status('Could not open the shared profile. Reload to retry. ' + error.message));
