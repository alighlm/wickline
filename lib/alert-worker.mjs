import { logEvent } from './ops-log.mjs';

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error('Quote HTTP ' + response.status), {
    status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0,
  });
  return response.json();
}

// Read exchange trade timestamps rather than assigning a fresh time to a cached price.
export function priceSource({ yahooGet, capSeries, json = getJson }) {
  const currencies = new Map();
  return async function quote(full) {
    const split = full.indexOf(':');
    const src = split < 0 ? 'YAHOO' : full.slice(0, split);
    const ticker = split < 0 ? full : full.slice(split + 1);
    const t = encodeURIComponent(ticker);
    if (src === 'YAHOO') {
      const body = await yahooGet('/v8/finance/chart/' + t + '?range=1d&interval=1m', 15000);
      const m = body.chart?.result?.[0]?.meta;
      return { price: m?.regularMarketPrice, currency: m?.currency, time: m?.regularMarketTime * 1000 };
    }
    if (src === 'CRYPTOCAP') {
      const bar = (await capSeries(ticker)).at(-1);
      return { price: bar?.close, time: bar?.time * 1000, maxAge: 2 * 86400000, currency: ticker.endsWith('.D') ? '%' : 'USD' };
    }
    if (src === 'COINBASE') {
      const q = await json('https://api.exchange.coinbase.com/products/' + t + '/ticker');
      return { price: Number(q.price), currency: ticker.split('-')[1], time: Date.parse(q.time) };
    }
    if (src === 'OKX' || src === 'OKXF') {
      const id = t + (src === 'OKXF' ? '-SWAP' : '');
      const q = (await json('https://www.okx.com/api/v5/market/trades?limit=1&instId=' + id)).data?.[0];
      return { price: Number(q?.px), currency: ticker.split('-')[1], time: Number(q?.ts) };
    }
    let host, info, trades;
    if (src === 'BINANCE' || src === 'BINANCEF') {
      host = src === 'BINANCE' ? 'https://data-api.binance.vision/api/v3' : 'https://fapi.binance.com/fapi/v1';
      info = async () => (await json(host + '/exchangeInfo?symbol=' + t)).symbols.find(s => s.symbol === ticker)?.quoteAsset;
      trades = async () => {
        const q = (await json(host + '/aggTrades?limit=1&symbol=' + t))[0];
        return { price: Number(q?.p), time: Number(q?.T) };
      };
    } else if (src === 'BYBIT' || src === 'BYBITF') {
      host = 'https://api.bybit.com/v5/market/';
      const query = '?category=' + (src === 'BYBIT' ? 'spot' : 'linear') + '&symbol=' + t;
      info = async () => (await json(host + 'instruments-info' + query)).result?.list?.[0]?.quoteCoin;
      trades = async () => {
        const q = (await json(host + 'recent-trade' + query + '&limit=1')).result?.list?.[0];
        return { price: Number(q?.price), time: Number(q?.time) };
      };
    } else throw new Error('Unsupported price source');
    if (!currencies.has(full)) {
      const currency = await info();
      if (!currency) throw new Error('Missing exchange currency');
      currencies.set(full, currency);
    }
    return { ...await trades(), currency: currencies.get(full) };
  };
}

