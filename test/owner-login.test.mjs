// Drive the same request guard used by the HTTP server, with a real bcrypt hash and SQLite file.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { hashSync } from 'bcryptjs';
import { openOwnerLogin } from '../lib/owner-login.mjs';

const day = 86400000;
const secret = 'fixture password';
const hash = hashSync(secret, 4);
const dir = mkdtempSync(path.join(tmpdir(), 'wickline-login-'));
const db = path.join(dir, 'sessions.sqlite');
let time = Date.now(), login = openOwnerLogin(db, hash, () => time);
function request(url, { fields, cookie = '', host = 'localhost', origin = 'https://' + host, accept = '*/*', agent = 'Macintosh Chrome' } = {}) {
  const req = Object.assign(Readable.from(fields ? [Buffer.from(new URLSearchParams(fields).toString())] : []),
    { url, method: fields ? 'POST' : 'GET', headers: { host, origin, cookie, accept,
      'user-agent': agent, 'content-type': 'application/x-www-form-urlencoded' } });
  const res = Object.assign(new EventEmitter(), {
    writeHead(status, headers) { Object.assign(this, { status, headers }); },
    end(body) { this.body = body; },
    destroy() { this.destroyed = true; this.emit('close'); },
  });
  return login.protect((_, response) => { response.writeHead(200, {}); response.end('private'); })(req, res).then(() => res);
}
async function signIn(remember = false, agent) {
  const r = await request('/account/login', { fields: { username: 'owner', password: secret, ...(remember ? { remember: 'yes' } : {}) }, agent });
  assert.equal(r.status, 303);
  const header = r.headers['Set-Cookie'];
  assert.match(header, /^__Host-wickline-session=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict/);
  assert.equal(header.includes('Max-Age=2592000'), remember);
  return header.split(';')[0];
}
try {
  assert.throws(() => openOwnerLogin(db, ''));
  for (const url of ['/api/profile', '/api/preferences', '/api/health', '/api/yahoo/stream', '/js/app.js', '/account/sessions']) {
    assert.equal((await request(url)).status, 401);
  }
  assert.equal((await request('/', { accept: 'text/html' })).headers.Location, '/account/login');
  const form = await request('/account/login');
  assert.match(form.body, /autocomplete="current-password"/);
  assert.match(form.body, /Remember this browser for 30 days/);
  for (const host of ['wickline.localhost', 'alis-macbook-air.local']) {
    const page = await request('/account/login', { host });
    assert.equal(page.headers['Referrer-Policy'], 'same-origin');
    const credentials = { username: 'owner', password: secret };
    for (const origin of ['null', 'https://elsewhere.test']) {
      assert.equal((await request('/account/login', { host, fields: credentials, origin })).status, 403);
    }
    const signedIn = await request('/account/login', { host, fields: credentials });
    assert.equal(signedIn.status, 303);
    const cookie = signedIn.headers['Set-Cookie'].split(';')[0];
    assert.equal((await request(signedIn.headers.Location, { host, cookie })).status, 200);
  }
  const fields = { username: 'owner', password: 'wrong' };
  assert.equal((await request('/account/login', { fields })).status, 401);
  assert.equal((await request('/account/login', { fields, origin: 'https://elsewhere.test' })).status, 403);
  const mac = await signIn(true), phone = await signIn(true, 'iPhone Safari'), session = await signIn();
  assert.notEqual(mac, phone);
  login.close(); login = openOwnerLogin(db, hash, () => time);
  assert.equal((await request('/api/profile', { cookie: mac })).status, 200);
  const manager = await request('/account/sessions', { cookie: mac });
  assert.match(manager.body, /Chrome on Mac.*this browser/s);
  const phoneId = manager.body.match(/Safari on iPhone[\s\S]*?name="id" value="([a-f0-9]+)"/)[1];
  assert(!manager.body.includes(phone.split('=')[1]));
  const stream = await request('/api/yahoo/stream', { cookie: phone });
  assert.equal((await request('/account/revoke', { cookie: mac, fields: { id: phoneId }, origin: 'https://elsewhere.test' })).status, 403);
  assert.equal((await request('/account/revoke', { cookie: mac, fields: { id: phoneId } })).status, 303);
  assert.equal(stream.destroyed, true);
  assert.equal((await request('/api/profile', { cookie: phone })).status, 401);
  assert.equal((await request('/api/profile', { cookie: mac })).status, 200);
  time += day / 2;
  assert.equal((await request('/api/profile', { cookie: session })).status, 401);
  time += 29.5 * day - 1;
  assert.equal((await request('/api/profile', { cookie: mac })).status, 200);
  time++;
  assert.equal((await request('/api/profile', { cookie: mac })).status, 401);
  const current = await signIn(true);
  const id = (await request('/account/sessions', { cookie: current })).body.match(/name="id" value="([a-f0-9]+)"/)[1];
  const logout = await request('/account/revoke', { cookie: current, fields: { id } });
  assert.match(logout.headers['Set-Cookie'], /Max-Age=0/);
  assert.equal((await request('/api/profile', { cookie: current })).status, 401);
  const old = await signIn(true);
  login.close(); login = openOwnerLogin(db, hashSync('new fixture', 4), () => time);
  assert.equal((await request('/api/profile', { cookie: old })).status, 401);
  for (let i = 0; i < 10; i++) assert.equal((await request('/account/login', { fields })).status, 401);
  assert.equal((await request('/account/login', { fields })).status, 429);
  console.log('Owner login passed access, expiry, restart, revocation, stream termination, logout and password rotation checks.');
} finally {
  login.close();
  rmSync(dir, { recursive: true, force: true });
}
