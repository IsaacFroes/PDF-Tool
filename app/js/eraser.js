// The eraser, in the preview: drag a box over part of the page, or go over it with a
// circle that follows the mouse. Each box or stroke is one step that can be undone.
// What it leaves on the page is in erase.js, and how it's saved in flatten.js.

import { erase } from './actions.js';
import { paintErased, touches, unturned } from './erase.js';
import { visualSize } from './geometry.js';
import { t } from './i18n.js';
import { state } from './store.js';
import { $, $$, clamp, prefs } from './util.js';

const bar = $('#eraser-bar');
const button = $('#pv-erase');
const size = $('#eraser-size');
const shapes = $$('[data-shape]', bar);

const saved = prefs.get('eraser', { shape: 'box', size: 40 });
let shape = saved.shape === 'circle' ? 'circle' : 'box';
let on = false;
let shown = null; // { page, sheet, fields, written, layer, redraw, onErased }: the page in the preview
let stroke = null; // what's being erased: { id, points } or { id, from, to }, in pixels of the sheet
let over = null; // { id: of the page, what: 'field' | 'writing' }, if something was erased over one of those
size.value = saved.size;

export const erasing = () => on;

export function setErasing(value) {
  on = value;
  stroke = null;
  over = null;
  bar.hidden = !on;
  button.setAttribute('aria-pressed', String(on));
  if (!shown) return;
  shown.layer?.remove();
  shown.layer = null;
  if (on) addLayer();
  update();
}

/**
 * The preview shows a page, on a canvas in sheet, an element of the same size. fields:
 * boxes where its form fields are, which aren't erased; written: those of what's written
 * on it, which isn't either. redraw() draws it again. onErased(commit, { overWritten })
 * gets to make the change, with the canvas showing it: if it was over what's written,
 * that's to be drawn again.
 */
export function eraserPage(page, sheet = null, { fields = [], written = [], redraw, onErased } = {}) {
  shown = page ? { page, sheet, fields, written, redraw, onErased, layer: null } : null;
  stroke = null;
  if (shown && on) addLayer();
  update();
}

/** The sheet has another canvas, which lacks what's being erased right now. */
export function eraserCanvas() {
  if (stroke?.points) paint(stroke.points);
}

// ---- The bar ----

function update() {
  for (const b of shapes) b.setAttribute('aria-pressed', String(b.dataset.shape === shape));
  $('#eraser-size-row').hidden = shape !== 'circle';
  if (!on || !shown) return;
  eraserHint(shown.page);
  shown.layer?.classList.toggle('circle', shape === 'circle');
  shown.layer?.classList.toggle('nothing', shown.page.type === 'blank');
}

/**
 * Say how to erase on a page, and what becomes of it. The bar's height depends on it, and
 * the room for the page on that, so it's before working out how large the page is shown.
 */
export function eraserHint(page) {
  if (over?.id !== page.id) over = null;
  const blank = page.type === 'blank';
  say('#eraser-how',
    blank ? t('There’s nothing to erase on a blank page.') :
    shape === 'circle' ? t('Click or drag over what you want to erase.') :
    t('Drag a box over what you want to erase.'));
  say('#eraser-note',
    blank ? '' :
    over?.what === 'field' ? t('Form fields stay: to remove what’s in one, clear it.') :
    over?.what === 'writing' ? t('What you wrote stays: to remove it, choose it while writing on the page, and press Delete.') :
    page.type === 'pdf' && !state.sources.get(page.sourceId).raster
      ? t('It’s left out of the PDF you save, not just covered. The page is saved as a picture, and the rest of its text can still be searched.')
      : t('It’s left out of the PDF you save, not just covered.'));
}

/** Screen readers read it out when it changes, so only then. */
function say(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text;
}

function choose(value) {
  if (stroke) return;
  shape = value;
  remember();
  hideCursor();
  update();
}

const remember = () => prefs.set('eraser', { shape, size: Number(size.value) });

for (const b of shapes) b.addEventListener('click', () => choose(b.dataset.shape));
size.addEventListener('input', () => {
  remember();
  // The circle, in the middle of what's shown of the page, to see how large it is.
  if (!shown?.layer) return;
  const view = shown.sheet.parentElement.getBoundingClientRect();
  const r = shown.layer.getBoundingClientRect();
  const middle = (a, b, c, d) => (Math.max(a, c) + Math.min(b, d)) / 2;
  placeCircle(middle(r.left, r.right, view.left, view.right) - r.left, middle(r.top, r.bottom, view.top, view.bottom) - r.top);
});
size.addEventListener('change', hideCursor);

