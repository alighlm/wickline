import { alertLineStyle } from '../public/js/alert-line-style.js';

const safeId = /^[\w-]{1,100}$/;
export function validAlert(rule) {
  return rule && typeof rule.id === 'string' && safeId.test(rule.id) &&
    typeof rule.symbol === 'string' && /^[^\s<>]{1,120}$/.test(rule.symbol) &&
    ['cross', 'up', 'down'].includes(rule.condition) && Number.isFinite(rule.price) &&
    typeof rule.active === 'boolean' && typeof (rule.message ?? '') === 'string';
}

// UI edits and worker transitions share the profile connection and its transaction boundary.
export function alertStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, rule TEXT, previous REAL, observed INTEGER, armed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS telegram_queue (
      id INTEGER PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER DEFAULT 0,
      failure TEXT
    );`);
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
            created: Number(a.created) || Date.now(), triggerPrice: a.triggerPrice ?? null,
            triggeredAt: a.triggeredAt ?? null };
          db.prepare('INSERT INTO alerts(id,rule,armed) VALUES (?,?,?)').run(a.id, JSON.stringify(rule), Date.now());
          continue;
        }
        if (!row.rule || !prev) continue; // Deleted, or already imported from another client.
        const rule = JSON.parse(row.rule);
        if (JSON.stringify(prev.line) !== JSON.stringify(a.line)) rule.line = alertLineStyle(a.line);
        if (!prev.active && a.active && !rule.active && prev.triggeredAt === rule.triggeredAt) {
          Object.assign(rule, { active: true, triggeredAt: null, triggerPrice: null });
          db.prepare('UPDATE alerts SET previous=NULL, observed=NULL, armed=? WHERE id=?').run(Date.now(), a.id);
        }
        put.run(JSON.stringify(rule), a.id);
      }
    },
    observe(symbol, quote, now = Date.now()) {
      if (!quote || !Number.isFinite(quote.price) || !Number.isSafeInteger(quote.time) ||
          quote.time > now + 60000 || quote.time < now - (quote.maxAge ?? 30 * 60000)) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const a of rules().filter(a => a.active && a.symbol === symbol)) {
          const row = get.get(a.id);
          if (quote.time <= (row.observed ?? 0)) continue;
          const prev = row.previous;
          db.prepare('UPDATE alerts SET previous=?, observed=? WHERE id=?').run(quote.price, quote.time, a.id);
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
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    due(now) {
      return db.prepare('SELECT * FROM telegram_queue WHERE failure IS NULL AND due<=? ORDER BY id LIMIT 20').all(now);
    },
    sent(id) { db.prepare('DELETE FROM telegram_queue WHERE id=?').run(id); },
    retry(id, due, failure = null) {
      db.prepare('UPDATE telegram_queue SET attempts=attempts+1,due=?,failure=? WHERE id=?').run(due, failure, id);
    },
  };
}
