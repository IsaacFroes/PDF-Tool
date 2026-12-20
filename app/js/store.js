// App state: the loaded source files, the ordered list of pages being edited,
// and the selection. Page objects are never mutated; every edit builds a new
// pages array and goes through commit(), which is what makes undo/redo cheap.

import { imageLayout } from './geometry.js';

// Each file's divider colour: CSS variables (styles.css) that change with light and dark.
const COLORS = 8;
const UNDO_LIMIT = 150;

let idCounter = 0;
let colorCounter = 0;
const newId = (prefix) => `${prefix}${++idCounter}`;

export const state = {
  sources: new Map(), // id -> { id, kind: 'pdf'|'image', name, size, color, ink, ... }
  pages: [], // [{ id, type: 'pdf'|'image'|'blank', sourceId, index, layout, w, h, rotation, values, erased }]; values: filled-in form fields (see forms.js); erased: what was erased (see erase.js)
  selection: new Set(), // page ids
  anchor: null, // where shift-click ranges start
  cursor: null, // page with keyboard focus
  dirty: false,
};

const undoStack = [];
const redoStack = [];
const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
}

const commitHooks = new Set();

/** fn(before, after) runs after each edit (not after undo or redo), with the page lists. */
export function onCommit(fn) {
  commitHooks.add(fn);
}

export function notify() {
  for (const fn of listeners) fn();
}

export function addSource(source) {
  source.id = newId('s');
  const n = (colorCounter++ % COLORS) + 1;
  source.color = `var(--file-${n})`;
  source.ink = `var(--file-${n}-ink)`;
  state.sources.set(source.id, source);
  return source;
}

/** Replace the page list as one undoable step. */
export function commit(pages, { select, cursor } = {}) {
  const before = state.pages;
  undoStack.push(state.pages);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  state.pages = pages;
  state.dirty = true;
  if (select) {
    state.selection = new Set(select);
    state.anchor = select[0] ?? null;
    state.cursor = select[select.length - 1] ?? state.cursor;
  }
  if (cursor !== undefined) state.cursor = cursor;
  pruneSelection();
  notify();
  for (const fn of commitHooks) fn(before, pages);
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(state.pages);
  state.pages = undoStack.pop();
  state.dirty = true;
  pruneSelection();
  notify();
  return true;
}

export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(state.pages);
  state.pages = redoStack.pop();
  state.dirty = true;
  pruneSelection();
  notify();
  return true;
}

function pruneSelection() {
  const ids = new Set(state.pages.map((p) => p.id));
  for (const id of state.selection) if (!ids.has(id)) state.selection.delete(id);
  if (!ids.has(state.anchor)) state.anchor = null;
  if (!ids.has(state.cursor)) state.cursor = null;
}

export function setSelection(ids, { anchor, cursor } = {}) {
  state.selection = new Set(ids);
  if (anchor !== undefined) state.anchor = anchor;
  if (cursor !== undefined) state.cursor = cursor;
  notify();
}

export const selectedPages = () => state.pages.filter((p) => state.selection.has(p.id));
export const indexOfPage = (id) => state.pages.findIndex((p) => p.id === id);
export const pageById = (id) => state.pages.find((p) => p.id === id);

// ---- Page factories ----

export function makePdfPage(source, index, w, h) {
  return { id: newId('p'), type: 'pdf', sourceId: source.id, index, w, h, rotation: 0 };
}

export function makeImagePage(source, layout) {
  const { pw, ph } = imageLayout(source.width, source.height, layout);
  return { id: newId('p'), type: 'image', sourceId: source.id, layout, w: pw, h: ph, rotation: 0 };
}

export function makeBlankPage(w, h) {
  return { id: newId('p'), type: 'blank', sourceId: null, w, h, rotation: 0 };
}

export function copyPage(page) {
  return { ...page, id: newId('p') };
}
