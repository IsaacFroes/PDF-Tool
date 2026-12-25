// The picture on the signature stamp: a handwritten signature (chosen from an
// image or drawn here) or a logo. It is kept on this computer, like the other
// signing choices, and never leaves the computer except inside signed PDFs.

import { t } from './i18n.js';
import { $ } from './util.js';

const KEY = 'pdftool.stampImage';
const MAX_SIDE = 1200; // pixels: sharp when printed at a stamp's size
let cached; // { url, width, height } | null

/** The stamp's picture: { url (a PNG data: URL), width, height }, or null. */
export function stampImage() {
  if (cached === undefined) {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      cached = typeof saved?.url === 'string' && saved.url.startsWith('data:image/png;base64,') && saved.width > 0 && saved.height > 0 ? saved : null;
    } catch {
      cached = null;
    }
  }
  return cached;
}

/** The picture as signPdf takes it: { bytes, width, height }, or null. */
export function stampImageForSigning() {
  const image = stampImage();
  if (!image) return null;
  const binary = atob(image.url.slice(image.url.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, width: image.width, height: image.height };
}

export function clearStampImage() {
  keep(null);
}

function keep(image) {
  cached = image;
  try {
    if (image) localStorage.setItem(KEY, JSON.stringify(image));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage full or blocked: kept for this session only */
  }
}

/** Use an image file as the stamp's picture (see pictureFromFile). */
export async function useImageFile(file) {
  keep(await pictureFromFile(file));
}

/**
 * The picture in an image file (a scan or photo of a signature, or a logo): white
 * paper becomes transparent, so the page shows through, and the empty margins go.
 * { url (a PNG data: URL), width, height }.
 */
export async function pictureFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(t('This image can’t be read. Use a PNG or JPG file.')));
      el.src = url;
    });
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    if (isOpaque(pixels.data)) {
      clearPaper(pixels.data);
      ctx.putImageData(pixels, 0, 0);
    }
    return trimmed(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function isOpaque(data) {
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return false;
  return true;
}

/** Light pixels (paper) become transparent, with a soft edge around the ink. */
function clearPaper(data) {
  for (let i = 0; i < data.length; i += 4) {
    const light = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (light >= 225) data[i + 3] = 0;
    else if (light > 170) data[i + 3] = Math.round((data[i + 3] * (225 - light)) / 55);
  }
}

/** The canvas without its empty margins, as the stamp's picture. */
function trimmed(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 12) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error(t('The image looks empty: nothing darker than paper was found in it.'));
  const margin = Math.round(Math.max(right - left, bottom - top) * 0.02);
  [left, top] = [Math.max(0, left - margin), Math.max(0, top - margin)];
  [right, bottom] = [Math.min(width - 1, right + margin), Math.min(height - 1, bottom + margin)];
  const out = document.createElement('canvas');
  out.width = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d').drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return { url: out.toDataURL('image/png'), width: out.width, height: out.height };
}

// ---- Drawing a signature ----

const draw = {
  dlg: $('#dlg-draw'),
  pad: $('#draw-pad'),
  clear: $('#draw-clear'),
};
const INK = '#1b2a5e';
let strokes = 0;
let last = null;

/** Let the person draw their signature for the stamp. Resolves true when they used it. */
export async function drawStampImage() {
  const image = await drawPicture();
  if (image) keep(image);
  return Boolean(image);
}

/** Let the person draw their signature. Resolves to its picture (see pictureFromFile), or null. */
export function drawPicture() {
  const ctx = draw.pad.getContext('2d');
  ctx.clearRect(0, 0, draw.pad.width, draw.pad.height);
  strokes = 0;
  draw.dlg.returnValue = '';
  draw.dlg.showModal();
  return new Promise((resolve) => {
    draw.dlg.addEventListener(
      'close',
      () => {
        if (draw.dlg.returnValue !== 'ok' || !strokes) return resolve(null);
        try {
          resolve(trimmed(draw.pad));
        } catch {
          resolve(null);
        }
      },
      { once: true },
    );
  });
}

function padPoint(e) {
  const r = draw.pad.getBoundingClientRect();
  const k = draw.pad.width / r.width;
  const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
  return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, width: (4 + 6 * pressure) * (draw.pad.width / 1200) };
}

draw.pad.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  draw.pad.setPointerCapture(e.pointerId);
  last = padPoint(e);
  const ctx = draw.pad.getContext('2d');
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(last.x, last.y, last.width / 2, 0, Math.PI * 2);
  ctx.fill();
  strokes++;
});
draw.pad.addEventListener('pointermove', (e) => {
  if (!last) return;
  const point = padPoint(e);
  const ctx = draw.pad.getContext('2d');
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = (last.width + point.width) / 2;
  ctx.beginPath();
  ctx.moveTo(last.x, last.y);
  ctx.lineTo(point.x, point.y);
  ctx.stroke();
  last = point;
});
for (const type of ['pointerup', 'pointercancel']) draw.pad.addEventListener(type, () => (last = null));
draw.clear.addEventListener('click', () => {
  draw.pad.getContext('2d').clearRect(0, 0, draw.pad.width, draw.pad.height);
  strokes = 0;
});
