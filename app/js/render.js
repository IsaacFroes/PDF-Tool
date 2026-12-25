// Rendering pages to canvases (previews, image export, rasterised PDFs) and a
// small queue that produces cached thumbnails.

import { state } from './store.js';
import { erasedKey, paintErased } from './erase.js';
import { addedKey, paintAdded } from './added.js';
import { annotsLeft, drawFields, withValues } from './forms.js';
import { WITH_VALUES, drawAnnotations } from './pdfjs.js';
import { imageLayout, layoutKey } from './geometry.js';
import { photoKey, pictureOf } from './pictures.js';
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
 * erased without the form fields, links and comments it still has, nor what's
 * written on it. added: false to leave out what's written on it, its watermark too.
 */
export async function renderPage(page, { scale, rotation = 0, bare = false, added = true }) {
  const source = page.sourceId ? state.sources.get(page.sourceId) : null;
  scale = limitScale(page.w, page.h, scale);
  const items = added && !bare ? page.added : null;

  if (page.type === 'pdf') {
    const pdfPage = await source.pdf.getPage(page.index + 1);
    const viewport = pdfPage.getViewport({ scale, rotation: normAngle(pdfPage.rotate + rotation) });
    const canvas = makeCanvas(viewport.width, viewport.height);
    const canvasContext = canvas.getContext('2d');
    let { values } = page;
    // In a PDF that's kept as such, what's written is under its form fields and notes.
    const under = items && source.lib ? items : null;
    const left = page.erased || under ? await annotsLeft(source, page) : null;
    const hidden = bare || under ? left.hidden : left?.fields;
    if (hidden?.length) {
      values = { ...values };
      for (const id of hidden) values[id] = { ...values[id], noView: true };
    }
    const draw = (values, options) => withValues(source.pdf, values, () =>
      pdfPage.render({ canvasContext, viewport, ...(values ? { annotationMode: WITH_VALUES } : {}), ...options }),
    );
    await draw(values).promise;
    if (page.erased) paintErased(canvas, page, page.erased, scale, normAngle(rotation));
    if (under) {
      await paintAdded(canvas, page, under, scale, normAngle(rotation));
      if (left.hidden.length) await drawAnnotations(pdfPage, left.hidden, (options) => draw(page.values, options));
    } else if (left?.fields && !bare) {
      // The fields by themselves, over what's left: nothing that was erased may show through them.
      if (source.lib) await drawFields(source, page.index, page.values, canvasContext, viewport, WITH_VALUES);
      else await drawAnnotations(pdfPage, left.fields, (options) => draw(page.values, options));
    }
    // A PDF made into a picture has them in it, and what's written over it.
    if (items && !under) await paintAdded(canvas, page, items, scale, normAngle(rotation));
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
    const picture = await pictureOf(page);
    const box = imageLayout(picture.width, picture.height, page.layout);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.translate(-page.w / 2, -page.h / 2);
    ctx.imageSmoothingQuality = 'high';
    // PDF boxes are measured from the bottom; canvas y runs downward.
    ctx.drawImage(picture.img, box.x, page.h - box.y - box.h, box.w, box.h);
    if (page.erased) paintErased(canvas, page, page.erased, scale, rot);
  }
  if (items) {
    ctx.resetTransform();
    await paintAdded(canvas, page, items, scale, rot);
  }
  return canvas;
}

// ---- Thumbnails ----

const cache = new Map(); // key -> object URL
const inflight = new Map(); // key -> Promise
const queue = [];
let running = 0;

/** Pages that look the same share a key (and so a thumbnail). Blank pages need none, unless something's written on them. */
export function thumbKey(page) {
  const erased = page.erased ? `:erased ${erasedKey(page.erased)}` : '';
  const added = page.added ? `:added ${addedKey(page.added)}` : '';
  if (page.type === 'pdf') return `pdf:${page.sourceId}:${page.index}${page.values ? `:${JSON.stringify(page.values)}` : ''}${erased}${added}`;
  if (page.type === 'image') return `img:${photoKey(page) ?? page.sourceId}:${layoutKey(page.layout)}${erased}${added}`;
  return added ? `blank:${page.w}x${page.h}${added}` : null;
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
