import { isColorCell } from '../public/js/shared-preferences.js';
import { asWatchlists } from '../public/js/watchlist.js';

export function exportProfile(profile, preferences, exportedAt = new Date().toISOString()) {
  const current = profile.snapshot();
  const drawings = {};
  for (const [key, value] of Object.entries(current)) {
    if (key.startsWith('wickline.drawings.')) drawings[key.slice('wickline.drawings.'.length)] = value;
  }
  const cells = preferences.snapshot().entries.filter(([key]) => {
    if (key === 'theme' || key === 'preset') return true;
    const [kind, name, extra] = key.split(':');
    return !extra && (kind === 'template' || kind === 'default' || isColorCell(kind, name));
  });
  return {
    schemaVersion: 2,
    exportedAt,
    profile: {
      watchlist: asWatchlists(current['wickline.watchlist'] || []),
      drawings,
      preferences: Object.fromEntries(cells),
      alerts: current['wickline.alerts'],
    },
  };
}

import { validDrawing, validSymbol, validWatchEntry, validWatchlistRecord, validationError, record } from './record-validation.mjs';
import { cleanCell } from './shared-preferences.mjs';
import { validAlert } from './server-alerts.mjs';

export function validatePortableProfile(value) {
  if (!record(value) || Object.keys(value).sort().join(',') !== 'exportedAt,profile,schemaVersion' ||
      ![1, 2].includes(value.schemaVersion) || typeof value.exportedAt !== 'string' ||
      !Number.isFinite(Date.parse(value.exportedAt)) || !record(value.profile) ||
      Object.keys(value.profile).sort().join(',') !== 'alerts,drawings,preferences,watchlist' ||
      !Array.isArray(value.profile.watchlist) || !record(value.profile.drawings) ||
      !record(value.profile.preferences) || !Array.isArray(value.profile.alerts)) {
    throw validationError('Invalid Wickline export format');
  }
  const unique = (items, identity, label, valid) => {
    const seen = new Set();
    for (const item of items) {
      if (!valid(item)) throw validationError('Invalid ' + label + ' record');
      const id = identity(item);
      if (seen.has(id)) throw validationError('Duplicate ' + label + ' identity ' + id);
      seen.add(id);
    }
  };
  if (value.schemaVersion === 1) unique(value.profile.watchlist, item => item, 'watchlist', validWatchEntry);
  else unique(value.profile.watchlist, item => item.id, 'watchlist', validWatchlistRecord);
  for (const [symbol, drawings] of Object.entries(value.profile.drawings)) {
    if (!validSymbol(symbol) || !Array.isArray(drawings)) throw validationError('Invalid drawing collection');
    unique(drawings, item => item.id, 'drawing', validDrawing);
  }
  unique(value.profile.alerts, item => item.id, 'alert', validAlert);
  const preferences = value.profile.preferences;
  for (const [key, cell] of Object.entries(preferences)) {
    const [kind, name, extra] = key.split(':');
    if (extra || !(key === 'theme' || key === 'preset' || kind === 'template' ||
        kind === 'default' || isColorCell(kind, name))) throw validationError('Invalid preference key ' + key);
    cleanCell([key, cell]);
  }
  return { ...value.profile, watchlist: asWatchlists(value.profile.watchlist) };
}

export function previewPortableProfile(value, current) {
  const incoming = validatePortableProfile(value);
  const names = Object.keys(incoming.drawings);
  const drawingCount = Object.values(incoming.drawings).reduce((total, list) => total + list.length, 0);
  return {
    incoming: {
      watchlist: incoming.watchlist.reduce((n, list) => n + list.entries.length, 0),
      drawings: drawingCount,
      drawingSymbols: names.length,
      preferences: Object.keys(incoming.preferences).length,
      alerts: incoming.alerts.length,
    },
    existing: {
      watchlist: asWatchlists(current.profile.watchlist).reduce((n, list) => n + list.entries.length, 0),
      drawings: Object.values(current.profile.drawings).reduce((total, list) => total + list.length, 0),
      drawingSymbols: Object.keys(current.profile.drawings).length,
      preferences: Object.keys(current.profile.preferences).length,
      alerts: current.profile.alerts.length,
    },
  };
}
