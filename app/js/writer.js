// Writing on a page, in the preview: text, today's date, a tick or a cross, and a picture
// of a signature. Each one added, moved, resized, changed or removed is one step that can
// be undone. What's written, and how it's drawn and saved, is in added.js.

import { setAdded } from './actions.js';
import { itemBox, itemSize, missingCharacters, paintAddedNow, prepareItems, scaled, writingFont, FONT, LINE } from './added.js';
import { unturned } from './erase.js';
import { visualSize } from './geometry.js';
import { locale, t } from './i18n.js';
import { pageById } from './store.js';
import { drawPicture, pictureFromFile } from './stamp-image.js';
import { toast } from './ui.js';
import { $, $$, clamp, prefs } from './util.js';

function reportError(what, err) {
  console.error(err);
  toast(`${what}: ${err?.message ?? err}`, { type: 'error' });
}

const bar = $('#writer-bar');
const button = $('#pv-write');
const size = $('#writer-size');
const tools = $$('[data-tool]', bar);
const TOOLS = ['text', 'date', 'tick', 'cross', 'signature'];
const SIGNATURE_KEY = 'pdftool.handSignature';
const SIZES = { text: [6, 48], mark: [6, 48] };

const saved = prefs.get('writer', {});
let tool = TOOLS.includes(saved.tool) ? saved.tool : 'text';
const sizes = { text: saved.text ?? 12, mark: saved.mark ?? 14 };
let on = false;
let shown = null; // { page, sheet, layer, overlay, box, onChange }: the page in the preview
let selected = null; // the item chosen on it
let editing = null; // { original: the item, or null for a new one, draft, area: the textarea }
let drag = null; // { id, kind: 'move' | 'size', item, from, moved, preview, wasSelected }
let toggled = () => {};

export const writing = () => on;

/** fn() runs when writing is turned on or off: the page is then drawn again, with what's written or without. */
export function onWritingToggled(fn) {
  toggled = fn;
}

export function setWriting(value) {
  if (value === on) return;
  finishText();
  on = value;
  selected = null;
  drag = null;
  bar.hidden = !on;
  button.setAttribute('aria-pressed', String(on));
  if (on) writingFont().catch((err) => reportError(t('Couldn’t write on the page'), err));
  update();
  toggled();
}

/**
 * The preview shows a page, on a canvas in sheet, an element of the same size, drawn
 * without what's written on it while writing. onChange(commit) gets to make a change.
 */
export function writerPage(page, sheet = null, { onChange } = {}) {
  finishText();
  shown?.layer?.remove();
  // What's written may have changed while the page was being drawn, which is without it.
  if (page) page = pageById(page.id) ?? page;
  shown = page && on ? { page, sheet, onChange, layer: null } : null;
  drag = null;
  if (!shown) return update();
  if (!page.added?.includes(selected)) selected = null;
  addLayer();
  update();
  prepareItems(page.added ?? []).then(() => paint(), (err) => reportError(t('Couldn’t write on the page'), err));
}

// ---- The bar ----

// What the size is of: the item chosen, unless it's a picture, or else what the tool writes.
const toolKind = () => (tool === 'tick' || tool === 'cross' ? 'mark' : 'text');
const kindOf = (item) => (item.kind === 'text' ? 'text' : item.kind === 'picture' ? null : 'mark');
const sizeKind = () => (tool === 'signature' ? null : (selected && kindOf(selected)) || toolKind());
const sizing = () => (selected && kindOf(selected) === sizeKind() ? selected : null);

// The bar is as high whatever is chosen or typed: were it to change, so would the room for
// the page, which is then drawn anew, and what's being done on it would stop.
function update() {
  for (const b of tools) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  const kind = sizeKind();
  $('#writer-size-row').hidden = !kind;
  if (kind) {
    [size.min, size.max] = SIZES[kind];
    size.value = Math.round(sizing()?.size ?? sizes[kind]);
  }
  const kept = signature();
  $('#writer-sign').hidden = tool !== 'signature';
  $('#writer-sign-look').hidden = !kept;
  $('#writer-forget').hidden = !handSignature();
  if (kept && $('#writer-sign-img').getAttribute('src') !== kept.url) $('#writer-sign-img').src = kept.url;
  writerHint();
  if (shown?.layer) shown.layer.dataset.tool = tool;
  placeBox();
}

