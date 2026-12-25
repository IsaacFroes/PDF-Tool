// Edits to the page list. Each one is a single undoable step.

import { state, commit, setSelection, makeBlankPage, makeImagePage, copyPage } from './store.js';
import { movedMarks } from './erase.js';
import { movedItems } from './added.js';
import { pictureSize } from './pictures.js';
import { PAGE_SIZES, imageLayout, visualSize } from './geometry.js';
import { clamp, normAngle } from './util.js';

const targetSet = (ids) => (ids ? new Set(ids) : state.selection);

export function insertPages(pages, index = state.pages.length) {
  const out = state.pages.slice();
  out.splice(clamp(index, 0, out.length), 0, ...pages);
  // Highlight what was added, unless it's everything.
  commit(out, { select: state.pages.length ? pages.map((p) => p.id) : [] });
}

/** Add a blank page at index, sized like the page before it (or A4). */
export function insertBlank(index = state.pages.length) {
  const neighbour = state.pages[index - 1] ?? state.pages[index];
  const [w, h] = neighbour ? visualSize(neighbour) : PAGE_SIZES.a4;
  insertPages([makeBlankPage(w, h)], index);
}

export function rotate(delta, ids) {
  const target = targetSet(ids);
  if (!target.size) return;
  commit(state.pages.map((p) => (target.has(p.id) ? { ...p, rotation: normAngle(p.rotation + delta) } : p)));
}

/** Erase part of a page. mark: see erase.js. */
export function erase(id, mark) {
  commit(state.pages.map((p) => (p.id === id ? { ...p, erased: [...(p.erased ?? []), mark] } : p)));
}

/** Change what's written on a page (see added.js): items, or none. */
export function setAdded(id, items) {
  commit(state.pages.map((p) => {
    if (p.id !== id) return p;
    const { added, ...rest } = p;
    return items.length ? { ...rest, added: items } : rest;
  }));
}

/**
 * Put a watermark on pages, in place of any they have: { text, layout, opacity } (see
 * added.js), upright as each page is shown. null takes it off.
 */
export function setWatermark(ids, watermark) {
  const target = new Set(ids);
  const isWatermark = (item) => item.kind === 'watermark';
  commit(state.pages.map((p) => {
    if (!target.has(p.id) || (!watermark && !p.added?.some(isWatermark))) return p;
    const items = (p.added ?? []).filter((item) => !isWatermark(item));
    if (watermark) items.push({ kind: 'watermark', ...watermark, turn: p.rotation });
    const { added, ...rest } = p;
    return items.length ? { ...rest, added: items } : rest;
  }));
}

/**
 * Straighten and clean up an image page's photo (see pictures.js), or put it back as it
 * was: null. clear: what was erased and written on it goes, as it no longer fits the
 * picture; its watermark stays.
 */
export function setPhoto(id, photo, { clear = false } = {}) {
  commit(state.pages.map((p) => {
    if (p.id !== id) return p;
    const { photo: was, erased, added, ...rest } = p;
    const next = photo ? { ...rest, photo } : rest;
    const size = pictureSize(next);
    const { pw, ph } = imageLayout(size.width, size.height, p.layout);
    const items = clear ? added?.filter((item) => item.kind === 'watermark') : added;
    return { ...next, w: pw, h: ph, ...(erased && !clear ? { erased } : {}), ...(items?.length ? { added: items } : {}) };
  }));
}

export function remove(ids) {
  const target = targetSet(ids);
  if (!target.size) return 0;
  const lastIndex = state.pages.findLastIndex((p) => target.has(p.id));
  const remaining = state.pages.filter((p) => !target.has(p.id));
  const next = state.pages.slice(lastIndex + 1).find((p) => !target.has(p.id)) ?? remaining.at(-1);
  commit(remaining, { select: [], cursor: next?.id ?? null });
  return target.size;
}

/** Copies go right after each run of consecutive selected pages: 1,2,3 -> 1,2,3,1',2',3'. */
export function duplicate(ids) {
  const target = targetSet(ids);
  if (!target.size) return;
  const out = [];
  const created = [];
  let run = [];
  const flush = () => {
    const copies = run.map(copyPage);
    out.push(...copies);
    created.push(...copies.map((p) => p.id));
    run = [];
  };
  for (const p of state.pages) {
    if (!target.has(p.id) && run.length) flush();
    out.push(p);
    if (target.has(p.id)) run.push(p);
  }
  if (run.length) flush();
  commit(out, { select: created });
}

/** where: 'first' | 'last' | 'left' | 'right' | a 1-based position for the first moved page. */
export function move(where, ids) {
  const target = targetSet(ids);
  if (!target.size) return;
  const pages = state.pages;
  let out;
  if (where === 'left' || where === 'right') {
    out = pages.slice();
    if (where === 'left') {
      for (let i = 1; i < out.length; i++)
        if (target.has(out[i].id) && !target.has(out[i - 1].id)) [out[i - 1], out[i]] = [out[i], out[i - 1]];
    } else {
      for (let i = out.length - 2; i >= 0; i--)
        if (target.has(out[i].id) && !target.has(out[i + 1].id)) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  } else {
    const moving = pages.filter((p) => target.has(p.id));
    const rest = pages.filter((p) => !target.has(p.id));
    const at = where === 'first' ? 0 : where === 'last' ? rest.length : clamp(Math.round(where) - 1, 0, rest.length);
    out = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  }
  reorder(out);
}

/** Reverse the selected pages within their positions, or the whole document. */
export function reverse(ids) {
  const target = targetSet(ids);
  if (target.size < 2) {
    reorder(state.pages.slice().reverse());
    return;
  }
  const slots = [];
  state.pages.forEach((p, i) => target.has(p.id) && slots.push(i));
  const out = state.pages.slice();
  slots.forEach((slot, k) => (out[slot] = state.pages[slots[slots.length - 1 - k]]));
  reorder(out);
}

/** Commit a new order unless nothing actually moved. */
export function reorder(pages) {
  if (pages.length === state.pages.length && pages.every((p, i) => p === state.pages[i])) return false;
  commit(pages);
  return true;
}

export function setImageLayout(layout, ids) {
  const target = targetSet(ids);
  let changed = 0;
  const out = state.pages.map((p) => {
    if (!target.has(p.id) || p.type !== 'image') return p;
    changed++;
    const source = { id: p.sourceId, ...pictureSize(p) };
    const { w, h } = makeImagePage(source, layout);
    return {
      ...p, layout, w, h,
      ...(p.erased ? { erased: movedMarks(p.erased, source, p.layout, layout) } : {}),
      ...(p.added ? { added: movedItems(p.added, source, p.layout, layout) } : {}),
    };
  });
  if (changed) commit(out);
  return changed;
}

export function removeSource(sourceId) {
  commit(state.pages.filter((p) => p.sourceId !== sourceId));
}

export function clearAll() {
  commit([], { select: [], cursor: null });
}

// ---- Selection ----

export const selectAll = () => setSelection(state.pages.map((p) => p.id), { anchor: state.pages[0]?.id ?? null });
export const selectNone = () => setSelection([]);
export const selectSource = (sourceId) => {
  const ids = state.pages.filter((p) => p.sourceId === sourceId).map((p) => p.id);
  setSelection(ids, { anchor: ids[0] ?? null, cursor: ids[0] ?? null });
  return ids;
};
