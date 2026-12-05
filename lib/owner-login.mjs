import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { compare } from 'bcryptjs';

const day = 86400000;
const cookieName = '__Host-wickline-session';
const cookie = (value, age = '') => cookieName + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict' + age;
const digest = value => createHash('sha256').update(value).digest('hex');
const esc = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function page(title, contents) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Wickline</title><style>
:root{color-scheme:light dark;font:1rem/1.5 system-ui,sans-serif}body{margin:8vh auto;padding:0 1.25rem;max-width:30rem}h1{line-height:1.2}
form,label{display:grid;gap:.4rem}form{gap:1rem}input,button{font:inherit;padding:.55rem}button{cursor:pointer}.check{display:block}li{margin:1rem 0}p[role=alert]{font-weight:600}
</style></head><body><main><h1>${title}</h1>${contents}</main></body></html>`;
}

function signIn(error = '') {
  return page('Sign in to Wickline', (error ? '<p role="alert">' + esc(error) + '</p>' : '') + `
<form action="/account/login" method="post">
<label>Username<input name="username" autocomplete="username" value="owner" required></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<label class="check"><input type="checkbox" name="remember" value="yes"> Remember this browser for 30 days</label>
<button>Sign in</button></form>`);
}

function browserName(agent = '') {
  const os = /iPad/.test(agent) ? 'iPad' : /iPhone/.test(agent) ? 'iPhone' : /Android/.test(agent) ? 'Android' :
    /Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : 'device';
  const browser = /Edg/.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox' :
    /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : 'Browser';
  return browser + ' on ' + os;
}

function sessionsPage(rows, current) {
  const items = rows.map(row => `<li><strong>${esc(row.label)}</strong>${row.id === current ? ' (this browser)' : ''}
    <br>Signed in ${new Date(row.created).toISOString()} · Expires ${new Date(row.expires).toISOString()}
    <form action="/account/revoke" method="post"><input type="hidden" name="id" value="${esc(row.id)}">
    <button>${row.id === current ? 'Sign out' : 'Revoke session'}</button></form></li>`).join('');
  return page('Signed-in browsers', '<a href="/">Return to Wickline</a><ul>' + items + '</ul>');
}

async function form(req) {
  if ((req.headers['content-type'] || '').split(';')[0] !== 'application/x-www-form-urlencoded') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

export function openOwnerLogin(file, hash, now = Date.now) {
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash || '')) throw new Error('Set a valid WICKLINE_PASSWORD_HASH');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS owner_sessions (
    id TEXT PRIMARY KEY, token_digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS owner_credential (fingerprint TEXT NOT NULL);`);
  // Changing the configured bcrypt hash invalidates every old session on startup.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT fingerprint FROM owner_credential').get()?.fingerprint !== digest(hash)) {
      db.exec('DELETE FROM owner_sessions; DELETE FROM owner_credential');
      db.prepare('INSERT INTO owner_credential VALUES (?)').run(digest(hash));
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }

  let attempts = [], checking = false;
  const streams = new Map();
  const lookup = db.prepare('SELECT id, expires FROM owner_sessions WHERE token_digest=? AND expires>?');
  function end(res, code, html = '', headers = {}) {
    res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers });
    res.end(html);
  }
  const redirect = (res, location, headers) => end(res, 303, '', { Location: location, ...headers });

  async function handle(req, res, next) {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const post = req.method === 'POST';
    if (post && req.headers.origin !== 'https://' + req.headers.host) return end(res, 403);
    const token = /(?:^|;\s*)__Host-wickline-session=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    const current = token && lookup.get(digest(token), now());
    if (pathname === '/account/login') {
      if (current) return redirect(res, '/');
      if (req.method === 'GET') return end(res, 200, signIn());
      if (!post) return end(res, 405);
      const fields = await form(req);
      if (!fields) return end(res, 400);
      attempts = attempts.filter(time => time > now() - 60000);
      if (checking || attempts.length >= 10) return end(res, 429, signIn('Try again in a minute.'), { 'Retry-After': '60' });
      attempts.push(now());
      checking = true;
      let verified;
      try {
        verified = fields.get('username') === 'owner' && await compare(fields.get('password') || '', hash);
      } finally { checking = false; }
      if (!verified) return end(res, 401, signIn('Incorrect username or password.'));
      attempts = [];
      const remembered = fields.get('remember') === 'yes';
      const lifetime = remembered ? 30 * day : day / 2;
      const issued = now(), secret = randomBytes(32).toString('hex');
      db.prepare('DELETE FROM owner_sessions WHERE expires<=?').run(issued);
      db.prepare('INSERT INTO owner_sessions VALUES (?,?,?,?,?)').run(randomBytes(16).toString('hex'),
        digest(secret), browserName(req.headers['user-agent']), issued, issued + lifetime);
      return redirect(res, '/', { 'Set-Cookie': cookie(secret, remembered ? '; Max-Age=' + lifetime / 1000 : '') });
    }
    if (!current) {
      if (req.method === 'GET' && !pathname.startsWith('/api/') && req.headers.accept?.includes('text/html')) {
        return redirect(res, '/account/login');
      }
      return end(res, 401);
    }
    if (pathname === '/account/sessions' && req.method === 'GET') {
      const rows = db.prepare('SELECT id,label,created,expires FROM owner_sessions WHERE expires>? ORDER BY created DESC').all(now());
      return end(res, 200, sessionsPage(rows, current.id));
    }
    if (pathname === '/account/revoke' && post) {
      const id = (await form(req))?.get('id');
      if (!id || !/^[0-9a-f]{32}$/.test(id)) return end(res, 400);
      db.prepare('DELETE FROM owner_sessions WHERE id=?').run(id);
      for (const response of streams.get(id) || []) response.destroy();
      return id === current.id ? redirect(res, '/account/login', { 'Set-Cookie': cookie('', '; Max-Age=0') })
        : redirect(res, '/account/sessions');
    }
    if (pathname.startsWith('/account/')) return end(res, 404);
    if (pathname === '/api/yahoo/stream') {
      // Streaming responses must also stop when the browser is revoked or expires.
      const open = streams.get(current.id) || new Set();
      streams.set(current.id, open);
      open.add(res);
      // A 30-day timeout exceeds Node's single-timer limit. Recheck at most daily.
      let timer;
      function scheduleExpiry() {
        const remaining = current.expires - now();
        if (remaining <= 0) res.destroy();
        else timer = setTimeout(scheduleExpiry, Math.min(remaining, day)).unref();
      }
      scheduleExpiry();
      res.once('close', () => {
        clearTimeout(timer);
        open.delete(res);
        if (!open.size) streams.delete(current.id);
      });
    }
    return next(req, res);
  }
  return { protect: next => (req, res) => handle(req, res, next).catch(() => {
    if (!res.headersSent) end(res, 500); else res.destroy();
  }), close: () => db.close() };
}
