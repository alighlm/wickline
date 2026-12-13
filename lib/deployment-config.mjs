import path from 'node:path';

/** Validate the explicit private Compose mode before opening any databases. */
export function validateDeploymentConfig(env) {
  if (env.WICKLINE_PRIVATE_DEPLOYMENT && env.WICKLINE_PRIVATE_DEPLOYMENT !== '1') {
    throw new Error('Invalid WICKLINE_PRIVATE_DEPLOYMENT');
  }
  if (env.WICKLINE_PRIVATE_DEPLOYMENT !== '1') return;
  const externalAccess = env.WICKLINE_EXTERNAL_AUTH === 'cloudflare-access';
  const required = ['WICKLINE_DATA_DIR', 'WICKLINE_PROFILE_DB', 'WICKLINE_ALLOWED_HOSTS'];
  if (!externalAccess) required.push('WICKLINE_PASSWORD_HASH');
  for (const key of required) {
    if (!env[key]?.trim()) throw new Error(`Missing ${key} for private deployment`);
  }
  const hosts = env.WICKLINE_ALLOWED_HOSTS.split(',').map(host => host.trim());
  if (!hosts.length || hosts.some(host => !/^[a-z0-9.-]+$/i.test(host))) {
    throw new Error('Invalid WICKLINE_ALLOWED_HOSTS');
  }
  if (externalAccess ? env.WICKLINE_REQUIRE_LOGIN !== '0' : env.WICKLINE_REQUIRE_LOGIN !== '1') {
    throw new Error('Private deployment authentication mode is inconsistent');
  }
  if (env.WICKLINE_EXTERNAL_AUTH && !externalAccess) throw new Error('Invalid WICKLINE_EXTERNAL_AUTH');
  if (!path.isAbsolute(env.WICKLINE_DATA_DIR) || !path.isAbsolute(env.WICKLINE_PROFILE_DB)) {
    throw new Error('Private deployment database paths must be absolute');
  }
  const relative = path.relative(env.WICKLINE_DATA_DIR, env.WICKLINE_PROFILE_DB);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('WICKLINE_PROFILE_DB must be inside WICKLINE_DATA_DIR');
  }
  const integer = (key, fallback, min, max) => {
    const value = env[key] === undefined ? fallback : Number(env[key]);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
  };
  integer('PORT', 5173, 1, 65535);
  integer('WICKLINE_ALERT_CONCURRENCY', 3, 1, 20);
  integer('WICKLINE_ALERT_POLL_MS', 60000, 5000, 3600000);
  integer('WICKLINE_BACKUP_KEEP', 7, 1, 365);
}
