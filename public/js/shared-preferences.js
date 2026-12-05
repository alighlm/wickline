// The browser still reads Wickline's original storage format. Send individual changes so
// editing a candle color on one device cannot overwrite another device's drawing template.
export const preferenceKeys = ['theme', 'appearance', 'drawingTemplates', 'drawingDefaults'];
const modes = ['light', 'dark'];
const fields = ['accent', 'bg', 'panel', 'border', 'text', 'muted', 'chartBg', 'grid',
  'scaleText', 'crosshair', 'up', 'down', 'wickUp', 'wickDown', 'line'];

export function cells(key, value) {
  if (key === 'theme') return { theme: value === 'light' ? 'light' : 'dark' };
  if (key === 'drawingTemplates') return Object.fromEntries((Array.isArray(value) ? value : [])
    .filter(item => item?.id && item.tool).map(item => ['template:' + item.id, item]));
  if (key === 'drawingDefaults') return Object.fromEntries(Object.entries(value || {})
    .map(([tool, style]) => ['default:' + tool, style]));
  const result = { preset: value?.preset || 'crimson' };
  for (const mode of modes) for (const field of fields) {
    const color = value?.custom?.[mode]?.[field];
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) result[mode + ':' + field] = color;
  }
  return result;
}

export function changes(key, previous, value) {
  const before = cells(key, previous), after = cells(key, value);
  return Object.keys({ ...before, ...after }).filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map(k => [k, after[k] ?? null]);
}

export function unpack(entries) {
  const appearance = { preset: 'crimson', custom: { dark: {}, light: {} } };
  const result = { theme: 'dark', appearance, drawingTemplates: [], drawingDefaults: {} };
  for (const [key, value] of entries) {
    if (key === 'theme') result.theme = value;
    else if (key === 'preset') appearance.preset = value;
    else {
      const [kind, name] = key.split(':');
      if (kind === 'template') result.drawingTemplates.push(value);
      else if (kind === 'default') result.drawingDefaults[name] = value;
      else appearance.custom[kind][name] = value;
    }
  }
  return result;
}

export const isColorCell = (kind, name) => modes.includes(kind) && fields.includes(name);
