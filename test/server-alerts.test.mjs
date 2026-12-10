import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openProfile } from '../lib/profile.mjs';
import { createWorker, priceSource, telegramSender } from '../lib/alert-worker.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'wickline-alerts-'));
const file = path.join(dir, 'profile.sqlite');
let profile = openProfile(file);
const key = 'wickline.alerts';
const edit = (before, after) => profile.apply({ id: randomUUID(), key, before, after });
let now = Date.now() + 1000;
const base = { condition: 'up', price: 100, message: 'Review entry', active: true, created: now };
const ca = { ...base, id: 'canada', symbol: 'YAHOO:RY.TO' };
const us = { ...base, id: 'us', symbol: 'YAHOO:AAPL', condition: 'down' };
const btc = { ...base, id: 'btc', symbol: 'COINBASE:BTC-USD', condition: 'cross' };
const requests = [];
let prices = [99, 101, 101];
const quote = priceSource({
  yahooGet: async url => {
    requests.push(url);
    const canada = url.includes('RY.TO');
    return { chart: { result: [{ meta: { regularMarketPrice: prices[canada ? 0 : 1],
      regularMarketTime: Math.floor(now / 1000), currency: canada ? 'CAD' : 'USD' } }] } };
  },
  json: async url => {
    assert.equal(url, 'https://api.exchange.coinbase.com/products/BTC-USD/ticker');
    requests.push(url);
    return { price: String(prices[2]), time: new Date(now).toISOString() };
  },
});
const worker = send => createWorker(profile.alerts, quote, send, () => now);
try {
  const sibling = { ...ca, id: 'second', price: 110 };
  edit([], [ca, us, btc, sibling]);
  edit([], [ca]); // same alert arrives from another browser
  await worker().poll();
  assert.equal(requests.length, 3);
  assert.equal(profile.alerts.due(now).length, 0);
  prices = [100, 98, 99];
  now += 60000;
  await worker().poll();
  const queue = profile.alerts.due(now);
  assert.equal(queue.length, 3);
  assert(queue.some(row => row.text.includes('100 CAD') && row.text.includes('Review entry')));
  assert(queue.some(row => row.text.includes('AAPL crossed below')));
  assert(queue.some(row => row.text.includes('BTC-USD crossed below')));
  edit([ca], [{ ...ca, line: { visible: false } }]); // stale appearance edit cannot rearm
  assert.equal(profile.snapshot()[key].find(a => a.id === ca.id).active, false);
  profile.close();
  profile = openProfile(file);
  await worker().poll();
  assert.equal(profile.alerts.due(now).length, 3);
  let calls = 0;
  const limited = telegramSender('test-token', '123', async (url, options) => {
    assert.equal(JSON.parse(options.body).chat_id, '123');
    calls++;
    return Response.json({ ok: false, parameters: { retry_after: 20 } }, { status: 429 });
  });
  const slow = worker(limited);
  await slow.deliver();
  await slow.deliver();
  assert.equal(calls, 1);
  now += 20000;
  const sent = [];
  await worker(async text => sent.push(text)).deliver();
  assert.equal(sent.length, 3);
  assert.equal(profile.alerts.due(now).length, 0);
  const fired = profile.alerts.rules().find(a => a.id === ca.id);
  edit([fired], [{ ...fired, active: true, triggeredAt: null, triggerPrice: null }]);
  profile.alerts.observe(ca.symbol, { price: 80, time: now - 3600000 }, now);
  profile.alerts.observe(ca.symbol, { price: 101, time: now }, now);
  profile.alerts.observe(ca.symbol, { price: 80, time: now - 1 }, now);
  profile.alerts.observe(ca.symbol, { price: 101, time: now + 1 }, now);
  assert.equal(profile.alerts.due(now).length, 0);
  const editable = profile.alerts.rules().find(a => a.id === us.id);
  edit([editable], [{ ...editable, symbol: 'YAHOO:MSFT', condition: 'up', price: 150, message: 'New level' }]);
  const changed = profile.alerts.rules().find(a => a.id === us.id);
  assert.equal(changed.symbol, 'YAHOO:MSFT');
  assert.equal(changed.condition, 'up');
  assert.equal(changed.price, 150);
  assert.equal(changed.message, 'New level');
  assert.equal(changed.active, false); // Editing a triggered rule does not silently rearm it.
  console.log('Passed stock and crypto crossings, migration, deduplication, restart, delivery retry and rearm.');
} finally {
  profile.close();
  rmSync(dir, { recursive: true, force: true });
}
