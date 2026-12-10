import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, cp, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { openProfile } from '../lib/profile.mjs';
import { openPreferences } from '../lib/shared-preferences.mjs';
import { openOwnerLogin } from '../lib/owner-login.mjs';
import { createBackup, restore, verify } from '../scripts/recovery.mjs';

const tmp = await mkdtemp(path.join(tmpdir(), 'wickline-recovery-'));
const data = path.join(tmp, 'data'), root = path.join(tmp, 'sets');
await mkdir(data);
const profileFile = path.join(data, 'personal.sqlite');
const prefFile = path.join(data, 'preferences.sqlite');
const sessionFile = path.join(data, 'sessions.sqlite');
const profile = openProfile(profileFile);
const prefs = openPreferences(prefFile);
const login = openOwnerLogin(sessionFile, '$2b$04$' + '.'.repeat(53));
const sessions = new DatabaseSync(sessionFile);
const backup = keep => createBackup(data, profileFile, root, keep);
const watch = 'wickline.watchlist';
try {
  const operation = { id: randomUUID(), key: watch, before: [], after: ['§Canada', 'YAHOO:RY.TO'] };
  profile.apply(operation);
  const drawing = { id: 'p1', type: 'hline', p1: { price: 5 } };
  profile.apply({ id: randomUUID(), key: 'wickline.drawings.TEST', before: [], after: [drawing] });
  const rule = { id: 'test', symbol: 'TEST', condition: 'up', active: true, price: 2 };
  profile.apply({ id: randomUUID(), key: 'wickline.alerts', before: [], after: [rule] });
  const now = Date.now() + 10;
  profile.alerts.observe('TEST', { price: 1, time: now }, now);
  profile.alerts.observe('TEST', { price: 2, time: now + 1 }, now + 1);
  prefs.apply({ id: 'fixture-0001', entries: [['theme', 'light']] });
  const token = 'ab'.repeat(32);
  sessions.prepare('INSERT INTO owner_sessions VALUES (?,?,?,?,?)').run('fixture',
    createHash('sha256').update(token).digest('hex'), 'Browser', now, now + 600000);
  async function cookieStatus(auth) {
    const res = { writeHead(status) { this.status = status; }, end() {} };
    await auth.protect(() => res.writeHead(200))({ url: '/api/profile', method: 'GET',
      headers: { host: 'localhost', cookie: '__Host-wickline-session=' + token } }, res);
    return res.status;
  }
  assert.equal(await cookieStatus(login), 200);
  const expected = profile.snapshot();
  const expectedPrefs = prefs.snapshot();
  const expectedQueue = profile.alerts.due(now + 1);
  assert.equal(expectedQueue.length, 1);
  assert((await stat(profileFile + '-wal')).size > 0);
  const first = await backup(2);
  const dest = await restore(first, path.join(tmp, 'restored'));
  const recovered = openProfile(path.join(dest, 'profile.sqlite'));
  const recoveredPrefs = openPreferences(path.join(dest, 'preferences.sqlite'));
  const recoveredSessions = new DatabaseSync(path.join(dest, 'sessions.sqlite'));
  try {
    assert.deepEqual(recovered.snapshot(), expected);
    assert.deepEqual(recoveredPrefs.snapshot(), expectedPrefs);
    assert.deepEqual(recovered.alerts.due(now + 1), expectedQueue);
    recovered.apply({ ...operation, after: ['replayed'] });
    assert.deepEqual(recovered.snapshot()[watch], operation.after);
    assert.equal(recoveredSessions.prepare('SELECT count(*) AS n FROM owner_sessions').get().n, 0);
    assert.equal(sessions.prepare('SELECT count(*) AS n FROM owner_sessions').get().n, 1);
    const restoredLogin = openOwnerLogin(path.join(dest, 'sessions.sqlite'), '$2b$04$' + '.'.repeat(53));
    try { assert.equal(await cookieStatus(restoredLogin), 401); } finally { restoredLogin.close(); }
  } finally { recovered.close(); recoveredPrefs.close(); recoveredSessions.close(); }
  await assert.rejects(restore(first, dest), /already exists/);
  await assert.rejects(backup(0), /retention/);
  const lock = new DatabaseSync(path.join(root, '.wickline-backup-lock.sqlite'));
  try { lock.exec('BEGIN IMMEDIATE'); await assert.rejects(backup(1), /locked/); } finally { lock.close(); }

  // A missing source, malformed schema, and a failed write must preserve the previous set.
  await assert.rejects(createBackup(data, path.join(tmp, 'missing'), root, 1));
  const badFile = path.join(tmp, 'wrong.sqlite');
  new DatabaseSync(badFile).close();
  await assert.rejects(createBackup(data, badFile, root, 1), /missing table/);
  if (process.platform !== 'win32') {
    const limited = spawnSync('/bin/sh', ['-c', 'ulimit -f 1 && exec "$0" scripts/recovery.mjs backup', process.execPath],
      { cwd: new URL('../', import.meta.url), env: { ...process.env, WICKLINE_DATA_DIR: data,
        WICKLINE_PROFILE_DB: profileFile, WICKLINE_BACKUP_DIR: root, WICKLINE_BACKUP_KEEP: '1' } });
    assert(limited.signal || limited.status !== 0);
  }
  await verify(first);
  const broken = path.join(tmp, 'broken');
  await cp(first, broken, { recursive: true });
  await rm(path.join(broken, 'preferences.sqlite'));
  await assert.rejects(restore(broken, path.join(tmp, 'unused')), /contents/);
  await writeFile(path.join(broken, 'preferences.sqlite'), 'damaged');
  await assert.rejects(restore(broken, path.join(tmp, 'unused')), /checksum/);
  await assert.rejects(stat(path.join(tmp, 'unused')), { code: 'ENOENT' });

  // A separate writer always advances profile before preferences. A common snapshot
  // must observe equal counters or exactly one pending preference increment.
  const writer = spawn(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const dbs = process.argv.slice(1).map(file => new DatabaseSync(file));
    dbs[0].prepare('INSERT INTO applied(id) VALUES (?)').run('counter-0');
    const advance = [
      dbs[0].prepare("UPDATE applied SET id='counter-' || (substr(id,9)+1) WHERE id LIKE 'counter-%'"),
      dbs[1].prepare('UPDATE preference_version SET revision=revision+1'),
    ];
    let remaining = 40;
    const timer = setInterval(() => {
      for (const stmt of advance) stmt.run();
      if (--remaining === 0) { clearInterval(timer); for (const db of dbs) db.close(); }
    }, 8);
    console.log('ready');
  `, profileFile, prefFile], { stdio: ['ignore', 'pipe', 'inherit'] });
  const finished = once(writer, 'exit');
  try {
    const [ready] = await once(writer.stdout, 'data');
    assert.equal(ready.toString().trim(), 'ready');
    for (let i = 0; i < 3; i++) {
      const set = await backup(5);
      const counts = ['profile.sqlite', 'preferences.sqlite'].map(name => {
        const db = new DatabaseSync(path.join(set, name), { readOnly: true });
        try {
          if (name === 'profile.sqlite') return db.prepare("SELECT CAST(substr(id,9) AS INTEGER) AS n FROM applied WHERE id LIKE 'counter-%'").get().n;
          return db.prepare('SELECT revision FROM preference_version').get().revision - expectedPrefs.revision;
        } finally { db.close(); }
      });
      assert(counts[0] === counts[1] || counts[0] === counts[1] + 1);
    }
  } finally {
    assert.equal((await finished)[0], 0);
  }

  // Newly committed WAL records belong to the next set. Keep verifies before pruning.
  prefs.apply({ id: 'fixture-0002', entries: [['theme', 'dark']] });
  const second = await backup(1);
  await verify(second);
  assert.equal((await readdir(root)).filter(name => name.startsWith('wickline-')).length, 1);
  await assert.rejects(readFile(path.join(first, 'manifest.json')), { code: 'ENOENT' });
  console.log('Recovery passed online WAL snapshot, restore, session invalidation, queue preservation, failure and retention checks.');
} finally {
  sessions.close(); login.close(); prefs.close(); profile.close();
  await rm(tmp, { recursive: true, force: true });
}