/** Say how to write on the page. Like the eraser's (see eraserHint), it's before working out how large the page is shown. */
export function writerHint() {
  say('#writer-how',
    tool === 'text' ? t('Click where the text goes, then type. Double-click text to change it.') :
    tool === 'date' ? t('Click where today’s date goes.') :
    tool === 'tick' ? t('Click where the tick goes.') :
    tool === 'cross' ? t('Click where the cross goes.') :
    signature() ? t('Click where your signature goes.') :
    t('Draw your signature, or choose a picture of it. Then click where it goes.'));
  say('#writer-note', tool === 'signature'
    ? t('It’s a picture of your signature, not a digital signature. To sign digitally, use Sign.')
    : t('Drag what you wrote to move it, or its corner to resize it. Delete removes it.'));
}

function say(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text;
}

function choose(value) {
  if (drag) return;
  finishText();
  tool = value;
  select(null);
  remember();
  update();
}

const remember = () => prefs.set('writer', { tool, ...sizes });

for (const b of tools) b.addEventListener('click', () => choose(b.dataset.tool));

size.addEventListener('input', () => {
  const kind = sizeKind();
  if (!kind) return;
  const value = Number(size.value);
  const item = sizing();
  if (!item || !shown) {
    sizes[kind] = value;
    remember();
    return;
  }
  // The item shown at that size while the slider moves, and changed once it's let go.
  drag = null;
  const larger = sizedTo(item, value);
  paint(item, larger);
  placeBox(larger);
});
size.addEventListener('change', () => {
  const kind = sizeKind();
  if (!kind) return;
  sizes[kind] = Number(size.value);
  remember();
  const item = sizing();
  if (item && shown) replace(item, sizedTo(item, Number(size.value)));
});

/** An item at another size, with the top-left corner of its box where it shows where it was. */
function sizedTo(item, value) {
  const [x, y] = corner(item);
  return scaled(item, value / item.size, x, y);
}

/** The keys of writing; true if it was one. Without Ctrl, Alt or ⌘. */
export function writerKey(key, e) {
  if (key === 't') choose('text');
  else if (key === 'd') choose('date');
  else if (key === 'v') choose('tick');
  else if (key === 'x') choose('cross');
  else if (key === 's') choose('signature');
  else if (key === 'Delete' || key === 'Backspace') {
    // Never the page: that's for when not writing.
    if (selected) remove(selected);
  } else if (key === 'Enter' && selected?.kind === 'text') edit(selected);
  else if (key === 'Escape') {
    if (drag) cancelDrag();
    else if (selected) select(null);
    else setWriting(false);
  } else if (selected && key.startsWith('Arrow')) {
    const step = e.shiftKey ? 10 : 1;
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key];
    replace(selected, moved(selected, dx, dy));
  } else if ((key === '+' || key === '-') && sizeKind()) {
    const item = sizing();
    const value = clamp(Math.round(item?.size ?? sizes[sizeKind()]) + (key === '+' ? 1 : -1), ...SIZES[sizeKind()]);
    if (item) replace(item, sizedTo(item, value));
    else {
      sizes[sizeKind()] = value;
      remember();
      update();
    }
  } else return false;
  return true;
}

// ---- The signature ----

/** The signature kept for writing: { url, width, height }, or null. */
function handSignature() {
  try {
    const kept = JSON.parse(localStorage.getItem(SIGNATURE_KEY));
    return typeof kept?.url === 'string' && kept.url.startsWith('data:image/png;base64,') && kept.width > 0 && kept.height > 0 ? kept : null;
  } catch {
    return null;
  }
}

function keepSignature(picture) {
  try {
    if (picture) localStorage.setItem(SIGNATURE_KEY, JSON.stringify(picture));
    else localStorage.removeItem(SIGNATURE_KEY);
  } catch {
    toast(t('Your signature couldn’t be kept for next time, but you can use it now.'));
    signatureNow = picture;
  }
  if (picture) signatureNow = picture;
  update();
}

