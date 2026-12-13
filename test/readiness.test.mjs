import assert from 'node:assert/strict';
import { readiness } from '../lib/readiness.mjs';

const healthy = {
  profile: { snapshot: () => ({ version: 'instance/1' }) },
  preferences: { snapshot: () => ({ revision: 1 }) },
  worker: { status: () => ({ activeAlerts: 0 }) },
};
assert.deepEqual(readiness(healthy), {
  ready: true, checks: { profile: 'ok', preferences: 'ok', worker: 'ok' },
});
assert.deepEqual(readiness({ ...healthy, preferences: null }), {
  ready: false, checks: { profile: 'ok', preferences: 'missing', worker: 'ok' },
});
assert.deepEqual(readiness({ ...healthy, profile: { snapshot: () => { throw Error('database locked'); } } }), {
  ready: false, checks: { profile: 'unavailable', preferences: 'ok', worker: 'ok' },
});
console.log('Readiness checks passed');
