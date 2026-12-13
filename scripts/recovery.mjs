// Operator CLI for the personal Compose deployment. No network or application credentials required.
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { inspectSchema } from '../lib/database.mjs';

const files = ['sessions.sqlite', 'profile.sqlite', 'preferences.sqlite'];
const format = 'wickline-sqlite-backup-v1';
const setName = /^wickline-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f-]{36}$/;

async function syncFile(file) {
  const fd = await open(file, 'r');
  try { await fd.sync(); } finally { await fd.close(); }
}

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function checkDatabase(file, name) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA integrity_check').all();
    if (result.length !== 1 || result[0].integrity_check !== 'ok') throw Error(name + ' failed integrity_check');
    inspectSchema(db, path.basename(name, '.sqlite'));
  } finally { db.close(); }
}

// All initial reads precede all pinned reads. If no connection saw a commit in its
// interval, all three snapshots existed at the instant between the two passes.
function pinSnapshots(sources) {
  const version = db => db.prepare('PRAGMA data_version').get().data_version;
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = sources.map(version);
    for (const db of sources) {
      db.exec('BEGIN');
      db.prepare('SELECT count(*) FROM sqlite_schema').get();
    }
    if (sources.every((db, i) => version(db) === before[i])) return;
    for (const db of sources) db.exec('ROLLBACK');
  }
  throw Error('Could not establish a consistent snapshot during writes. Retry backup.');
}

async function snapshot(data, profile, stage) {
  const sources = [];
  try {
    for (const name of files) {
      const db = new DatabaseSync(name === 'profile.sqlite' ? profile : path.join(data, name), { readOnly: true });
      sources.push(db);
      db.exec('PRAGMA busy_timeout=3000');
    }
    pinSnapshots(sources);
    for (const [i, name] of files.entries()) {
      const target = path.join(stage, name);
      await backup(sources[i], target);
      sources[i].exec('ROLLBACK');
      // Publish self-contained files. Release the session reader first as it may use a rollback journal.
      const copy = new DatabaseSync(target);
      try { copy.exec('PRAGMA journal_mode=DELETE'); } finally { copy.close(); }
    }
  } finally { for (const db of sources) db.close(); }
}

async function manifest(dir) {
  const entry = path.join(dir, 'manifest.json');
  if (!(await lstat(entry)).isFile()) throw Error('Expected a regular manifest file');
  const m = JSON.parse(await readFile(entry, 'utf8'));
  if (m.format !== format || Object.keys(m.files || {}).length !== files.length ||
      !files.every(name => /^[a-f0-9]{64}$/.test(m.files[name]))) throw Error('Invalid backup manifest');
  const names = await readdir(dir);
  if (names.length !== files.length + 1 || !files.every(name => names.includes(name))) throw Error('Unexpected backup contents');
  return m;
}

export async function verify(dir) {
  const m = await manifest(dir);
  for (const name of files) {
    const file = path.join(dir, name);
    if (!(await lstat(file)).isFile() || await checksum(file) !== m.files[name]) throw Error(name + ' checksum mismatch');
    checkDatabase(file, name);
  }
  return m;
}

export async function createBackup(data, profile, root, keep) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw Error('Backup retention must be a positive integer');
  await mkdir(root, { recursive: true, mode: 0o700 });
  root = await realpath(root);
  const rel = path.relative(await realpath(data), root);
  if (rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep))) throw Error('Choose a backup directory outside the data directory');

  // Serialize publication and pruning, including multiple operator invocations. SQLite releases the lock on exit.
  const lock = new DatabaseSync(path.join(root, '.wickline-backup-lock.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    const stage = await mkdtemp(path.join(root, '.partial-'));
    try {
      await snapshot(data, profile, stage);
      const hashes = {};
      for (const name of files) {
        const file = path.join(stage, name);
        hashes[name] = await checksum(file);
        await syncFile(file);
      }
      const created = new Date().toISOString();
      await writeFile(path.join(stage, 'manifest.json'), JSON.stringify({ format, created, files: hashes }, null, 2) + '\n', { mode: 0o600 });
      await verify(stage);
      await syncFile(path.join(stage, 'manifest.json'));
      await syncFile(stage);
      const dest = path.join(root, 'wickline-' + created.replace(/[:.]/g, '-') + '-' + randomUUID());
      await rename(stage, dest);
      await syncFile(root);
      const older = (await readdir(root, { withFileTypes: true }))
        .filter(e => e.isDirectory() && setName.test(e.name) && path.join(root, e.name) !== dest)
        .map(e => e.name).sort().reverse();
      for (const old of older.slice(keep - 1)) {
        const candidate = path.join(root, old);
        await manifest(candidate); // Never recursively prune an unfamiliar directory.
        const retired = path.join(root, '.retired-' + randomUUID());
        await rename(candidate, retired);
        await rm(retired, { recursive: true });
      }
      await syncFile(root);
      return dest;
    } finally { await rm(stage, { recursive: true, force: true }); }
  } finally { lock.close(); }
}

export async function restore(dir, target) {
  target = path.resolve(target);
  try { await lstat(target); throw Error('Restore destination already exists'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const m = await manifest(dir);
  const stage = await mkdtemp(path.join(path.dirname(target), '.restore-'));
  try {
    for (const name of files) {
      const source = path.join(dir, name);
      if (!(await lstat(source)).isFile()) throw Error('Invalid backup member ' + name);
      const copy = path.join(stage, name);
      await copyFile(source, copy);
      if (await checksum(copy) !== m.files[name]) throw Error(name + ' checksum mismatch');
      checkDatabase(copy, name);
    }
    const sessions = new DatabaseSync(path.join(stage, 'sessions.sqlite'));
    try { sessions.exec('DELETE FROM owner_sessions'); } finally { sessions.close(); }
    checkDatabase(path.join(stage, 'sessions.sqlite'), 'sessions.sqlite');
    for (const name of files) await syncFile(path.join(stage, name));
    await syncFile(stage);
    await rename(stage, target);
    await syncFile(path.dirname(target));
    return target;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'backup' && !args.length) {
      const data = process.env.WICKLINE_DATA_DIR || '/data';
      console.log(await createBackup(data, process.env.WICKLINE_PROFILE_DB || path.join(data, 'profile.sqlite'),
        process.env.WICKLINE_BACKUP_DIR || '/backups', Number(process.env.WICKLINE_BACKUP_KEEP || 7)));
    } else if (command === 'verify' && args.length === 1) {
      await verify(args[0]);
      console.log('Verified ' + args[0]);
    } else if (command === 'restore' && args.length === 2) console.log(await restore(...args));
    else throw Error('Usage: recovery.mjs backup | verify SET_DIRECTORY | restore SET_DIRECTORY NEW_DIRECTORY');
  } catch (error) {
    console.error('Recovery command failed:', error.message);
    process.exitCode = 1;
  }
}
