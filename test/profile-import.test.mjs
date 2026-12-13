import assert from 'node:assert/strict';
import { planPortableImport, createImportPreviewSession } from '../lib/profile-import.mjs';

const document = profile => ({
  schemaVersion: 1, exportedAt: '2026-12-09T00:00:00.000Z', profile,
});
const entries = lists => lists[0].entries;
const drawing = (id, price) => ({ id, type: 'hline', p1: { price } });
const alert = (id, active) => ({
  id, symbol: 'YAHOO:AAPL', condition: 'up', price: 100,
  active, triggeredAt: active ? null : 1000, triggerPrice: active ? null : 101,
});
const current = document({
  watchlist: ['§Stocks', 'YAHOO:AAPL'],
  drawings: { 'YAHOO:AAPL': [drawing('shared', 100)] },
  preferences: { theme: 'dark' },
  alerts: [alert('shared', false)],
});
const imported = document({
  watchlist: ['§Stocks', 'YAHOO:MSFT'],
  drawings: { 'YAHOO:AAPL': [drawing('shared', 200), drawing('new', 300)] },
  preferences: { theme: 'light', preset: 'dusk' },
  alerts: [alert('shared', true), alert('new', true), alert('old', false)],
});
let time = 1000;
const previews = createImportPreviewSession({ ttlMs: 100, clock: () => time });
const initialPreview = previews.preview(imported, current, 'merge');
assert.equal(initialPreview.counts.incoming.alerts, 3);
assert.deepEqual(entries(previews.consume(initialPreview.token).next.watchlist),
  ['§Stocks', 'YAHOO:AAPL', 'YAHOO:MSFT']);
assert.throws(() => previews.consume(initialPreview.token), /expired/);
const expiring = previews.preview(imported, current, 'replace');
time += 100;
assert.throws(() => previews.consume(expiring.token), /expired/);
const merge = planPortableImport(imported, current, 'merge');
assert.deepEqual(entries(merge.next.watchlist), ['§Stocks', 'YAHOO:AAPL', 'YAHOO:MSFT']);
assert.deepEqual(merge.next.drawings['YAHOO:AAPL'], [drawing('shared', 100), drawing('new', 300)]);
assert.deepEqual(merge.conflicts.drawings['YAHOO:AAPL'], ['shared']);
assert.deepEqual(merge.conflicts.alerts, ['shared']);
assert.deepEqual(merge.conflicts.preferences, ['theme']);
assert.equal(merge.next.preferences.theme, 'dark');
assert.equal(merge.next.preferences.preset, 'dusk');
assert.equal(merge.next.alerts.find(item => item.id === 'new').active, true);
assert.equal(merge.next.alerts.find(item => item.id === 'new').triggeredAt, null);
assert.equal(merge.next.alerts.find(item => item.id === 'old').active, false);
assert.equal(merge.next.alerts.find(item => item.id === 'old').triggeredAt, 1000);
const replace = planPortableImport(imported, current, 'replace');
assert.deepEqual(entries(replace.next.watchlist), imported.profile.watchlist);
assert.deepEqual(replace.next.drawings, imported.profile.drawings);
const namedExport = { ...imported, schemaVersion: 2, profile: { ...imported.profile,
  watchlist: [{ id: 'default', name: 'Default', entries: ['§Stocks', 'YAHOO:MSFT'] },
    { id: 'crypto', name: 'Crypto', entries: ['BINANCE:BTCUSDT'] }] } };
