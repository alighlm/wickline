import { ALERT_LINE_STYLES, alertLineStyle } from '../public/js/alert-line-style.js';

import { onlyFields, recordId, timestamp, validSymbol } from './record-validation.mjs';
export function validAlert(rule) {
  if (!onlyFields(rule, ['id', 'symbol', 'condition', 'price', 'active', 'message', 'created', 'triggeredAt', 'triggerPrice', 'line']) ||
      !recordId(rule.id) || !validSymbol(rule.symbol) || rule.symbol.length > 120 ||
      !['cross', 'up', 'down'].includes(rule.condition) || !Number.isFinite(rule.price) ||
      typeof rule.active !== 'boolean' || ('message' in rule && typeof rule.message !== 'string') ||
      ('created' in rule && !timestamp(rule.created)) || (rule.triggeredAt != null && !timestamp(rule.triggeredAt)) ||
      (rule.triggerPrice != null && !Number.isFinite(rule.triggerPrice))) return false;
  const line = rule.line;
  return !('line' in rule) || (onlyFields(line, ['color', 'style', 'visible']) &&
    (!('color' in line) || typeof line.color === 'string' && /^#[0-9a-f]{6}$/i.test(line.color)) &&
    (!('style' in line) || ALERT_LINE_STYLES.includes(line.style)) && (!('visible' in line) || typeof line.visible === 'boolean'));
}

// UI edits and worker transitions share the profile connection and its transaction boundary.
export function alertStore(db, onChange = () => {}) {
  const delivered = '__wickline_delivered__';
  const get = db.prepare('SELECT * FROM alerts WHERE id=?');
  const put = db.prepare('UPDATE alerts SET rule=? WHERE id=?');
  const rules = () => db.prepare('SELECT rule FROM alerts WHERE rule IS NOT NULL ORDER BY rowid DESC').all().map(r => JSON.parse(r.rule));
  return {
    rules,
    edit(before, after) {
      const old = new Map(before.map(a => [a.id, a]));
      const next = new Set(after.map(a => a.id));
      for (const id of old.keys()) if (!next.has(id)) put.run(null, id);
      for (const a of after) {
        const prev = old.get(a.id);
        const row = get.get(a.id);
        if (!row) {
          const rule = { id: a.id, symbol: a.symbol, condition: a.condition, price: a.price,
            active: a.active, message: a.message || '', line: alertLineStyle(a.line),
            created: a.created ?? Date.now(), triggerPrice: a.triggerPrice ?? null,
            triggeredAt: a.triggeredAt ?? null };
          db.prepare('INSERT INTO alerts(id,rule,armed) VALUES (?,?,?)').run(a.id, JSON.stringify(rule), Date.now());
          continue;
        }
        if (!row.rule || !prev) continue; // Deleted, or already imported from another client.
        const rule = JSON.parse(row.rule);
        let resetObservation = false;
        for (const field of ['symbol', 'condition', 'price']) {
          if (prev[field] === a[field]) continue;
          rule[field] = a[field];
          resetObservation = true;
        }
        if (prev.message !== a.message) rule.message = a.message || '';
        if (JSON.stringify(prev.line) !== JSON.stringify(a.line)) rule.line = alertLineStyle(a.line);
        if (prev.active && !a.active) rule.active = false;
        if (!prev.active && a.active && !rule.active && prev.triggeredAt === rule.triggeredAt) {
          Object.assign(rule, { active: true, triggeredAt: null, triggerPrice: null });
          resetObservation = true;
        }
        if (resetObservation) db.prepare('UPDATE alerts SET previous=NULL, observed=NULL, armed=? WHERE id=?').run(Date.now(), a.id);
        put.run(JSON.stringify(rule), a.id);
      }
    },
    observe(symbol, quote, now = Date.now()) {
      if (!quote || !Number.isFinite(quote.price) || !Number.isSafeInteger(quote.time) ||
          quote.time > now + 60000 || quote.time < now - (quote.maxAge ?? 30 * 60000)) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        let changed = false;
        for (const a of rules().filter(a => a.active && a.symbol === symbol)) {
          const row = get.get(a.id);
          if (quote.time <= (row.observed ?? 0)) continue;
          const prev = row.previous;
          db.prepare('UPDATE alerts SET previous=?, observed=? WHERE id=?').run(quote.price, quote.time, a.id);
          changed = true;
          const up = prev < a.price && quote.price >= a.price && a.condition !== 'down';
          const down = prev > a.price && quote.price <= a.price && a.condition !== 'up';
          if (prev == null || (!up && !down) || quote.time < row.armed) continue;
          Object.assign(a, { active: false, triggeredAt: quote.time, triggerPrice: quote.price });
          put.run(JSON.stringify(a), a.id);
          const unit = quote.currency ? ' ' + quote.currency : '';
          const message = [symbol + ' crossed ' + (up ? 'above ' : 'below ') + a.price + unit,
            'Observed ' + quote.price + unit + ' at ' + new Date(quote.time).toISOString(), a.message].filter(Boolean).join('\n');
          db.prepare('INSERT INTO telegram_queue(text,due) VALUES (?,?)').run(message.slice(0, 4096), now);
        }
        if (changed) onChange();
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    due(now) {
      return db.prepare('SELECT * FROM telegram_queue WHERE failure IS NULL AND due<=? ORDER BY id LIMIT 20').all(now);
    },
    deliveryStatus() {
      const pending = db.prepare('SELECT count(*) AS count FROM telegram_queue WHERE failure IS NULL').get().count;
      const failed = db.prepare('SELECT count(*) AS count FROM telegram_queue WHERE failure IS NOT NULL AND failure<>?').get(delivered).count;
      const deliveredCount = db.prepare('SELECT count(*) AS count FROM telegram_queue WHERE failure=?').get(delivered).count;
      return { pending, failed, delivered: deliveredCount };
    },
    failedDeliveries() {
      return db.prepare('SELECT id,due,attempts,failure FROM telegram_queue WHERE failure IS NOT NULL AND failure<>? ORDER BY id DESC').all(delivered);
    },
    retryFailed(id, now) {
      return db.prepare('UPDATE telegram_queue SET due=?,failure=NULL WHERE id=? AND failure IS NOT NULL AND failure<>?').run(now, id, delivered).changes === 1;
    },
    sent(id, now = Date.now()) {
      db.prepare('UPDATE telegram_queue SET due=?,failure=? WHERE id=? AND failure IS NULL').run(now, delivered, id);
    },
    deliveryHistory(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid history limit');
      return db.prepare('SELECT id,text,due AS deliveredAt,attempts FROM telegram_queue WHERE failure=? ORDER BY id DESC LIMIT ?').all(delivered, limit);
    },
    pruneDelivered(before) {
      return db.prepare('DELETE FROM telegram_queue WHERE failure=? AND due<?').run(delivered, before).changes;
    },
    retry(id, due, failure = null) {
      db.prepare('UPDATE telegram_queue SET attempts=attempts+1,due=?,failure=? WHERE id=?').run(due, failure, id);
    },
  };
}