export function telegramSender(token, chat, fetchFn = fetch) {
  return async text => {
    const response = await fetchFn('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text }), signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => null);
    if (response.ok && body?.ok) return;
    const code = body?.error_code || response.status;
    throw Object.assign(new Error('Telegram HTTP ' + code), {
      permanent: code >= 400 && code < 500 && code !== 429 && code !== 408,
      retryAfter: Number(body?.parameters?.retry_after) || 0,
    });
  };
}

export function createWorker(alerts, quote, send, clock = Date.now, { concurrency = 3, deliveredRetentionDays = 30 } = {}) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 20) throw new Error('Invalid alert worker concurrency');
  if (!Number.isSafeInteger(deliveredRetentionDays) || deliveredRetentionDays < 1 || deliveredRetentionDays > 3650) {
    throw new Error('Invalid delivered notification retention');
  }
  const cooldown = new Map();
  const failures = new Map();
  let lastPrune = 0;
  let telegramReady = 0;
  const health = {
    lastPollAttempt: null, lastPollSuccess: null, lastQuoteSuccess: null,
    lastDeliverySuccess: null, activeAlerts: 0, providerFailures: {},
  };
  return {
    status() {
      return { ...health, providerFailures: { ...health.providerFailures },
        ...(alerts.deliveryStatus?.() || { pending: 0, failed: 0 }) };
    },
    async poll(signal) {
      health.lastPollAttempt = clock();
      if (clock() - lastPrune >= 86400000) {
        alerts.pruneDelivered?.(clock() - deliveredRetentionDays * 86400000);
        lastPrune = clock();
      }
      const rules = alerts.rules().filter(a => a.active);
      health.activeAlerts = rules.length;
      const groups = new Map();
      for (const symbol of new Set(rules.map(a => a.symbol))) {
        const provider = symbol.includes(':') ? symbol.split(':')[0] : 'YAHOO';
        if (!groups.has(provider)) groups.set(provider, []);
        groups.get(provider).push(symbol);
      }
      const providers = [...groups.keys()];
      for (const provider of Object.keys(health.providerFailures)) {
        if (groups.has(provider)) continue;
        delete health.providerFailures[provider];
        failures.delete(provider);
        cooldown.delete(provider);
      }
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, providers.length) }, async () => {
        while (cursor < providers.length && !signal?.aborted) {
          const provider = providers[cursor++];
          if ((cooldown.get(provider) || 0) > clock()) continue;
          for (const symbol of groups.get(provider)) {
            if (signal?.aborted) break;
            try {
              alerts.observe(symbol, await quote(symbol), clock());
              health.lastQuoteSuccess = clock();
              failures.delete(provider);
              cooldown.delete(provider);
              delete health.providerFailures[provider];
            } catch (error) {
              const providerFailure = error.status === 429 || error.status >= 500 || error.status == null;
              if (providerFailure) {
                const consecutive = (failures.get(provider) || 0) + 1;
                failures.set(provider, consecutive);
                const delay = error.status === 429
                  ? Math.max(60, error.retryAfter || 0)
                  : Math.min(300, 5 * 2 ** Math.min(consecutive - 1, 6));
                cooldown.set(provider, clock() + delay * 1000);
              }
              health.providerFailures[provider] = { at: clock(), status: error.status || null };
              logEvent('warn', 'alert_worker', 'quote_failed', { provider, status: error.status || 0 });
              if (providerFailure) break;
            }
          }
        }
      }));
      if (!signal?.aborted && !Object.keys(health.providerFailures).length) health.lastPollSuccess = clock();
    },
    async deliver(signal) {
      if (!send || clock() < telegramReady) return;
      for (const item of alerts.due(clock())) {
        if (signal?.aborted) break;
        try { await send(item.text); }
        catch (error) {
          const delay = Math.max(error.retryAfter || 0, Math.min(3600, 5 * 2 ** Math.min(item.attempts, 10)));
          alerts.retry(item.id, clock() + delay * 1000, error.permanent ? error.message : null);
          if (error.permanent) logEvent('warn', 'telegram', 'delivery_failed', { eventId: item.id });
          if (error.retryAfter) { telegramReady = clock() + delay * 1000; break; }
          continue;
        }
        alerts.sent(item.id, clock());
        health.lastDeliverySuccess = clock();
      }
    },
  };
}

// Each loop schedules its successor only after finishing, including slow provider requests.
export function runLoop(task, interval) {
  const controller = new AbortController();
  let timer;
  async function run() {
    const start = Date.now();
    try { await task(controller.signal); }
    catch { logEvent('error', 'alert_worker', 'cycle_failed'); }
    if (!controller.signal.aborted) {
      timer = setTimeout(() => { current = run(); }, Math.max(1000, interval - (Date.now() - start))).unref();
    }
  }
  let current = run();
  return () => {
    controller.abort();
    clearTimeout(timer);
    return current;
  };
}
