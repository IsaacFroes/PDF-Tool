// The "Straighten and clean up" dialog, for a photo of a document: where the page's corners
// are in it, so the page is straightened out of the photo; its look (colour, grey, or black
// and white as a scanner makes it); and its shape. What's made of it, and how, is in
// pictures.js and photo.js.
//
// The photo is shown turned as its page is, but its corners are kept in pixels of the
// image as it is (photo.js), so turning the page later doesn't change them.

import { state } from './store.js';
import * as actions from './actions.js';
import { findCorners, isConvex, orderCorners } from './photo.js';
import { keepPicture, makePicture, photoCanvas } from './pictures.js';
import { t } from './i18n.js';
import { confirmDialog, toast } from './ui.js';
import { $, prefs } from './util.js';

const dlg = $('#dlg-photo');
const form = dlg.querySelector('form');
const stage = $('#ph-stage');
const shown = $('#ph-canvas');
const shade = $('#ph-shade');
const outline = $('#ph-outline');
const handles = [...dlg.querySelectorAll('.ph-corner')];
const loupe = $('#ph-loupe');
const result = $('#ph-result');
const resultStage = $('#ph-result-stage');
const okBtn = $('#ph-ok');

const PAD = 18; // CSS pixels around the photo, to get hold of a corner at its edge
const QUICK = 720; // pixels on the longer side of the quick look at the page
const QUICK_BW = 1200; // in black and white, once the corners are let go: small text breaks up smaller
const ZOOM = 4; // how much larger the loupe shows the photo than the stage does
const CORNER_NAMES = ['Top-left corner', 'Top-right corner', 'Bottom-right corner', 'Bottom-left corner'];

// While it's open: the page, its image, how it's turned, the corners chosen, and where
// the photo is in the stage ({ x, y, scale }).
let open = null;
let drag = null; // { i, off: [dx, dy] }: the corner being dragged, and where it was taken hold of
let lookTimer = 0;
let made = null; // the quick look at the page, as last made
let working = false;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

/** The whole image, as corners. */
const wholeOf = ({ width: w, height: h }) => [[0, 0], [w, 0], [w, h], [0, h]];

/** Open it for an image page. */
export function openPhotoDialog(id) {
  const page = state.pages.find((p) => p.id === id);
  if (page?.type !== 'image' || working) return;
  const source = state.sources.get(page.sourceId);
  const rotation = ((page.rotation % 360) + 360) % 360;
  const corners = page.photo?.corners ?? findCorners(source.img) ?? wholeOf(source);
  open = { id, source, rotation, corners: corners.map(([x, y]) => [x, y]), view: null, drawn: '' };
  made = null;
  form.elements['ph-look'].value = page.photo?.look ?? prefs.get('photo', { look: 'color' }).look;
  $('#ph-shape').value = page.photo?.shape ?? 'auto';
  $('#ph-reset').hidden = !page.photo;
  $('#ph-found').textContent = '';
  setWorking(false);
  dlg.showModal();
  layout();
  drawLook();
}

dlg.addEventListener('close', () => {
  clearTimeout(lookTimer);
  drag = null;
  loupe.hidden = true;
  open = null;
  made = null;
  // The photo can be large: let go of what was drawn of it.
  for (const canvas of [shown, result, loupe]) canvas.width = canvas.height = 0;
});

// ---- Where things are ----

/** Image pixels -> pixels of the photo turned as the page is. */
function turn([x, y]) {
  const { width: w, height: h } = open.source;
  switch (open.rotation) {
    case 90: return [h - y, x];
    case 180: return [w - x, h - y];
    case 270: return [y, w - x];
    default: return [x, y];
  }
}

/** Pixels of the turned photo -> image pixels, kept inside the image. */
function unturn([dx, dy]) {
  const { width: w, height: h } = open.source;
  const [x, y] =
    open.rotation === 90 ? [dy, h - dx] :
    open.rotation === 180 ? [w - dx, h - dy] :
    open.rotation === 270 ? [w - dy, dx] :
    [dx, dy];
  return [clamp(x, 0, w), clamp(y, 0, h)];
}

