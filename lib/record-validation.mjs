import { FIB_LIMITS, FIB_OPTIONS } from '../public/js/fib.js';
import { safeColor } from '../public/js/script-sanitize.js';
import { STROKE_STYLES, STROKE_WIDTH } from '../public/js/stroke.js';
import { STYLE_KEYS } from '../public/js/templates.js';
import { cleanList, isSection } from '../public/js/watchlist.js';

export const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const onlyFields = (value, fields) => record(value) && Object.keys(value).every(key => fields.includes(key));
export const recordId = id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id);
export const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
export const validationError = message => Object.assign(new Error(message), { status: 400 });

export function validSymbol(value) {
  // Legacy watchlists can contain bare tickers. Exchange-qualified tickers retain punctuation and Unicode.
  return typeof value === 'string' && value.length <= 200 && !isSection(value) &&
    /^(?:[^:\s<>\p{Cc}]+:)?[^:\s<>\p{Cc}]+$/u.test(value);
}

export function validWatchEntry(value) {
  if (!isSection(value)) return validSymbol(value);
  return !/\p{Cc}/u.test(value) && cleanList([value])[0] === value;
}

export function validWatchlistRecord(value) {
  if (!onlyFields(value, ['id', 'name', 'entries']) || !recordId(value.id) ||
      typeof value.name !== 'string' || value.name !== value.name.trim() ||
      !value.name || value.name.length > 40 || !Array.isArray(value.entries)) return false;
  const entries = new Set(value.entries);
  return entries.size === value.entries.length && value.entries.every(validWatchEntry);
}

function validFib(fib) {
  if (!onlyFields(fib, [...FIB_OPTIONS, 'levels'])) return false;
  if (!FIB_OPTIONS.every(k => !(k in fib) || typeof fib[k] === 'boolean')) return false;
  return !('levels' in fib) || (Array.isArray(fib.levels) && fib.levels.length <= FIB_LIMITS.maxLevels &&
    fib.levels.every(level => onlyFields(level, ['value', 'color', 'on']) && Number.isFinite(level.value) &&
      Math.abs(level.value) <= FIB_LIMITS.maxAbs && (!('color' in level) || typeof level.color === 'string' && /^#[\da-f]{6}$/i.test(level.color)) &&
      (!('on' in level) || typeof level.on === 'boolean')));
}

// Drawings and saved drawing styles use the same rendering properties.
export function validStyleFields(value) {
  return (!('color' in value) || !!safeColor(value.color, null)) &&
    (!('width' in value) || Number.isFinite(value.width) && value.width >= STROKE_WIDTH.min && value.width <= STROKE_WIDTH.max) &&
    (!('style' in value) || STROKE_STYLES.includes(value.style)) &&
    (!('size' in value) || Number.isInteger(value.size) && value.size >= 8 && value.size <= 64) &&
    (!('labels' in value) || typeof value.labels === 'boolean') &&
    (!('labelPos' in value) || ['left', 'center', 'right'].includes(value.labelPos)) &&
    (!('fib' in value) || validFib(value.fib));
}

export const validStyle = value => onlyFields(value, STYLE_KEYS) && validStyleFields(value);

const drawingFields = ['id', 'type', 'p1', 'p2', 'p3', 'locked', 'text', 'label', ...STYLE_KEYS];
// Required coordinates per anchor. The original profile also accepted price-only arrow markers.
const anchors = {
  hline: ['price'], vline: ['time'], avwap: ['time'], arrowUp: ['price'], arrowDown: ['price'],
  text: ['both'], hray: ['both'], trend: ['both', 'both'], ray: ['both', 'both'],
  extended: ['both', 'both'], arrow: ['both', 'both'], rect: ['both', 'both'],
  fib: ['both', 'both'], measure: ['both', 'both'], channel: ['both', 'both', 'both'],
  long: ['both', 'both', 'price'], short: ['both', 'both', 'price'],
};

export function validDrawing(value) {
  if (!onlyFields(value, drawingFields) || !recordId(value.id) || typeof value.type !== 'string' ||
      !Object.hasOwn(anchors, value.type) || !validStyleFields(value)) return false;
  if (('locked' in value && typeof value.locked !== 'boolean') ||
      ['text', 'label'].some(key => key in value && typeof value[key] !== 'string')) return false;
  return ['p1', 'p2', 'p3'].every((key, i) => {
    const point = value[key], required = anchors[value.type][i];
    if (!(key in value)) return !required;
    if (!onlyFields(point, ['price', 'time']) || !Object.keys(point).length) return false;
    if (!Object.values(point).every(Number.isFinite)) return false;
    return (!(required === 'price' || required === 'both') || 'price' in point) &&
      (!(required === 'time' || required === 'both') || 'time' in point);
  });
}