let signatureNow = null; // when it couldn't be kept

const signature = () => handSignature() ?? signatureNow;

async function newSignature(how) {
  try {
    const picture = how === 'draw' ? await drawPicture() : await pictureFromFile(how);
    if (!picture) return null;
    keepSignature(picture);
    return picture;
  } catch (err) {
    reportError(t('Couldn’t use the picture'), err);
    return null;
  }
}

$('#writer-draw').addEventListener('click', () => newSignature('draw'));
$('#writer-choose').addEventListener('click', () => $('#writer-file').click());
$('#writer-file').addEventListener('change', () => {
  const file = $('#writer-file').files[0];
  $('#writer-file').value = '';
  if (file) newSignature(file);
});
$('#writer-forget').addEventListener('click', () => {
  signatureNow = null;
  keepSignature(null);
});

// ---- On the page ----

function addLayer() {
  const layer = document.createElement('div');
  layer.className = 'writer-layer';
  const canvas = shown.sheet.querySelector('canvas');
  const overlay = document.createElement('canvas');
  [overlay.width, overlay.height] = [canvas.width, canvas.height];
  const box = document.createElement('div');
  box.className = 'writer-box';
  box.hidden = true;
  box.innerHTML = '<div class="writer-handle"></div>';
  layer.append(overlay, box);
  layer.addEventListener('pointerdown', down);
  layer.addEventListener('pointermove', move);
  layer.addEventListener('pointerup', up);
  layer.addEventListener('pointercancel', cancelDrag);
  layer.addEventListener('dblclick', (e) => {
    const item = hit(e);
    if (item?.kind === 'text') edit(item);
  });
  Object.assign(shown, { layer, overlay, box });
  // Under the form fields, which are filled in by clicking them.
  shown.sheet.querySelector('.form-layer')?.before(layer) ?? shown.sheet.append(layer);
}

const items = () => shown?.page.added ?? [];

/** Draw what's written on the page, but what's being typed; instead of one item, another. */
function paint(instead = null, other = null) {
  if (!shown?.overlay) return;
  const { overlay, page } = shown;
  const list = items().flatMap((item) => (item === editing?.original ? [] : item === instead ? (other ? [other] : []) : [item]));
  if (instead && !items().includes(instead) && other) list.push(other);
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  paintAddedNow(overlay, page, list, overlay.width / visualSize(page)[0], page.rotation);
}

/** Points of the page, as the editor shows it, per pixel of the sheet. */
const pixelsPerPoint = () => shown.layer.clientWidth / visualSize(shown.page)[0];

