// The page grid: one card per page, kept in sync with state.pages without
// rebuilding (so thumbnails, transitions and scroll position survive edits).

import Sortable from '../vendor/sortable.esm.js';
import { state, setSelection, indexOfPage } from './store.js';
import { reorder } from './actions.js';
import { requestThumb, thumbKey, cachedThumb } from './render.js';
import { t } from './i18n.js';
import { icon, clamp, stripExt, escapeHtml } from './util.js';

const cards = new Map(); // page id -> card element
let grid;
let scroller;
let handlers;
let observer;
let sorting = false;
let dragGroup = null;
let lastDragEnd = 0;
let lastOrder = [];
let dropMarker = null;
let rowsQueued = false;

/**
 * handlers: onCardAction(action, id), onContextMenu(x, y, id|null), onOpen(id)
 */
export function initGrid(gridEl, scrollerEl, eventHandlers) {
  grid = gridEl;
  scroller = scrollerEl;
  handlers = eventHandlers;
  observer = new IntersectionObserver(onIntersect, { root: scroller, rootMargin: '600px 0px' });
  // Width, zoom and the sidebar change where rows break.
  new ResizeObserver(queueRowStarts).observe(grid);

  grid.addEventListener('click', onClick);
  grid.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.card');
    if (el && !e.target.closest('.actions, .check, .tab')) handlers.onOpen(el.dataset.id);
  });
  scroller.addEventListener('click', (e) => {
    if (!e.target.closest('.card, .empty') && performance.now() - lastDragEnd > 150 && state.selection.size) setSelection([]);
  });
  scroller.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.empty')) return;
    e.preventDefault();
    const el = e.target.closest('.card');
    const id = el?.dataset.id ?? null;
    if (id && !state.selection.has(id)) setSelection([id], { anchor: id, cursor: id });
    handlers.onContextMenu(e.clientX, e.clientY, id);
  });

  Sortable.create(grid, {
    animation: 160,
    easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)',
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 6,
    delay: 180,
    delayOnTouchOnly: true,
    filter: '.actions, .check, .tab',
    preventOnFilter: false,
    draggable: '.card',
    ghostClass: 'is-placeholder',
    fallbackClass: 'is-floating',
    scroll: scroller,
    scrollSensitivity: 90,
    scrollSpeed: 18,
    bubbleScroll: false,
    onStart: onSortStart,
    onEnd: onSortEnd,
  });
}

// ---- Rendering ----

export function renderGrid() {
  const pages = state.pages;
  const orderChanged = pages.length !== lastOrder.length || pages.some((p, i) => p.id !== lastOrder[i]);
  const animate = orderChanged && !sorting && pages.length <= 400;
  const before = animate ? rectsOfVisibleCards() : null;
  const created = [];

  const seen = new Set();
  pages.forEach((page, i) => {
    let el = cards.get(page.id);
    if (!el) {
      el = createCard();
      cards.set(page.id, el);
      created.push(el);
    }
    updateCard(el, page, i, pages[i - 1]);
    seen.add(page.id);
  });
  for (const [id, el] of cards) {
    if (seen.has(id)) continue;
    observer.unobserve(el);
    el.remove();
    cards.delete(id);
  }
  if (!sorting) {
    let ref = grid.firstElementChild;
    for (const page of pages) {
      const el = cards.get(page.id);
      if (el === ref) ref = ref.nextElementSibling;
      else grid.insertBefore(el, ref);
    }
  }
  for (const el of created) observer.observe(el);
  grid.classList.toggle('has-selection', state.selection.size > 0);
  lastOrder = pages.map((p) => p.id);
  if (!sorting) queueRowStarts();

  if (before) {
    for (const [el, r0] of before) {
      if (!el.isConnected) continue;
      const r1 = el.getBoundingClientRect();
      const dx = r0.left - r1.left;
      const dy = r0.top - r1.top;
      if (dx || dy) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.3, 0.7, 0.3, 1)' });
    }
    if (created.length <= 40) {
      for (const el of created) el.animate([{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'ease-out' });
    }
  }
}

function queueRowStarts() {
  if (rowsQueued) return;
  rowsQueued = true;
  requestAnimationFrame(() => {
    rowsQueued = false;
    if (!sorting) markRowStarts();
  });
}