/** The keys of the eraser; true if it was one. Without Ctrl, Alt or ⌘. */
export function eraserKey(key) {
  if (key === 'b') choose('box');
  else if (key === 'c') choose('circle');
  else if (shape === 'circle' && (key === '+' || key === '-')) {
    const step = Number(size.value) < 40 ? 4 : 10;
    size.value = Number(size.value) + (key === '+' ? step : -step);
    remember();
    if (shown?.layer?.matches(':hover')) placeCircle(shown.at?.[0] ?? 0, shown.at?.[1] ?? 0);
  } else if (key === 'Escape') {
    if (stroke) cancel();
    else setErasing(false);
  } else return false;
  return true;
}

// ---- On the page ----

function addLayer() {
  const layer = document.createElement('div');
  layer.className = 'eraser-layer';
  layer.innerHTML = '<div class="eraser-cursor" hidden></div>';
  layer.addEventListener('pointerdown', down);
  layer.addEventListener('pointermove', move);
  layer.addEventListener('pointerup', up);
  layer.addEventListener('pointercancel', cancel);
  layer.addEventListener('pointerleave', () => stroke || hideCursor());
  shown.layer = layer;
  shown.sheet.append(layer);
}

const cursor = () => shown?.layer?.firstElementChild;

function hideCursor() {
  if (cursor()) cursor().hidden = true;
}

function placeCursor(x, y, w, h) {
  const el = cursor();
  el.hidden = false;
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
}

function placeCircle(x, y) {
  const d = Number(size.value);
  placeCursor(x - d / 2, y - d / 2, d, d);
}

/** Where the mouse is on the page shown, in pixels. */
function place(e) {
  const r = shown.layer.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function down(e) {
  if (!shown || stroke || e.button !== 0 || shown.page.type === 'blank') return;
  e.preventDefault();
  shown.layer.setPointerCapture(e.pointerId);
  const at = place(e);
  if (shape === 'box') {
    stroke = { id: e.pointerId, from: at, to: at };
    return;
  }
  stroke = { id: e.pointerId, points: [...at] };
  placeCircle(...at);
  paint(stroke.points);
}

function move(e) {
  if (!shown) return; // it's being drawn again
  shown.at = place(e);
  if (stroke && stroke.id !== e.pointerId) return;
  if (shape === 'circle') placeCircle(...shown.at);
  if (!stroke) return;
  if (stroke.from) {
    const { clientWidth: w, clientHeight: h } = shown.layer;
    stroke.to = [clamp(shown.at[0], 0, w), clamp(shown.at[1], 0, h)];
    placeCursor(...boxOf(stroke));
    return;
  }
  const from = stroke.points.length - 2;
  for (const one of e.getCoalescedEvents?.() ?? [e]) {
    const [x, y] = place(one);
    if (Math.hypot(x - stroke.points.at(-2), y - stroke.points.at(-1)) >= 1) stroke.points.push(x, y);
  }
  if (stroke.points.length - 2 > from) paint(stroke.points.slice(from));
}

const boxOf = ({ from, to }) => [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])];

function up(e) {
  if (stroke?.id !== e.pointerId) return;
  const done = stroke;
  stroke = null;
  if (done.from) {
    hideCursor();
    const [x, y, w, h] = boxOf(done);
    if (w < 3 || h < 3) return; // a click: nothing was dragged
    const [x1, y1] = onPage(x, y);
    const [x2, y2] = onPage(x + w, y + h);
    const mark = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
    paintMark(mark);
    finish(mark);
  } else finish(circleMark(done.points));
}

function finish(mark) {
  const { page, fields, written, onErased } = shown;
  // Dragged only outside the page, the circle erases nothing.
  if (!touches([mark], { x: 0, y: 0, w: page.w, h: page.h })) return;
  const overWritten = written.some((box) => touches([mark], box));
  onErased(() => erase(page.id, mark), { overWritten });
  const what = fields.some((box) => touches([mark], box)) ? 'field' : overWritten ? 'writing' : null;
  if (!what) return;
  over = { id: page.id, what };
  eraserHint(page);
}

/** Leave what was being erased as it was. */
function cancel() {
  if (!stroke) return;
  const painted = Boolean(stroke.points);
  stroke = null;
  hideCursor();
  if (painted) shown.redraw();
}

// ---- From pixels of the sheet to points of the page ----

const pixelsPerPoint = () => shown.layer.clientWidth / visualSize(shown.page)[0];

function onPage(x, y) {
  const k = pixelsPerPoint();
  return unturned(shown.page, x / k, y / k);
}

function circleMark(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 2) out.push(...onPage(points[i], points[i + 1]));
  return { r: Number(size.value) / 2 / pixelsPerPoint(), points: out };
}

const paint = (points) => paintMark(circleMark(points));

function paintMark(mark) {
  const canvas = shown.sheet.querySelector('canvas');
  paintErased(canvas, shown.page, [mark], canvas.width / visualSize(shown.page)[0], shown.page.rotation, [...shown.fields, ...shown.written]);
}
