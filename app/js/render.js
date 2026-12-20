// Rendering pages to canvases (previews, image export, rasterised PDFs) and a
// small queue that produces cached thumbnails.

import { state } from './store.js';
import { erasedKey, paintErased } from './erase.js';
import { annotsLeft, drawFields, withValues } from './forms.js';
import { WITH_VALUES, drawAnnotations } from './pdfjs.js';
import { imageLayout, layoutKey } from './geometry.js';
import { canvasToBlob, normAngle } from './util.js';

const MAX_PIXELS = 36e6;
const MAX_SIDE = 14000;
const THUMB_PX = 360;
const THUMB_CONCURRENCY = 3;

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(w));
  canvas.height = Math.max(1, Math.floor(h));
  return canvas;
}

// Browsers fail on very large canvases, so cap the output size.
function limitScale(w, h, scale) {
  return scale * Math.min(1, Math.sqrt(MAX_PIXELS / (w * h * scale * scale)), MAX_SIDE / (Math.max(w, h) * scale));
}

/**
 * Draw a page onto a new canvas. scale is pixels per PDF point; rotation is
 * applied on top of the page's own orientation. bare: a page with something
 * erased without the form fields, links and comments it still has.
 */
export async function renderPage(page, { scale, rotation = 0, bare = false }) {
  const source = page.sourceId ? state.sources.get(page.sourceId) : null;
  scale = limitScale(page.w, page.h, scale);

  if (page.type === 'pdf') {
    const pdfPage = await source.pdf.getPage(page.index + 1);
    const viewport = pdfPage.getViewport({ scale, rotation: normAngle(pdfPage.rotate + rotation) });
    const canvas = makeCanvas(viewport.width, viewport.height);
    const canvasContext = canvas.getContext('2d');
    let { values } = page;
    const left = page.erased ? await annotsLeft(source, page) : null;
    const hidden = bare ? left.hidden : left?.fields;
    if (hidden?.length) {
      values = { ...values };
      for (const id of hidden) values[id] = { ...values[id], noView: true };
    }
    const draw = (values, options) => withValues(source.pdf, values, () =>
      pdfPage.render({ canvasContext, viewport, ...(values ? { annotationMode: WITH_VALUES } : {}), ...options }),
    );
    await draw(values).promise;
    if (page.erased) paintErased(canvas, page, page.erased, scale, normAngle(rotation));
    if (left?.fields && !bare) {
      // The fields by themselves, over what's left: nothing that was erased may show through them.
      if (source.lib) await drawFields(source, page.index, page.values, canvasContext, viewport, WITH_VALUES);
      else await drawAnnotations(pdfPage, left.fields, (options) => draw(page.values, options));
    }
    pdfPage.cleanup();
    return canvas;
  }

  const rot = normAngle(rotation);
  const swap = rot % 180 !== 0;
  const canvas = makeCanvas((swap ? page.h : page.w) * scale, (swap ? page.w : page.h) * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (page.type === 'image') {
    const box = imageLayout(source.width, source.height, page.layout);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.translate(-page.w / 2, -page.h / 2);
    ctx.imageSmoothingQuality = 'high';
    // PDF boxes are measured from the bottom; canvas y runs downward.
    ctx.drawImage(source.img, box.x, page.h - box.y - box.h, box.w, box.h);
    if (page.erased) paintErased(canvas, page, page.erased, scale, rot);
  }
  return canvas;
}

// ---- Thumbnails ----

const cache = new Map(); // key -> object URL
const inflight = new Map(); // key -> Promise
const queue = [];
let running = 0;

/** Pages that look the same share a key (and so a thumbnail). Blank pages need none. */
export function thumbKey(page) {
  const erased = page.erased ? `:erased ${erasedKey(page.erased)}` : '';
  if (page.type === 'pdf') return `pdf:${page.sourceId}:${page.index}${page.values ? `:${JSON.stringify(page.values)}` : ''}${erased}`;
  if (page.type === 'image') return `img:${page.sourceId}:${layoutKey(page.layout)}${erased}`;
  return null;
}

export const cachedThumb = (key) => cache.get(key);

/**
 * Get a thumbnail URL for a page, rendered without the editor's extra rotation
 * (cards rotate it with CSS). Resolves to null if isWanted() says the card no
 * longer needs it by the time its turn comes.
 */
export function requestThumb(page, isWanted) {
  const key = thumbKey(page);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (inflight.has(key)) return inflight.get(key);
  const promise = new Promise((resolve, reject) => queue.push({ key, page, isWanted, resolve, reject }));
  inflight.set(key, promise);
  pump();
  return promise;
}

function pump() {
  while (running < THUMB_CONCURRENCY && queue.length) {
    const job = queue.shift();
    if (!job.isWanted()) {
      inflight.delete(job.key);
      job.resolve(null);
      continue;
    }
    running++;
    makeThumb(job.page)
      .then((url) => {
        cache.set(job.key, url);
        job.resolve(url);
      }, job.reject)
      .finally(() => {
        inflight.delete(job.key);
        running--;
        pump();
      });
  }
}

async function makeThumb(page) {
  const canvas = await renderPage(page, { scale: THUMB_PX / Math.max(page.w, page.h) });
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.88);
  canvas.width = canvas.height = 0;
  return URL.createObjectURL(blob);
}
