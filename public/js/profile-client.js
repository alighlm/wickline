// Browser entry point when the server enables a shared SQLite profile.
import { newId } from './uuid.js';

const watch = 'wickline.watchlist';
const pendingPrefix = 'wickline.profile.pending.';
const imported = 'wickline.profile.imported.v1';
const shared = key => key === watch || key.startsWith('wickline.drawings.');
let serial = 0;
let running = false;

const notice = document.createElement('aside');
notice.setAttribute('role', 'status');
Object.assign(notice.style, { position: 'fixed', bottom: '2rem', left: '1rem',
  zIndex: '10000', background: '#282828', color: '#fff', padding: '8px' });
notice.hidden = true;
document.body.append(notice);
function status(message) {
  notice.hidden = !message;
  notice.textContent = message;
}

function enqueue(key, before, after, importing = false) {
  const id = newId();
  const order = Date.now() + (++serial % 1000) / 1000;
  localStorage.setItem(pendingPrefix + id, JSON.stringify({ id, key, before, after, importing, order }));
}
async function request(edit) {
  const response = await fetch('/api/profile', {
    method: edit ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(10000),
    headers: { 'X-Wickline': '1', 'Content-Type': 'application/json' },
    body: edit ? JSON.stringify(edit) : undefined,
  });
  if (response.status === 401) location.replace('/account/login');
  if (!response.ok) throw new Error('Profile request failed: ' + response.status);
  return response.json();
}
const pending = () => Object.keys(localStorage).filter(key => key.startsWith(pendingPrefix));
async function sync() {
  if (running) return;
  running = true;
  try {
    const edits = pending().map(key => JSON.parse(localStorage.getItem(key))).filter(Boolean);
    for (const edit of edits.sort((a, b) => a.order - b.order)) {
      await request(edit);
      localStorage.removeItem(pendingPrefix + edit.id);
    }
    const snapshot = await request();
    // A local edit can arrive while the snapshot is in flight.
    if (pending().length) return;
    for (const [key, value] of Object.entries(snapshot)) {
      const raw = JSON.stringify(value);
      if (localStorage.getItem(key) === raw) continue;
      localStorage.setItem(key, raw);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }));
    }
    status('');
  } finally { running = false; }
}

function refresh() {
  sync().catch(() => status('Profile sync unavailable. Pending changes will retry.'));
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
  await sync();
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
