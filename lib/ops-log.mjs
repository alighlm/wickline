// Operational events use an allowlist so credentials and private profile data
// cannot be added accidentally as extra context.
const fields = new Set(['requestId', 'status', 'code', 'provider', 'eventId', 'attempts', 'port']);
const levels = new Set(['debug', 'info', 'warn', 'error']);

export function logEvent(level, component, event, context = {}, write = line => process.stdout.write(line)) {
  if (!levels.has(level)) throw new Error('Invalid log level');
  const record = { time: new Date().toISOString(), level, component, event };
  for (const [key, value] of Object.entries(context)) {
    if (!fields.has(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) record[key] = value;
    if (typeof value === 'string' && value.length <= 80 && /^[a-zA-Z0-9_.:-]+$/.test(value)) record[key] = value;
  }
  write(JSON.stringify(record) + '\n');
}