/** Where the mouse is, in points of the page as shown and as it is (see erase.js). */
function place(e) {
  const r = shown.layer.getBoundingClientRect();
  const k = pixelsPerPoint();
  const at = [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
  return { at, page: unturned(shown.page, ...at) };
}

/** A point of the page as it is, as shown: the opposite of unturned. */
function turned(page, x, y) {
  switch (page.rotation) {
    case 90: return [page.h - y, x];
    case 180: return [page.w - x, page.h - y];
    case 270: return [y, page.w - x];
    default: return [x, y];
  }
}

/** An item's box as shown, in points: [left, top, width, height]. */
function shownBox(item) {
  const box = itemBox(item);
  const [x1, y1] = turned(shown.page, box.x, box.y);
  const [x2, y2] = turned(shown.page, box.x + box.w, box.y + box.h);
  return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
}

/** The point of the page where an item's box shows its top-left corner. */
function corner(item) {
  const [left, top] = shownBox(item);
  return unturned(shown.page, left, top);
}

/** The item at the mouse, the last one written first. */
function hit(e) {
  const { at } = place(e);
  const margin = 3 / pixelsPerPoint();
  // A watermark is all over the page, and is changed by adding it again.
  return items().findLast((item) => {
    if (item.kind === 'watermark') return false;
    const [left, top, w, h] = shownBox(item);
    return at[0] >= left - margin && at[0] <= left + w + margin && at[1] >= top - margin && at[1] <= top + h + margin;
  }) ?? null;
}

function select(item) {
  selected = item;
  update();
}

function placeBox(item = selected) {
  const box = shown?.box;
  if (!box) return;
  box.hidden = !item || item === editing?.original;
  if (box.hidden) return;
  const k = pixelsPerPoint();
  const [left, top, w, h] = shownBox(item);
  const pad = 3;
  Object.assign(box.style, { left: `${left * k - pad}px`, top: `${top * k - pad}px`, width: `${w * k + 2 * pad}px`, height: `${h * k + 2 * pad}px` });
}

function down(e) {
  if (!shown || drag || e.button !== 0) return;
  if (editing && e.target === editing.area) return;
  e.preventDefault();
  if (editing) {
    // A click away from the text ends it.
    finishText();
    return;
  }
  const { page } = place(e);
  if (e.target.classList.contains('writer-handle') && selected) {
    drag = { id: e.pointerId, kind: 'size', item: selected, moved: false };
  } else {
    const item = hit(e);
    if (!item) {
      if (selected) select(null);
      add(e);
      return;
    }
    drag = { id: e.pointerId, kind: 'move', item, from: page, moved: false, wasSelected: item === selected };
    select(item);
  }
  shown.layer.setPointerCapture(e.pointerId);
}

function move(e) {
  if (!shown) return;
  if (!drag) {
    shown.layer.classList.toggle('over', Boolean(hit(e)));
    return;
  }
  if (drag.id !== e.pointerId) return;
  const { at, page } = place(e);
  const { item } = drag;
  if (drag.kind === 'move') {
    const [dx, dy] = [page[0] - drag.from[0], page[1] - drag.from[1]];
    if (!drag.moved && Math.hypot(dx, dy) * pixelsPerPoint() < 3) return;
    drag.moved = true;
    drag.preview = onPage({ ...item, x: item.x + dx, y: item.y + dy });
  } else {
    const [left, top, w, h] = shownBox(item);
    const k = Math.max((at[0] - left) / w, (at[1] - top) / h);
    const [x, y] = corner(item);
    const least = item.kind === 'picture' ? 12 / Math.min(item.w, item.h) : 4 / item.size;
    drag.moved = true;
    drag.preview = scaled(item, Math.max(least, k), x, y);
  }
  paint(item, drag.preview);
  placeBox(drag.preview);
}

function up(e) {
  if (drag?.id !== e.pointerId) return;
  const done = drag;
  drag = null;
  if (done.moved) {
    replace(done.item, done.preview);
    return;
  }
  // A second click on text, to change it.
  if (done.kind === 'move' && done.wasSelected && done.item.kind === 'text') edit(done.item);
}

function cancelDrag() {
  if (!drag) return;
  drag = null;
  paint();
  placeBox();
}

/** The item moved by dx, dy points of the page as shown. */
function moved(item, dx, dy) {
  const [x0, y0] = unturned(shown.page, 0, 0);
  const [x1, y1] = unturned(shown.page, dx, dy);
  return onPage({ ...item, x: item.x + x1 - x0, y: item.y + y1 - y0 });
}

/** The item moved back onto the page, if it went off it: some of it always shows. */
function onPage(item, page = shown.page) {
  const box = itemBox(item);
  const { w, h } = page;
  const keep = Math.min(12, box.w, box.h);
  const dx = clamp(box.x, keep - box.w, w - keep) - box.x;
  const dy = clamp(box.y, keep - box.h, h - keep) - box.y;
  return dx || dy ? { ...item, x: item.x + dx, y: item.y + dy } : item;
}

// ---- Adding, changing and removing ----

function change(list) {
  const { id } = shown.page;
  shown.onChange(() => setAdded(id, list));
  shown.page = pageById(id) ?? shown.page;
  paint();
  update();
}

function replace(item, other) {
  const list = items().map((one) => (one === item ? other : one));
  selected = selected === item ? other : selected;
  change(list);
}

function remove(item) {
  if (selected === item) selected = null;
  change(items().filter((one) => one !== item));
}

/** A new item where the page was clicked, of the tool chosen. */
async function add(e) {
  const { at } = place(e);
  const turn = shown.page.rotation;
  // Upright as shown, its top-left corner at x, y of the page as shown.
  const at0 = (item, x, y) => {
    const [px, py] = unturned(shown.page, x, y);
    return { ...item, turn, x: px, y: py };
  };
  if (tool === 'text' || tool === 'date') {
    const s = sizes.text;
    const draft = at0({ kind: 'text', size: s, text: tool === 'date' ? today() : '' }, at[0], at[1] - (LINE * s) / 2);
    if (tool === 'date') {
      change([...items(), draft]);
      return;
    }
    edit(null, draft);
  } else if (tool === 'tick' || tool === 'cross') {
    const s = sizes.mark;
    change([...items(), onPage(at0({ kind: tool, size: s }, at[0] - s / 2, at[1] - s / 2))]);
  } else {
    // The page may be drawn anew meanwhile, while the signature is drawn.
    const { page, onChange } = shown;
    const picture = signature() ?? (await newSignature('draw'));
    if (!picture) return;
    await prepareItems([{ kind: 'picture', url: picture.url }]);
    const w = Math.min(150, (60 * picture.width) / picture.height);
    const h = (w * picture.height) / picture.width;
    const [x, y] = unturned(page, at[0] - w / 2, at[1] - h / 2);
    const item = onPage({ kind: 'picture', url: picture.url, w, h, turn, x, y }, page);
    const now = pageById(page.id);
    if (!now) return;
    onChange(() => setAdded(page.id, [...(now.added ?? []), item]));
    if (shown?.page.id !== page.id) return;
    shown.page = pageById(page.id);
    paint();
    update();
  }
}

const today = () => new Date().toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });

