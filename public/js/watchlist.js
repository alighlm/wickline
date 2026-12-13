// Each watchlist keeps its order and sections as an array of strings: symbols ("YAHOO:AAPL")
// and section headings ("§Crypto"). Older profiles stored just one such array;
// asWatchlists wraps it as the default named list without changing its entries.
// Pure functions, unit-tested in test/watchlist.test.mjs; quote-list.js draws the list.

const MARK = '§';
const MAX_NAME = 40;

export const isSection = (entry) => typeof entry === 'string' && entry.startsWith(MARK);
export const sectionName = (entry) => entry.slice(MARK.length);
export const sectionOf = (name) => MARK + name;
/** The symbols alone, in order. */
export const symbolsOf = (list) => list.filter((e) => !isSection(e));

// The profile still has one watchlist key. Older values are a single array of entries;
// newer values are named lists with stable IDs so edits from two devices can be merged.
export const DEFAULT_WATCHLIST_ID = 'default';
export const asWatchlists = (value) => Array.isArray(value) && value.length &&
  value.every(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string')
  ? value : [{ id: DEFAULT_WATCHLIST_ID, name: 'Default', entries: Array.isArray(value) ? value : [] }];

export function cleanWatchlists(value) {
  const seen = new Set();
  const out = [];
  for (const item of asWatchlists(value)) {
    if (!/^[\w-]{1,100}$/.test(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({ id: item.id, name: String(item.name || 'Watchlist').trim().slice(0, MAX_NAME) || 'Watchlist',
      entries: cleanList(item.entries) || [] });
  }
  return out.length ? out : [{ id: DEFAULT_WATCHLIST_ID, name: 'Default', entries: [] }];
}

export function uniqueListName(lists, name, except = null) {
  const base = String(name ?? '').trim().slice(0, MAX_NAME) || 'Watchlist';
  const taken = new Set(lists.filter(list => list.id !== except).map(list => list.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const suffix = ` ${i}`;
    const candidate = base.slice(0, MAX_NAME - suffix.length) + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

// Apply an edit to one list while keeping additions made on another device.
export function mergeWatchEntries(current, before, after) {
  const old = new Set(before);
  const wanted = new Set(after);
  const items = new Set(current.filter(entry => !old.has(entry) || wanted.has(entry)));
  for (const entry of after) items.add(entry);
  const retained = before.filter(entry => wanted.has(entry));
  return JSON.stringify(retained) === JSON.stringify(after)
    ? [...items] : [...after.filter(entry => items.has(entry)), ...[...items].filter(entry => !wanted.has(entry))];
}

export function mergeWatchlists(currentValue, beforeValue, afterValue, importing = false) {
  const current = asWatchlists(currentValue), before = asWatchlists(beforeValue), after = asWatchlists(afterValue);
  const old = new Map(before.map(item => [item.id, item]));
  const wanted = new Set(after.map(item => item.id));
  const items = new Map(current.filter(item => !old.has(item.id) || wanted.has(item.id)).map(item => [item.id, item]));
  for (const item of after) {
    const existing = items.get(item.id);
    if (importing && existing) {
      items.set(item.id, { ...existing, entries: mergeWatchEntries(existing.entries, existing.entries,
        [...existing.entries, ...item.entries.filter(entry => !existing.entries.includes(entry))]) });
      continue;
    }
    if (old.has(item.id) && !existing) continue;
    items.set(item.id, existing && old.has(item.id)
      ? { id: item.id, name: old.get(item.id).name === item.name ? existing.name : item.name,
        entries: mergeWatchEntries(existing.entries, old.get(item.id).entries, item.entries) }
      : item);
  }
  const retained = before.filter(item => wanted.has(item.id)).map(item => item.id);
  return JSON.stringify(retained) === JSON.stringify(after.map(item => item.id)) || importing
    ? [...items.values()]
    : [...after.filter(item => items.has(item.id)).map(item => items.get(item.id)),
      ...[...items.values()].filter(item => !wanted.has(item.id))];
}

/** A saved list made safe: strings only, no repeats, no blank section names. Not an array: null. */
export function cleanList(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const entry = isSection(raw) ? sectionOf(sectionName(raw).trim().slice(0, MAX_NAME)) : raw.trim();
    if (!entry || entry === MARK || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** A section name that isn't taken yet ("New section", then "New section 2"...). `except`: a name being renamed. */
export function uniqueName(list, name, except = null) {
  const base = String(name ?? '').trim().slice(0, MAX_NAME) || 'Section';
  const taken = new Set(list.filter(isSection).map(sectionName).filter((n) => n !== except));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Adds an empty section at the end: { list, name } (the name made unique). */
export function addSection(list, name) {
  const unique = uniqueName(list, name);
  return { list: [...list, sectionOf(unique)], name: unique };
}

/** Renames a section: { list, name }. A blank new name keeps the old one. */
export function renameSection(list, from, to) {
  const unique = String(to ?? '').trim() ? uniqueName(list, to, from) : from;
  return { list: list.map((e) => (e === sectionOf(from) ? sectionOf(unique) : e)), name: unique };
}

/** Removes a section's heading; its symbols join the section above (or the top of the list). */
export const removeSection = (list, name) => list.filter((e) => e !== sectionOf(name));

/** What dragging the entry at index i moves: [start, count] (a symbol alone, a section with its symbols). */
export function blockAt(list, i) {
  if (!isSection(list[i])) return [i, 1];
  let j = i + 1;
  while (j < list.length && !isSection(list[j])) j++;
  return [i, j - i];
}

/**
 * Moves the entry at index `from` so that it lands just before the entry now at index `to`
 * (list.length: at the end). A section moves with its symbols, and only between sections, so it
 * never splits another one or takes the ungrouped symbols at the top. Returns a new list.
 */
export function moveEntry(list, from, to) {
  if (from < 0 || from >= list.length) return list;
  const [start, count] = blockAt(list, from);
  const block = list.slice(start, start + count);
  const rest = [...list.slice(0, start), ...list.slice(start + count)];
  let at = Math.max(0, Math.min(to, list.length));
  if (at > start + count) at -= count;
  else if (at > start) at = start; // dropped onto itself
  if (isSection(list[start])) while (at < rest.length && !isSection(rest[at])) at++;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** The section each symbol is in ('' above the first section): Map symbol → section name. */
export function sectionsBySymbol(list) {
  const out = new Map();
  let current = '';
  for (const e of list) {
    if (isSection(e)) current = sectionName(e);
    else out.set(e, current);
  }
  return out;
}