const namedMerge = planPortableImport(namedExport, current, 'merge');
assert.equal(namedMerge.next.watchlist.length, 2);
assert.deepEqual(namedMerge.next.watchlist[1], namedExport.profile.watchlist[1]);
assert.equal(namedMerge.preview.incoming.watchlist, 3);
assert.equal(replace.next.preferences.theme, 'light');
assert.equal(replace.next.alerts.find(item => item.id === 'shared').triggeredAt, null);
assert.deepEqual(current.profile.drawings['YAHOO:AAPL'], [drawing('shared', 100)]);
assert.throws(() => planPortableImport(imported, current, 'unknown'), /Import mode/);
const duplicate = structuredClone(imported);
duplicate.profile.alerts.push(alert('new', true));
assert.throws(() => planPortableImport(duplicate, current, 'merge'), /Duplicate alert/);
assert.throws(() => planPortableImport({ schemaVersion: 9 }, current, 'merge'), /Invalid Wickline export/);
console.log('Portable import planning passed merge, replace, conflicts and alert baseline checks.');

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { openProfile } from '../lib/profile.mjs';
import { openPreferences } from '../lib/shared-preferences.mjs';
import { exportProfile } from '../lib/profile-export.mjs';
import { applyPortableImportOffline, recoverPortableImport } from '../lib/profile-import.mjs';
import { queueImport, importResult, processPendingImport } from '../lib/import-request.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'wickline-import-'));
const profileFile = path.join(dir, 'profile.sqlite');
let profile = openProfile(profileFile), prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
try {
  profile.apply({ id: randomUUID(), key: 'wickline.watchlist', before: [], after: ['YAHOO:AAPL'] });
  profile.apply({ id: randomUUID(), key: 'wickline.alerts', before: [], after: [alert('existing', false)] });
  const observed = Date.now();
  const raw = new DatabaseSync(profileFile);
  raw.prepare('INSERT INTO telegram_queue(text,due) VALUES (?,?)').run('pending', observed);
  raw.close();
  prefs.apply({ id: 'theme-0001', entries: [['theme', 'dark']] });
  const original = exportProfile(profile, prefs);
  assert.equal(original.schemaVersion, 2);
  assert.deepEqual(original.profile.watchlist[0].entries, ['YAHOO:AAPL']);
  const initialVersion = profile.snapshot('').version.split('/')[0];
  const initialPreferenceInstance = prefs.snapshot().instance;
  profile.close(); prefs.close();
  const file = document({
    watchlist: ['YAHOO:MSFT'],
    drawings: { 'YAHOO:AAPL': [drawing('incoming', 10)] },
    preferences: { theme: 'light' },
    alerts: [alert('new-alert', true)],
  });
  const replacePlan = planPortableImport(file, original, 'replace');
  await assert.rejects(applyPortableImportOffline({ dataDir: dir, profileFile, plan: replacePlan }), /generation fence/);
  replacePlan.generationFence = initialVersion;
  await applyPortableImportOffline({ dataDir: dir, profileFile, plan: replacePlan });
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(entries(profile.snapshot()['wickline.watchlist']), ['YAHOO:MSFT']);
  const replacedVersion = profile.snapshot('').version;
  assert.notEqual(replacedVersion.split('/')[0], initialVersion);
  const requiredDb = new DatabaseSync(profileFile);
  const requirement = JSON.parse(requiredDb.prepare('SELECT value FROM entries WHERE key=?').get('\0profile-version').value);
  requiredDb.close();
  assert.equal(requirement.requireGeneration, true);
  assert.notEqual(prefs.snapshot().instance, initialPreferenceInstance);
  const prefFenceDb = new DatabaseSync(path.join(dir, 'preferences.sqlite'));
  assert(prefFenceDb.prepare('SELECT 1 FROM preference_edits WHERE id=?').get('restore-fence'));
  prefFenceDb.close();
  assert.equal(profile.alerts.rules().length, 1);
  assert.equal(profile.alerts.rules()[0].id, 'new-alert');
  assert.equal(profile.alerts.due(observed).length, 1);
  assert.equal(prefs.snapshot().entries.find(([key]) => key === 'theme')[1], 'light');

  const stalePlan = planPortableImport(file, original, 'replace');
  const versionDb = new DatabaseSync(profileFile);
  stalePlan.generationFence = versionDb.prepare("SELECT json_extract(value, '$.instance') AS instance FROM entries WHERE key=?")
    .get('\0profile-version').instance;
  versionDb.close();
  profile.close(); prefs.close();
  await assert.rejects(applyPortableImportOffline({ dataDir: dir, profileFile, plan: stalePlan }), /stale/);
  const damagedProfile = new DatabaseSync(profileFile);
  const damagedPrefs = new DatabaseSync(path.join(dir, 'preferences.sqlite'));
  damagedProfile.prepare('UPDATE entries SET value=? WHERE key=?').run('[]', 'wickline.watchlist');
  damagedPrefs.prepare('UPDATE preference_cells SET value=? WHERE key=?').run('"crimson"', 'theme');
  damagedProfile.close(); damagedPrefs.close();
  assert.equal(await recoverPortableImport(dir, profileFile), true);
  assert.equal(await recoverPortableImport(dir, profileFile), false);
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(entries(profile.snapshot()['wickline.watchlist']), ['YAHOO:MSFT']);
  assert.equal(profile.alerts.due(observed).length, 1);
  assert.equal(prefs.snapshot().entries.find(([key]) => key === 'theme')[1], 'light');

  const mergeSource = exportProfile(profile, prefs);
  const mergeFile = document({
    watchlist: ['YAHOO:NVDA'], drawings: { 'YAHOO:AAPL': [drawing('extra', 20)] },
    preferences: { preset: 'dusk' }, alerts: [alert('more', true)],
  });
  const mergePlan = planPortableImport(mergeFile, mergeSource, 'merge');
  const beforeMergeVersion = profile.snapshot('').version;
  const beforeMergePreference = prefs.snapshot();
  profile.close(); prefs.close();
  await applyPortableImportOffline({ dataDir: dir, profileFile, plan: mergePlan });
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(entries(profile.snapshot()['wickline.watchlist']), ['YAHOO:MSFT', 'YAHOO:NVDA']);
  assert.equal(profile.alerts.due(observed).length, 1);
  assert.equal(profile.snapshot('').version.split('/')[0], beforeMergeVersion.split('/')[0]);
  assert.equal(Number(profile.snapshot('').version.split('/')[1]), Number(beforeMergeVersion.split('/')[1]) + 1);
  assert.equal(prefs.snapshot().instance, beforeMergePreference.instance);
  assert.equal(prefs.snapshot().revision, beforeMergePreference.revision + 1);
  const queuedSource = exportProfile(profile, prefs);
  const queuedFile = document({
    watchlist: ['YAHOO:TSLA'], drawings: {}, preferences: {}, alerts: [],
  });
  profile.close(); prefs.close();
  const queuedId = randomUUID();
  const queuedRequest = { id: queuedId, portable: queuedFile, mode: 'merge', source: JSON.stringify(queuedSource.profile) };
  const concurrent = await Promise.allSettled([queueImport(dir, queuedRequest), queueImport(dir, queuedRequest)]);
  assert.equal(concurrent.filter(item => item.status === 'fulfilled').length, 1);
  assert.match(concurrent.find(item => item.status === 'rejected').reason.message, /Another import is pending/);
  await processPendingImport(dir, profileFile);
  assert.deepEqual(await importResult(dir), { id: queuedId, ok: true, mode: 'merge' });
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert(entries(profile.snapshot()['wickline.watchlist']).includes('YAHOO:TSLA'));
  const beforeStale = exportProfile(profile, prefs);
  profile.close(); prefs.close();
  const staleId = randomUUID();
  await queueImport(dir, { id: staleId, portable: queuedFile, mode: 'merge', source: JSON.stringify(queuedSource.profile) });
  await processPendingImport(dir, profileFile);
  assert.match((await importResult(dir)).error, /changed after import preview/);
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(exportProfile(profile, prefs).profile, beforeStale.profile);
  const beforeReplace = exportProfile(profile, prefs);
  const replaceInstance = profile.snapshot('').version.split('/')[0];
  profile.close(); prefs.close();
  const rejectedId = randomUUID();
  await queueImport(dir, { id: rejectedId, portable: queuedFile, mode: 'replace',
    source: JSON.stringify(beforeReplace.profile), generationFence: randomUUID() });
  await processPendingImport(dir, profileFile);
  assert.match((await importResult(dir)).error, /generation changed/);
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(exportProfile(profile, prefs).profile, beforeReplace.profile);
  profile.close(); prefs.close();
  const acceptedId = randomUUID();
  await queueImport(dir, { id: acceptedId, portable: queuedFile, mode: 'replace',
    source: JSON.stringify(beforeReplace.profile), generationFence: replaceInstance });
  await processPendingImport(dir, profileFile);
  assert.deepEqual(await importResult(dir), { id: acceptedId, ok: true, mode: 'replace' });
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(entries(profile.snapshot()['wickline.watchlist']), ['YAHOO:TSLA']);
  assert.notEqual(profile.snapshot('').version.split('/')[0], replaceInstance);
  const crashSource = exportProfile(profile, prefs);
  const crashPlan = planPortableImport(mergeFile, crashSource, 'merge');
  profile.close(); prefs.close();
  await assert.rejects(applyPortableImportOffline({ dataDir: dir, profileFile, plan: crashPlan,
    onRollbackReady: () => { throw Error('simulate crash before marker publication'); } }), /before marker/);
  assert.equal(existsSync(path.join(dir, '.wickline-import-pending.json')), false);
  assert.equal(await recoverPortableImport(dir, profileFile), false);
  assert.equal(existsSync(path.join(dir, '.wickline-import-rollback')), false);
  await assert.rejects(applyPortableImportOffline({ dataDir: dir, profileFile, plan: crashPlan,
    onMarkerPublished: () => { throw Error('simulate crash after marker publication'); } }), /after marker/);
  assert.equal(existsSync(path.join(dir, '.wickline-import-pending.json')), true);
  assert.equal(await recoverPortableImport(dir, profileFile), true);
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert.deepEqual(exportProfile(profile, prefs).profile, crashSource.profile);
  profile.close(); prefs.close();

  let releaseRollback;
  let rollbackPublished;
  const entered = new Promise(resolve => { rollbackPublished = resolve; });
  const waitForRelease = new Promise(resolve => { releaseRollback = resolve; });
  const importing = applyPortableImportOffline({ dataDir: dir, profileFile, plan: crashPlan,
    onRollbackReady: async () => { rollbackPublished(); await waitForRelease; } });
  await entered;
  const competitor = spawn(process.execPath, ['--input-type=module', '-e',
    "import { recoverPortableImport } from './lib/profile-import.mjs'; process.stdout.write('ready\\n'); await recoverPortableImport(process.argv[1], process.argv[2]);",
    dir, profileFile], { cwd: path.resolve('') });
  await new Promise((resolve, reject) => {
    competitor.stdout.once('data', resolve);
    competitor.once('error', reject);
  });
  const competitorDone = new Promise((resolve, reject) => {
    competitor.once('error', reject);
    competitor.once('exit', code => code === 0 ? resolve() : reject(Error('Concurrent recovery exited ' + code)));
  });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(existsSync(path.join(dir, '.wickline-import-rollback')), true);
  assert.equal(existsSync(path.join(dir, '.wickline-import-pending.json')), false);
  releaseRollback();
  await importing;
  await competitorDone;
  profile = openProfile(profileFile); prefs = openPreferences(path.join(dir, 'preferences.sqlite'));
  assert(entries(profile.snapshot()['wickline.watchlist']).includes('YAHOO:NVDA'));
  console.log('Offline import and crash recovery passed.');
} finally {
  try { profile.close(); } catch {}
  try { prefs.close(); } catch {}
  rmSync(dir, { recursive: true, force: true });
}
