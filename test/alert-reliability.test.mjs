import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openProfile } from '../lib/profile.mjs';
import { createWorker, priceSource } from '../lib/alert-worker.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'wickline-alert-reliability-'));
let profile = openProfile(path.join(dir, 'profile.sqlite'));
try {
  const now = Date.now();
  const originalFetch = globalThis.fetch;
  let timeoutSignal;
  globalThis.fetch = async (url, options) => {
    timeoutSignal = options.signal;
    return Response.json({ price: '90', time: new Date(now).toISOString() });
  };
  try {
    const source = priceSource({ yahooGet: async () => null, capSeries: async () => [] });
    assert.equal((await source('COINBASE:BTC-USD')).price, 90);
    assert(timeoutSignal instanceof AbortSignal);
  } finally { globalThis.fetch = originalFetch; }
  const rules = ['YAHOO:AAPL', 'YAHOO:MSFT', 'COINBASE:BTC-USD', 'OKX:ETH-USDT'].map((symbol, i) =>
    ({ id: 'alert-' + i, symbol, condition: 'up', price: 100, active: true, created: now }));
  rules.push({ ...rules[0], id: 'same-symbol', price: 120 });
  profile.apply({ id: randomUUID(), key: 'wickline.alerts', before: [], after: rules });
  let concurrent = 0, maximum = 0;
  const order = [];
  const worker = createWorker(profile.alerts, async symbol => {
    concurrent++;
    maximum = Math.max(maximum, concurrent);
    await new Promise(resolve => setTimeout(resolve, 5));
    order.push(symbol);
    concurrent--;
    return { price: 90, time: now };
  }, null, () => now, { concurrency: 2 });
  await worker.poll();
  assert.equal(maximum, 2);
  assert.deepEqual(new Set(order), new Set(rules.map(rule => rule.symbol)));
  assert.equal(order.length, 4);
  assert.equal(worker.status().activeAlerts, 5);
  assert.equal(worker.status().lastPollSuccess, now);
  assert.equal(worker.status().lastQuoteSuccess, now);

  const rateRequests = [];
  const failing = createWorker(profile.alerts, async symbol => {
    rateRequests.push(symbol);
    if (symbol.startsWith('YAHOO:')) throw Object.assign(new Error('limited'), { status: 429, retryAfter: 70 });
    return { price: 90, time: now };
  }, null, () => now);
  const warn = console.warn;
  console.warn = () => {};
  try { await failing.poll(); } finally { console.warn = warn; }
  assert.equal(failing.status().providerFailures.YAHOO.status, 429);
  assert(!rateRequests.includes('YAHOO:MSFT'));
  assert(rateRequests.includes('COINBASE:BTC-USD'));
  assert(rateRequests.includes('OKX:ETH-USDT'));
  profile.alerts.observe('OKX:ETH-USDT', { price: 101, time: now - 31 * 60000 }, now);
  assert.equal(profile.alerts.deliveryStatus().pending, 0);

  let current = now, attempts = 0;
  const backedOff = createWorker(profile.alerts, async symbol => {
    if (symbol.startsWith('YAHOO:')) {
      attempts++;
      throw Object.assign(new Error('provider unavailable'), { status: 503 });
    }
    return { price: 90, time: now };
  }, null, () => current);
  console.warn = () => {};
  try {
    await backedOff.poll();
    assert.equal(attempts, 1);
    await backedOff.poll();
    assert.equal(attempts, 1);
    current += 5000;
    await backedOff.poll();
    assert.equal(attempts, 2);
    assert.equal(backedOff.status().lastPollSuccess, null);
  } finally { console.warn = warn; }
  profile.alerts.observe('COINBASE:BTC-USD', { price: 101, time: now + 1000 }, now + 1000);
  assert.equal(profile.alerts.deliveryStatus().pending, 1);
  const queued = profile.alerts.due(now + 1000)[0];
  profile.alerts.retry(queued.id, now + 1000, 'Telegram HTTP 403');
  assert.equal(profile.alerts.deliveryStatus().failed, 1);
  assert.equal(profile.alerts.failedDeliveries()[0].id, queued.id);
  assert(profile.alerts.retryFailed(queued.id, now + 2000));
  assert.equal(profile.alerts.deliveryStatus().failed, 0);
  const delivered = createWorker(profile.alerts, async () => null, async () => {}, () => now + 2000);
  await delivered.deliver();
  assert.equal(delivered.status().lastDeliverySuccess, now + 2000);
  assert.equal(profile.alerts.deliveryStatus().pending, 0);
  assert.equal(profile.alerts.deliveryStatus().delivered, 1);
  const history = profile.alerts.deliveryHistory();
  assert.equal(history[0].id, queued.id);
  assert.equal(history[0].deliveredAt, now + 2000);
  assert.equal(profile.alerts.pruneDelivered(now + 2000), 0);
  assert.equal(profile.alerts.pruneDelivered(now + 2001), 1);
  assert.equal(profile.alerts.deliveryStatus().delivered, 0);
  profile.alerts.observe('OKX:ETH-USDT', { price: 90, time: now + 3000 }, now + 3000);
  profile.alerts.observe('OKX:ETH-USDT', { price: 101, time: now + 4000 }, now + 4000);
  const sentTexts = [];
  const ambiguous = createWorker(profile.alerts, async () => null, async text => {
    sentTexts.push(text);
    throw new Error('acknowledgement lost');
  }, () => now + 4000);
  await ambiguous.deliver();
  assert.equal(profile.alerts.deliveryStatus().pending, 1);
  profile.close();
  profile = openProfile(path.join(dir, 'profile.sqlite'));
  const afterRestart = createWorker(profile.alerts, async () => null, async text => sentTexts.push(text),
    () => now + 10000);
  await afterRestart.deliver();
  assert.equal(sentTexts.length, 2);
  assert.equal(sentTexts[0], sentTexts[1]);
  assert.equal(profile.alerts.deliveryStatus().pending, 0);
  assert.equal(profile.alerts.deliveryStatus().delivered, 1);
  console.log('Alert concurrency, health and failed delivery retry passed.');
} finally { profile.close(); rmSync(dir, { recursive: true, force: true }); }