// A run of pages from one file that wraps onto a new row repeats a short tab at
// the start of that row, so the pages there still read as part of their file.
function markRowStarts() {
  let previous = null;
  let previousTop = 0;
  for (const el of grid.children) {
    const top = el.offsetTop;
    const page = el._page;
    const cont = !!previous && top !== previousTop && page?.type !== 'blank' && page?.sourceId === previous._page?.sourceId;
    if (el._c.cont !== cont) {
      el._c.cont = cont;
      el.classList.toggle('cont', cont);
    }
    previous = el;
    previousTop = top;
  }
}

function rectsOfVisibleCards() {
  const rects = new Map();
  for (const el of cards.values()) if (el._visible) rects.set(el, el.getBoundingClientRect());
  return rects;
}

const CARD_TEXT = {
  select: escapeHtml(t('Select page')),
  left: escapeHtml(t('Rotate left')),
  right: escapeHtml(t('Rotate right')),
  preview: escapeHtml(t('Preview')),
  run: escapeHtml(t('Select this group of pages')),
  delete: escapeHtml(t('Delete')),
};

function createCard() {
  const el = document.createElement('div');
  el.className = 'card';
  el.setAttribute('role', 'option');
  el.innerHTML = `
    <button type="button" class="tab caps" tabindex="-1" title="${CARD_TEXT.run}"></button>
    <button type="button" class="check" tabindex="-1" aria-label="${CARD_TEXT.select}">${icon('check')}</button>
    <div class="actions">
      <button type="button" data-act="rotate-left" tabindex="-1" title="${CARD_TEXT.left}">${icon('rotate-ccw')}</button>
      <button type="button" data-act="rotate-right" tabindex="-1" title="${CARD_TEXT.right}">${icon('rotate-cw')}</button>
      <button type="button" data-act="preview" tabindex="-1" title="${CARD_TEXT.preview}">${icon('expand')}</button>
      <button type="button" data-act="delete" tabindex="-1" title="${CARD_TEXT.delete}">${icon('trash')}</button>
    </div>
    <div class="thumb"><div class="sheet"><img alt="" draggable="false"></div></div>
    <div class="meta"><span class="num"></span><span class="src"><span></span></span></div>`;
  el._c = {}; // last rendered values, to skip DOM writes that wouldn't change anything
  return el;
}

function updateCard(el, page, i, previous) {
  const c = el._c;
  el._page = page;
  if (c.id !== page.id) {
    el.dataset.id = page.id;
    c.id = page.id;
  }
  if (c.num !== i + 1) {
    c.num = i + 1;
    el.querySelector('.num').textContent = c.num;
    el.setAttribute('aria-label', t('Page {n}', { n: c.num }));
  }
  const selected = state.selection.has(page.id);
  if (c.selected !== selected) {
    c.selected = selected;
    el.classList.toggle('selected', selected);
    el.setAttribute('aria-selected', String(selected));
  }
  const isCursor = state.cursor === page.id;
  if (c.cursor !== isCursor) {
    c.cursor = isCursor;
    el.classList.toggle('cursor', isCursor);
  }
  if (c.w !== page.w || c.h !== page.h) {
    c.w = page.w;
    c.h = page.h;
    const longest = Math.max(page.w, page.h);
    el.style.setProperty('--fw', (page.w / longest).toFixed(4));
    el.style.setProperty('--fh', (page.h / longest).toFixed(4));
  }
  if (c.rotation !== page.rotation) {
    // Turn the shortest way from the previous angle so 270 -> 0 spins forward, not back.
    if (c.rotation === undefined) c.angle = page.rotation;
    else {
      let d = ((((page.rotation - c.rotation) % 360) + 540) % 360) - 180;
      if (d === -180) d = 180;
      c.angle += d;
    }
    c.rotation = page.rotation;
    el.style.setProperty('--rot', `${c.angle}deg`);
  }
  const labelKey = `${page.type}:${page.sourceId}:${page.index}`;
  if (c.label !== labelKey) {
    c.label = labelKey;
    setLabel(el, page);
  }
  // The first page of each run of pages from one file carries that file's divider tab.
  const first = page.type !== 'blank' && page.sourceId !== previous?.sourceId;
  if (c.first !== first) {
    c.first = first;
    el.classList.toggle('first', first);
  }
  ensureThumb(el, page);
}

