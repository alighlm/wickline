import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile, rename, rm, open, link } from 'node:fs/promises';
import path from 'node:path';
import { openProfile } from './profile.mjs';
import { openPreferences } from './shared-preferences.mjs';
import { exportProfile } from './profile-export.mjs';
import { planPortableImport, applyPortableImportOffline, recoverPortableImport, withImportLock } from './profile-import.mjs';

const requestName = '.wickline-import-request.json';
const resultName = '.wickline-import-result.json';

async function writePrivate(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  const handle = await open(temp, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
  await rename(temp, file);
  const directory = await open(path.dirname(file), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

export async function queueImport(dataDir, request) {
  const file = path.join(dataDir, requestName);
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(request), { mode: 0o600 });
    const handle = await open(temp, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
    // Linking a complete file is atomic and fails when another request won.
    try { await link(temp, file); }
    catch (error) {
      if (error.code === 'EEXIST') throw Error('Another import is pending');
      throw error;
    }
    const directory = await open(dataDir, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await rm(temp, { force: true }); }
}

export async function importResult(dataDir) {
  try { return JSON.parse(await readFile(path.join(dataDir, resultName), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function processPendingImport(dataDir, profileFile) {
  return withImportLock(dataDir, () => processPendingImportLocked(dataDir, profileFile));
}

async function processPendingImportLocked(dataDir, profileFile) {
  await recoverPortableImport(dataDir, profileFile, { lockHeld: true });
  const file = path.join(dataDir, requestName);
  let request;
  try { request = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  let outcome;
  try {
    const receipt = new DatabaseSync(profileFile, { readOnly: true });
    let alreadyApplied;
    try {
      alreadyApplied = receipt.prepare('SELECT 1 FROM applied WHERE id=?').get('import-' + request.id);
    } finally { receipt.close(); }
    if (alreadyApplied) {
      outcome = { id: request.id, ok: true, mode: request.mode };
    } else {
      const profile = openProfile(profileFile);
      const preferences = openPreferences(path.join(dataDir, 'preferences.sqlite'));
      let current;
      try { current = exportProfile(profile, preferences); }
      finally { preferences.close(); profile.close(); }
      if (JSON.stringify(current.profile) !== request.source) throw Error('Profile changed after import preview');
      const plan = planPortableImport(request.portable, current, request.mode);
      plan.generationFence = request.generationFence;
      plan.operationId = request.id;
      await applyPortableImportOffline({ dataDir, profileFile, plan, lockHeld: true });
      outcome = { id: request.id, ok: true, mode: request.mode };
    }
  } catch (error) {
    await recoverPortableImport(dataDir, profileFile, { lockHeld: true });
    outcome = { id: request.id, ok: false, error: error.message };
  }
  await writePrivate(path.join(dataDir, resultName), outcome);
  await rm(file);
}
