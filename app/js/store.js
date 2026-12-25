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
  pages: [], // [{ id, type: 'pdf'|'image'|'blank', sourceId, index, layout, w, h, rotation, values, erased, added }]; values: filled-in form fields (see forms.js); erased: what was erased (see erase.js); added: what was written (see added.js)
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
  remember();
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

function remember() {
  undoStack.push(state.pages);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(state.pages);
  return show(undoStack.pop());
}

export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(state.pages);
  return show(redoStack.pop());
}

function show(pages) {
  state.pages = pages;
  state.dirty = true;
  pruneSelection();
  notify();
  return true;
}

// ---- Undo and redo of one page ----
//
// What was last done to a page, taken out of the history (or put back in it) as if the
// rest had been done without it: what was done since to other pages, or to their order,
// stays. The only thing pages share is what's typed in a form field that is on several of
// them, so that is undone on all of those.

const undone = new WeakMap(); // a page as undoing left it -> what does it again, also once other pages were changed

export const canUndoPage = (id) => lastChange(id, undoStack) >= 0;
export const canRedoPage = (id) => lastChange(id, redoStack) >= 0 || undone.has(pageById(id));

export function undoPage(id) {
  const changes = stepPage(id, undoStack, redoStack);
  if (changes) undone.set(changes[0][1], changes.map(([from, to]) => [to, from]));
  return Boolean(changes);
}

export function redoPage(id) {
  if (stepPage(id, redoStack, undoStack)) return true;
  const changes = undone.get(pageById(id));
  if (!changes) return false;
  const change = changer(changes);
  remember();
  redoStack.forEach((pages, i) => (redoStack[i] = change(pages)));
  return show(change(state.pages));
}

/** Where in a stack, from its end, a page was last something else than it is now; -1 if never. */
function lastChange(id, stack) {
  const page = pageById(id);
  const at = stack.findLastIndex((pages) => pages.find((p) => p.id === id) !== page);
  return page && at >= 0 && stack[at].some((p) => p.id === id) ? at : -1;
}

/** Move a page's last change from one stack to the other. Returns what it changed (see difference), or null. */
function stepPage(id, from, to) {
  const at = lastChange(id, from);
  if (at < 0) return null;
  const changes = difference(id, from[at + 1] ?? state.pages, from[at]);
  const change = changer(changes);
  to.push(state.pages);
  for (let i = at + 1; i < from.length; i++) from[i] = change(from[i]);
  const pages = change(state.pages);
  // Unless it changed other pages too, that step is no more.
  const next = from[at + 1] ?? pages;
  if (next.length === from[at].length && next.every((p, i) => p === from[at][i])) from.splice(at, 1);
  show(pages);
  return changes;
}

/** What turns a page in a page list into what it is in another: [from, to], and the same for pages with the same field filled in. */
function difference(id, pages, others) {
  const there = new Map(others.map((p) => [p.id, p]));
  const page = pages.find((p) => p.id === id);
  const changes = [[page, there.get(id)]];
  if (page.values !== there.get(id).values) {
    for (const p of pages) if (p !== page && there.has(p.id) && there.get(p.id).values !== p.values) changes.push([p, there.get(p.id)]);
  }
  return changes;
}

/** A function that makes such changes to a page list. The other pages may have changed since: only the field does in them. */
function changer(changes) {
  const made = new Map(changes);
  const shared = new Map(changes.slice(1).map((change) => [change[0].id, change]));
  return (pages) => pages.map((p) => {
    if (!made.has(p)) made.set(p, shared.has(p.id) ? withField(p, ...shared.get(p.id)) : p);
    return made.get(p);
  });
}

function withField(page, from, to) {
  const { values: old, ...rest } = page;
  const values = { ...old };
  for (const id of new Set([from, to].flatMap((p) => Object.keys(p.values ?? {})))) {
    if (from.values?.[id] === to.values?.[id]) continue;
    if (to.values?.[id]) values[id] = to.values[id];
    else delete values[id];
  }
  return Object.keys(values).length ? { ...rest, values } : rest;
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