/** Image pixels -> CSS pixels in the stage. */
function toStage(point) {
  const [dx, dy] = turn(point);
  const { x, y, scale } = open.view;
  return [x + dx * scale, y + dy * scale];
}

/** CSS pixels in the stage -> image pixels. */
function fromStage([sx, sy]) {
  const { x, y, scale } = open.view;
  return unturn([(sx - x) / scale, (sy - y) / scale]);
}

/** Draw an image turned as the page is, from (0, 0): ctx's transform for it. */
function turnContext(ctx, rotation, w, h) {
  if (rotation === 90) ctx.transform(0, 1, -1, 0, h, 0);
  else if (rotation === 180) ctx.transform(-1, 0, 0, -1, w, h);
  else if (rotation === 270) ctx.transform(0, -1, 1, 0, 0, w);
}

const turnedSize = (rotation, w, h) => (rotation % 180 ? [h, w] : [w, h]);

// ---- The photo, and its corners ----

/** Fit the photo in the stage and draw it, then the corners over it. */
function layout() {
  if (!open) return;
  const { img, width, height } = open.source;
  const [tw, th] = turnedSize(open.rotation, width, height);
  const room = [stage.clientWidth - 2 * PAD, stage.clientHeight - 2 * PAD];
  if (room[0] <= 0 || room[1] <= 0) return;
  const scale = Math.min(room[0] / tw, room[1] / th);
  const [cw, ch] = [tw * scale, th * scale];
  open.view = { x: (stage.clientWidth - cw) / 2, y: (stage.clientHeight - ch) / 2, scale };
  Object.assign(shown.style, { left: `${open.view.x}px`, top: `${open.view.y}px`, width: `${cw}px`, height: `${ch}px` });
  const size = `${Math.round(cw * dpr())}x${Math.round(ch * dpr())}`;
  if (open.drawn !== size) {
    open.drawn = size;
    shown.width = Math.max(1, Math.round(cw * dpr()));
    shown.height = Math.max(1, Math.round(ch * dpr()));
    const ctx = shown.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(shown.width / tw, shown.height / th);
    turnContext(ctx, open.rotation, width, height);
    ctx.drawImage(img, 0, 0, width, height);
  }
  placeCorners();
}

/** Put the corners, and the outline and shade between them, where they are. */
function placeCorners() {
  const points = open.corners.map(toStage);
  points.forEach(([x, y], i) => {
    handles[i].style.left = `${x}px`;
    handles[i].style.top = `${y}px`;
  });
  const { x, y, scale } = open.view;
  const [tw, th] = turnedSize(open.rotation, open.source.width, open.source.height);
  const poly = `M${points.map(([px, py]) => `${px.toFixed(1)} ${py.toFixed(1)}`).join('L')}Z`;
  outline.setAttribute('d', poly);
  shade.setAttribute('d', `M${x} ${y}h${tw * scale}v${th * scale}h${-tw * scale}Z${poly}`);
  // Named as they're seen: clockwise from the one nearest the top-left.
  let first = 0;
  points.forEach(([px, py], i) => {
    if (px + py < points[first][0] + points[first][1]) first = i;
  });
  handles.forEach((handle, i) => handle.setAttribute('aria-label', t(CORNER_NAMES[(i - first + 4) % 4])));
}

/** Move a corner, unless that makes the page's outline cross itself or cave in. */
function moveCorner(i, point) {
  const next = open.corners.map((p, j) => (j === i ? point : p));
  if (!isConvex(next)) return false;
  open.corners = next;
  placeCorners();
  showLoupe(i);
  $('#ph-found').textContent = '';
  lookSoon();
  return true;
}

function setCorners(corners) {
  open.corners = corners.map(([x, y]) => [x, y]);
  placeCorners();
  lookSoon();
}

const stagePoint = (e) => {
  const box = stage.getBoundingClientRect();
  return [e.clientX - box.left, e.clientY - box.top];
};