// ---- Typing ----

function edit(original, draft = original) {
  finishText();
  if (!shown) return;
  selected = null;
  const area = document.createElement('textarea');
  area.className = 'writer-text';
  area.spellcheck = false;
  area.setAttribute('aria-label', t('Text to write on the page'));
  area.value = draft.text;
  editing = { original, draft, area };
  const k = pixelsPerPoint();
  const [x, y] = turned(shown.page, draft.x, draft.y);
  Object.assign(area.style, {
    left: `${x * k}px`,
    top: `${y * k}px`,
    font: `${draft.size * k}px/${LINE} "${FONT}"`,
    transform: `rotate(${(shown.page.rotation - draft.turn + 360) % 360}deg)`,
  });
  fit(area, draft);
  area.addEventListener('input', () => fit(area, { ...draft, text: area.value }));
  area.addEventListener('keydown', (e) => {
    // Its keys are its own: the preview's don't apply while typing.
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      finishText();
      $('#pv-stage').focus({ preventScroll: true });
    }
  });
  area.addEventListener('blur', () => finishText());
  shown.layer.append(area);
  paint();
  update();
  area.focus({ preventScroll: true });
  area.setSelectionRange(area.value.length, area.value.length);
}

function fit(area, draft) {
  const k = pixelsPerPoint();
  const [w, h] = itemSize({ ...draft, text: draft.text || ' ' });
  area.style.width = `${w * k + draft.size * k}px`;
  area.style.height = `${h * k + 2}px`;
}

/** Keep what's being typed, if anything is: as one step. It's safe to call at any time. */
export function finishText() {
  if (!editing) return;
  const { original, draft, area } = editing;
  editing = null;
  area.remove();
  if (!shown) return;
  let text = area.value;
  const missing = missingCharacters(text);
  if (missing.length) {
    text = [...text].filter((c) => !missing.includes(c)).join('');
    toast(t('Some characters were left out, as PDF Tool’s font can’t write them: {chars}', { chars: missing.join(' ') }), { timeout: 10000 });
  }
  text = text.replace(/\s+$/, '');
  if (!text.trim()) {
    if (original) remove(original);
    else paint();
    return;
  }
  if (original?.text === text) return paint();
  const item = { ...draft, text };
  if (original) replace(original, item);
  else change([...items(), item]);
}