function setLabel(el, page) {
  const src = el.querySelector('.src');
  const text = src.firstElementChild;
  el.classList.toggle('blank', page.type === 'blank');
  if (page.type === 'blank') {
    text.textContent = t('Blank page');
    el.style.removeProperty('--c');
    el.style.removeProperty('--ci');
    src.title = t('Blank page');
    return;
  }
  const source = state.sources.get(page.sourceId);
  const name = stripExt(source.name);
  if (page.type === 'pdf') {
    text.textContent = source.pageCount > 1 ? t('{name} · p{n}', { name, n: page.index + 1 }) : name;
    const params = { name: source.name, n: page.index + 1, total: source.pageCount };
    src.title = source.raster ? t('{name}, page {n} of {total} (converted to an image)', params) : t('{name}, page {n} of {total}', params);
  } else {
    text.textContent = name;
    src.title = t('{name} (image)', { name: source.name });
  }
  el.style.setProperty('--c', source.color);
  el.style.setProperty('--ci', source.ink);
  el.querySelector('.tab').textContent = name;
}

// ---- Thumbnails (loaded lazily as cards come near the viewport) ----

function onIntersect(entries) {
  for (const entry of entries) {
    const el = entry.target;
    el._visible = entry.isIntersecting;
    if (el._visible && el._page) ensureThumb(el, el._page);
  }
}

function ensureThumb(el, page) {
  const key = thumbKey(page);
  if (el._thumbKey !== key) {
    el._thumbKey = key;
    el._thumbState = null;
    el.classList.remove('loaded', 'thumb-error');
  }
  if (el._thumbState) return;
  if (!key) {
    el._thumbState = 'done';
    return;
  }
  const url = cachedThumb(key);
  if (url) {
    showThumb(el, url);
    return;
  }
  if (!el._visible) return;
  el._thumbState = 'loading';
  requestThumb(page, () => el._visible && el.isConnected && el._thumbKey === key).then(
    (result) => {
      if (el._thumbKey !== key) return;
      if (result) showThumb(el, result);
      else {
        el._thumbState = null;
        if (el._visible && el.isConnected) ensureThumb(el, el._page);
      }
    },
    (err) => {
      if (el._thumbKey !== key) return;
      el._thumbState = 'error';
      el.classList.add('thumb-error');
      console.warn('Could not render thumbnail', err);
    },
  );
}

function showThumb(el, url) {
  el._thumbState = 'done';
  const img = el.querySelector('img');
  if (img.getAttribute('src') === url && img.complete) {
    el.classList.add('loaded');
    return;
  }
  img.onload = () => el.classList.add('loaded');
  img.src = url;
}

// ---- Mouse selection ----

function onClick(e) {
  if (performance.now() - lastDragEnd < 150) return;
  const el = e.target.closest('.card');
  if (!el) return;
  const id = el.dataset.id;
  const action = e.target.closest('[data-act]');
  if (action) return handlers.onCardAction(action.dataset.act, id);
  if (e.target.closest('.check')) return toggle(id);
  if (e.target.closest('.tab')) return selectRun(id);
  if (e.shiftKey) selectRange(id, e.ctrlKey || e.metaKey);
  else if (e.ctrlKey || e.metaKey) toggle(id);
  else setSelection([id], { anchor: id, cursor: id });
}

function toggle(id) {
  const next = new Set(state.selection);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  setSelection(next, { anchor: id, cursor: id });
}

/** Select the run of pages from one file that starts at this page. */
// The whole run of pages from one file around this page (a continuation tab sits
// partway through it).
function selectRun(id) {
  const i = indexOfPage(id);
  const sourceId = state.pages[i].sourceId;
  let start = i;
  let end = i;
  while (start > 0 && state.pages[start - 1].sourceId === sourceId) start--;
  while (end + 1 < state.pages.length && state.pages[end + 1].sourceId === sourceId) end++;
  const ids = state.pages.slice(start, end + 1).map((p) => p.id);
  setSelection(ids, { anchor: ids[0], cursor: ids.at(-1) });
}

function selectRange(toId, additive) {
  const to = indexOfPage(toId);
  let from = indexOfPage(state.anchor ?? state.cursor);
  if (from < 0) from = to;
  const [lo, hi] = from < to ? [from, to] : [to, from];
  const ids = state.pages.slice(lo, hi + 1).map((p) => p.id);
  setSelection(additive ? [...state.selection, ...ids] : ids, { anchor: state.pages[from].id, cursor: toId });
}