handles.forEach((handle, i) => {
  handle.addEventListener('pointerdown', (e) => {
    if (!open?.view || e.button !== 0 || working) return;
    e.preventDefault();
    handle.focus();
    handle.setPointerCapture(e.pointerId);
    const [px, py] = stagePoint(e);
    const [cx, cy] = toStage(open.corners[i]);
    drag = { i, off: [cx - px, cy - py] };
    handle.classList.add('dragging');
    showLoupe(i);
  });
  handle.addEventListener('pointermove', (e) => {
    if (drag?.i !== i) return;
    const [px, py] = stagePoint(e);
    moveCorner(i, fromStage([px + drag.off[0], py + drag.off[1]]));
  });
  const end = () => {
    if (drag?.i !== i) return;
    drag = null;
    handle.classList.remove('dragging');
    loupe.hidden = true;
    lookSoon(); // as it will be, sharper than while dragging
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('lostpointercapture', end);
  // The arrow keys move it a pixel of the stage at a time, or ten with Shift.
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step || !open?.view || working) return;
    e.preventDefault();
    const by = e.shiftKey ? 10 : 1;
    const [cx, cy] = toStage(open.corners[i]);
    moveCorner(i, fromStage([cx + step[0] * by, cy + step[1] * by]));
  });
  handle.addEventListener('keyup', () => {
    if (!drag) loupe.hidden = true;
  });
  handle.addEventListener('blur', () => {
    if (!drag) loupe.hidden = true;
  });
});

