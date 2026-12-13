import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { openProfile } from '../lib/profile.mjs';
import { openPreferences } from '../lib/shared-preferences.mjs';
import { exportProfile } from '../lib/profile-export.mjs';
import { planPortableImport, applyPortableImportOffline, recoverPortableImport } from '../lib/profile-import.mjs';

const [file, mode] = process.argv.slice(2);
if (!file || mode !== 'merge') {
  console.error('Usage: node scripts/import-profile.mjs FILE merge');
  process.exitCode = 1;
} else {
  const dataDir = process.env.WICKLINE_DATA_DIR || '/data';
  const profileFile = process.env.WICKLINE_PROFILE_DB || path.join(dataDir, 'profile.sqlite');
  try {
    await recoverPortableImport(dataDir, profileFile);
    const portable = JSON.parse(await readFile(file, 'utf8'));
    const profile = openProfile(profileFile);
    const preferences = openPreferences(path.join(dataDir, 'preferences.sqlite'));
    let current;
    try {
      current = exportProfile(profile, preferences);
    } finally {
      profile.close();
      preferences.close();
    }
    const plan = planPortableImport(portable, current, mode);

    await applyPortableImportOffline({ dataDir, profileFile, plan });
    console.log(JSON.stringify({ mode, preview: plan.preview, conflicts: plan.conflicts }, null, 2));
  } catch (error) {
    console.error('Import failed:', error.message);
    process.exitCode = 1;
  }
}
