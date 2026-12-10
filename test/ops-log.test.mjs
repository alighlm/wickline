import assert from 'node:assert/strict';
import { logEvent } from '../lib/ops-log.mjs';

let line;
logEvent('error', 'http', 'request_failed', {
  requestId: 'request-123', status: 500, token: 'private-token', profile: { drawings: [] },
  code: 'E_FAILED', provider: 'yahoo',
}, value => { line = value; });
const event = JSON.parse(line);
assert.equal(event.level, 'error');
assert.equal(event.requestId, 'request-123');
assert.equal(event.status, 500);
assert.equal(event.code, 'E_FAILED');
assert.equal(event.provider, 'yahoo');
assert.equal('token' in event, false);
assert.equal('profile' in event, false);
assert.match(event.time, /^\d{4}-\d\d-\d\dT/);
console.log('Operational log tests passed');
