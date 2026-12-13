import assert from 'node:assert/strict';
import { validateDeploymentConfig } from '../lib/deployment-config.mjs';

const config = {
  WICKLINE_PRIVATE_DEPLOYMENT: '1', WICKLINE_REQUIRE_LOGIN: '1',
  WICKLINE_PASSWORD_HASH: 'fixture', WICKLINE_DATA_DIR: '/data',
  WICKLINE_PROFILE_DB: '/data/profile.sqlite', WICKLINE_ALLOWED_HOSTS: 'localhost',
};
assert.doesNotThrow(() => validateDeploymentConfig(config));
assert.doesNotThrow(() => validateDeploymentConfig({ ...config, WICKLINE_REQUIRE_LOGIN: '0',
  WICKLINE_EXTERNAL_AUTH: 'cloudflare-access', WICKLINE_PASSWORD_HASH: '' }));
assert.doesNotThrow(() => validateDeploymentConfig({})); // standalone and desktop modes
assert.throws(() => validateDeploymentConfig({ WICKLINE_PRIVATE_DEPLOYMENT: 'true' }));
for (const invalid of [
  { WICKLINE_REQUIRE_LOGIN: '0' }, { WICKLINE_PASSWORD_HASH: '' },
  { WICKLINE_EXTERNAL_AUTH: 'cloudflare-access' },
  { WICKLINE_EXTERNAL_AUTH: 'unknown' },
  { WICKLINE_PROFILE_DB: '/elsewhere/profile.sqlite' },
  { WICKLINE_ALLOWED_HOSTS: ', ,' },
  { WICKLINE_ALERT_CONCURRENCY: '0' }, { WICKLINE_ALERT_POLL_MS: 'NaN' },
  { WICKLINE_ALERT_CONCURRENCY: '21' },
  { WICKLINE_BACKUP_KEEP: '0' }, { PORT: '65536' },
]) {
  assert.throws(() => validateDeploymentConfig({ ...config, ...invalid }));
}
console.log('Deployment configuration tests passed');