/** The photo close up around a corner, away from it, to put the corner exactly. */
function showLoupe(i) {
  const { img, width, height } = open.source;
  const side = loupe.offsetWidth || 128;
  const at = toStage(open.corners[i]);
  // In the top corner farthest from the one being moved.
  const left = at[0] > stage.clientWidth / 2;
  loupe.style.left = left ? '8px' : '';
  loupe.style.right = left ? '' : '8px';
  loupe.hidden = false;
  const k = dpr();
  const px = Math.round(side * k);
  if (loupe.width !== px) loupe.width = loupe.height = px;
  const ctx = loupe.getContext('2d');
  ctx.resetTransform();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, px, px);
  const zoom = open.view.scale * ZOOM * k;
  const [dx, dy] = turn(open.corners[i]);
  ctx.save();
  ctx.translate(px / 2, px / 2);
  ctx.scale(zoom, zoom);
  ctx.translate(-dx, -dy);
  turnContext(ctx, open.rotation, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  ctx.restore();
  // The page's outline, and cross hairs where the corner is.
  const near = open.corners.map((p) => {
    const [x, y] = turn(p);
    return [px / 2 + (x - dx) * zoom, px / 2 + (y - dy) * zoom];
  });
  ctx.lineWidth = 1.5 * k;
  ctx.strokeStyle = '#1f4e9c';
  ctx.beginPath();
  near.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.arc(px / 2, px / 2, 5 * k, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.strokeStyle = '#1f4e9c';
  ctx.lineWidth = 1.5 * k;
  ctx.stroke();
}

$('#ph-find').addEventListener('click', () => {
  if (!open) return;
  const found = findCorners(open.source.img);
  setCorners(found ?? wholeOf(open.source));
  $('#ph-found').textContent = found ? '' : t('PDF Tool couldn’t tell where the page is. Drag the corners onto it.');
});

$('#ph-whole').addEventListener('click', () => {
  if (!open) return;
  setCorners(wholeOf(open.source));
  $('#ph-found').textContent = '';
});

new ResizeObserver(() => dlg.open && layout()).observe(stage);

// ---- What it will be ----

/** The photo as chosen: corners clockwise from the top-left, its look and its shape. */
function chosen() {
  const { width: w, height: h } = open.source;
  // A tenth of a pixel is near enough; at the edge of the image is at the edge.
  const snap = (v, max) => (v < 0.5 ? 0 : v > max - 0.5 ? max : Math.round(v * 10) / 10);
  return {
    corners: orderCorners(open.corners).map(([x, y]) => [snap(x, w), snap(y, h)]),
    look: form.elements['ph-look'].value,
    shape: $('#ph-shape').value,
  };
}

/** Whether that's the photo as it was taken. */
const isPlain = (photo, source) =>
  photo.look === 'color' && photo.shape === 'auto' && JSON.stringify(photo.corners) === JSON.stringify(wholeOf(source));

/** What a photo straightens to, by where its corners are and its shape. */
const shapeOf = (photo, source) => JSON.stringify(photo ? [photo.corners, photo.shape] : [wholeOf(source), 'auto']);

function lookSoon() {
  clearTimeout(lookTimer);
  lookTimer = setTimeout(drawLook, drag ? 160 : 60);
}

/** The page as it will be, quickly made smaller. */
function drawLook() {
  if (!open) return;
  try {
    if (made) made.width = made.height = 0;
    const photo = chosen();
    made = photoCanvas(open.source, photo, photo.look === 'bw' && !drag ? QUICK_BW : QUICK);
  } catch (err) {
    console.error(err);
    made = null;
  }
  showLook();
}

function showLook() {
  if (!open || !made) return;
  const [tw, th] = turnedSize(open.rotation, made.width, made.height);
  const room = [resultStage.clientWidth - 16, resultStage.clientHeight - 16];
  const fit = Math.max(0.01, Math.min(room[0] / tw, room[1] / th));
  result.width = Math.max(1, Math.round(tw * fit * dpr()));
  result.height = Math.max(1, Math.round(th * fit * dpr()));
  result.style.width = `${tw * fit}px`;
  result.style.height = `${th * fit}px`;
  const ctx = result.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(result.width / tw, result.height / th);
  turnContext(ctx, open.rotation, made.width, made.height);
  ctx.drawImage(made, 0, 0);
}

new ResizeObserver(() => dlg.open && showLook()).observe(resultStage);

form.addEventListener('change', (e) => {
  if (e.target.name === 'ph-look' || e.target.id === 'ph-shape') lookSoon();
});

function setWorking(on) {
  working = on;
  dlg.classList.toggle('working', on);
  for (const btn of dlg.querySelectorAll('button')) btn.disabled = on;
  for (const input of dlg.querySelectorAll('input, select')) input.disabled = on;
  okBtn.setAttribute('aria-busy', String(on));
  $('#ph-ok-label').textContent = on ? t('Straightening…') : t('Apply');
}

// ---- Apply ----

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!open || working) return;
  const { id, source } = open;
  const page = state.pages.find((p) => p.id === id);
  if (!page) return dlg.close();
  const choice = chosen();
  let photo = isPlain(choice, source) ? null : choice;
  const moved = shapeOf(page.photo, source) !== shapeOf(photo, source);
  if (!moved && (page.photo?.look ?? 'color') === (photo?.look ?? 'color')) return dlg.close();
  // What was erased or written on it was put where it was on the picture as it was.
  const marked = moved && (page.erased?.length > 0 || page.added?.some((item) => item.kind !== 'watermark'));
  if (marked) {
    const go = await confirmDialog({
      title: t('Straighten it anyway?'),
      message: t('What you erased or wrote on this page wouldn’t be where it belongs on the straightened page, so it will be taken off. Its watermark stays.'),
      okText: t('Straighten'),
    });
    if (!go || open?.id !== id) return;
  }
  setWorking(true);
  try {
    let picture = null;
    if (photo) {
      // Let "Straightening…" show before the work, which holds up the page.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      picture = await makePicture(source, photo);
      photo = { ...photo, width: picture.width, height: picture.height };
    }
    if (open?.id !== id || !state.pages.some((p) => p.id === id)) return;
    if (picture) keepPicture({ sourceId: page.sourceId, photo }, picture);
    prefs.set('photo', { look: choice.look });
    actions.setPhoto(id, photo, { clear: marked });
    setWorking(false);
    dlg.close('ok');
    toast(!photo ? t('The photo is back as it was') : moved ? t('Page straightened') : t('Look changed'), { type: 'success' });
  } catch (err) {
    console.error(err);
    toast(t('The photo couldn’t be straightened: {reason}', { reason: err?.message ?? err }), { type: 'error' });
  } finally {
    setWorking(false);
  }
});

// Back to the photo as it was: through Apply, as that asks first if it has to.
$('#ph-reset').addEventListener('click', () => {
  if (!open || working) return;
  setCorners(wholeOf(open.source));
  form.elements['ph-look'].value = 'color';
  $('#ph-shape').value = 'auto';
  form.requestSubmit(okBtn);
});

// Not while it's being made.
dlg.addEventListener('cancel', (e) => {
  if (working) e.preventDefault();
});