// ---- Keyboard navigation ----

/** direction: 'left' | 'right' | 'up' | 'down' | 'home' | 'end' */
export function navigate(direction, extend) {
  const pages = state.pages;
  if (!pages.length) return;
  let i = indexOfPage(state.cursor);
  let j;
  if (i < 0) {
    i = indexOfPage([...state.selection].at(-1));
    j = i >= 0 ? i : direction === 'end' ? pages.length - 1 : 0;
  } else {
    const cols = columnCount();
    j = { left: i - 1, right: i + 1, up: i - cols, down: i + cols, home: 0, end: pages.length - 1 }[direction];
  }
  j = clamp(j, 0, pages.length - 1);
  const id = pages[j].id;
  if (extend) {
    const anchor = state.anchor ?? pages[Math.max(i, 0)].id;
    const a = indexOfPage(anchor);
    const [lo, hi] = a < j ? [a, j] : [j, a];
    setSelection(pages.slice(lo, hi + 1).map((p) => p.id), { anchor, cursor: id });
  } else {
    setSelection([id], { anchor: id, cursor: id });
  }
  scrollToPage(id);
}

function columnCount() {
  const first = grid.firstElementChild;
  if (!first) return 1;
  let n = 0;
  for (const el of grid.children) {
    if (el.offsetTop !== first.offsetTop) break;
    n++;
  }
  return Math.max(1, n);
}

export function scrollToPage(id, behavior = 'auto') {
  cards.get(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
}

// ---- Drag to reorder ----

function onSortStart(evt) {
  sorting = true;
  document.body.classList.add('sorting');
  const id = evt.item.dataset.id;
  if (!state.selection.has(id)) setSelection([id], { anchor: id, cursor: id });
  // Dragging one of several selected pages moves all of them together.
  if (state.selection.size > 1) {
    dragGroup = state.pages.filter((p) => state.selection.has(p.id)).map((p) => p.id);
    if (Sortable.ghost) Sortable.ghost.dataset.count = dragGroup.length;
    for (const other of dragGroup) if (other !== id) cards.get(other)?.classList.add('drag-companion');
  }
}

function onSortEnd(evt) {
  sorting = false;
  lastDragEnd = performance.now();
  document.body.classList.remove('sorting');
  for (const el of grid.querySelectorAll('.drag-companion')) el.classList.remove('drag-companion');

  const id = evt.item.dataset.id;
  let order = [...grid.children].map((el) => el.dataset.id);
  if (dragGroup) {
    const group = new Set(dragGroup);
    order = order.filter((x) => x === id || !group.has(x));
    order.splice(order.indexOf(id), 1, ...dragGroup);
    dragGroup = null;
  }
  const byId = new Map(state.pages.map((p) => [p.id, p]));
  const pages = order.map((x) => byId.get(x));
  // Put the DOM back in state order if nothing changed (or something went wrong).
  if (pages.length !== state.pages.length || pages.includes(undefined) || !reorder(pages)) renderGrid();
}

// ---- Dropping files between pages ----

/** Where files dropped at (x, y) should be inserted, plus the card to mark. */
export function dropTargetAt(x, y) {
  const els = [...grid.children];
  if (!els.length) return { index: 0 };
  const lastRect = els.at(-1).getBoundingClientRect();
  if (y > lastRect.bottom + 8) return { index: els.length, el: els.at(-1), side: 'after' };
  let best = null;
  let bestScore = Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const score = dy * 10 + dx; // prefer the row under the pointer
    if (score < bestScore) {
      bestScore = score;
      best = { el, r };
    }
  }
  const after = x > best.r.left + best.r.width / 2;
  const i = indexOfPage(best.el.dataset.id);
  return { index: after ? i + 1 : i, el: best.el, side: after ? 'after' : 'before' };
}

export function showDropMarker(target) {
  if (dropMarker === target?.el && dropMarker?.classList.contains(`drop-${target.side}`)) return;
  clearDropMarker();
  if (!target?.el) return;
  target.el.classList.add(`drop-${target.side}`);
  dropMarker = target.el;
}

export function clearDropMarker() {
  dropMarker?.classList.remove('drop-before', 'drop-after');
  dropMarker = null;
}
