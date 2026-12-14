import { store, esc, uid } from './util.js';

const KEY = 'notes';
export const markerVisibility = () => store.get('noteMarkersVisible', true) !== false;
export const setMarkerVisibility = (visible) => store.set('noteMarkersVisible', !!visible);
export function allNotes() {
  const rows = store.get(KEY, []);
  return Array.isArray(rows) ? rows.filter(n => n && typeof n.id === 'string' && typeof n.symbol === 'string'
    && Number.isFinite(n.time) && typeof n.text === 'string') : [];
}
export function saveNote(note) {
  const rows = allNotes();
  const now = Date.now();
  const clean = { id: note.id || uid(), symbol: String(note.symbol), time: Number(note.time), text: String(note.text).trim(),
    createdAt: note.createdAt || now, updatedAt: now };
  const i = rows.findIndex(n => n.id === clean.id);
  if (i < 0) rows.push(clean); else rows[i] = clean;
  store.set(KEY, rows);
  return clean;
}
export function deleteNote(id) { store.set(KEY, allNotes().filter(n => n.id !== id)); }
export const sortedNotes = (symbol, all = false) => allNotes().filter(n => all || n.symbol === symbol)
  .sort((a, b) => b.time - a.time || b.createdAt - a.createdAt);

export function renderNotesList(notes, onOpen, onEdit, onDelete) {
  const list = document.createElement('div');
  list.className = 'notes-list';
  if (!notes.length) { list.innerHTML = '<div class="notes-empty">No notes yet</div>'; return list; }
  for (const note of notes) {
    const row = document.createElement('div'); row.className = 'note-row';
    const open = document.createElement('button'); open.className = 'note-open';
    open.innerHTML = `<b>${esc(note.symbol)}</b><time>${new Date(note.time * 1000).toLocaleString()}</time><span>${esc(note.text)}</span>`;
    open.addEventListener('click', () => onOpen(note));
    const edit = document.createElement('button'); edit.className = 'note-action'; edit.textContent = 'Edit'; edit.addEventListener('click', () => onEdit(note));
    const del = document.createElement('button'); del.className = 'note-action'; del.textContent = 'Delete'; del.addEventListener('click', () => onDelete(note));
    row.append(open, edit, del); list.append(row);
  }
  return list;
}
