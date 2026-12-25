// What's written on a page: items kept on the app's page objects (page.added), each one
//   { kind: 'text', x, y, turn, size, text }     lines of text, of size points
//   { kind: 'tick' | 'cross', x, y, turn, size }  a mark, size points across
//   { kind: 'picture', x, y, turn, w, h, url }    a picture, such as a signature: a PNG data: URL
// x, y is its top-left corner, in points of the page as displayed before the editor turns
// it, from its top-left corner, like what's erased (erase.js). turn is how the editor had
// the page turned when it was written, so that it was upright as shown: it turns with the
// page. Items are plain data, which can be kept as they are.
//
// They're drawn over the page and over what was erased on it. In the PDFs made from it
// they're part of the page, and viewers show its form fields, comments and other notes
// over them, so the app does too; a page of a PDF made into a picture has those in the
// picture, and items over it.

import { PDFArray, PDFName, PDFRef } from '../vendor/pdf-lib.esm.min.js';
import { imageLayout } from './geometry.js';
import { t } from './i18n.js';
import { loadScript } from './util.js';

export const FONT = 'PDF Tool Writing';
const FONT_FILE = 'LiberationSans-Regular';
// Of Liberation Sans (as Arial): how high its letters reach, and from one line to the next.
export const ASCENT = 1854 / 2048;
export const LINE = (1854 + 434 + 67) / 2048;

// ---- The font ----

let fontBytes = null;
let face = null; // fontkit's, to know which characters it has

function loadFontBytes() {
  fontBytes ??= fetch(new URL(`../vendor/fonts/${FONT_FILE}.ttf`, import.meta.url)).then((r) => {
    if (!r.ok) throw new Error(t('PDF Tool’s font couldn’t be loaded.'));
    return r.arrayBuffer();
  });
  fontBytes.catch(() => (fontBytes = null));
  return fontBytes;
}

let fontReady = null;

/** The font text is written in, ready to draw with, and to tell which characters it has. */
export function writingFont() {
  fontReady ??= (async () => {
    const [bytes] = await Promise.all([loadFontBytes(), loadScript('fontkit.umd.min.js', 'fontkit')]);
    face = window.fontkit.create(new Uint8Array(bytes));
    const css = new FontFace(FONT, bytes);
    await css.load();
    document.fonts.add(css);
  })();
  fontReady.catch(() => (fontReady = null));
  return fontReady;
}

/** The characters of text the font can't write (once writingFont() is ready). */
export function missingCharacters(text) {
  if (!face) return [];
  const missing = new Set();
  for (const c of text) if (c !== '\n' && !face.hasGlyphForCodePoint(c.codePointAt(0))) missing.add(c);
  return [...missing];
}

const measurer = document.createElement('canvas').getContext('2d');

/** Set up a canvas to write as a PDF does: no kerning, no ligatures. */
function textStyle(ctx, size) {
  ctx.font = `${size}px "${FONT}"`;
  ctx.fontKerning = 'none';
  ctx.textRendering = 'optimizeSpeed';
  ctx.textBaseline = 'alphabetic';
}

// ---- Size and place ----

/** How wide and high an item is, upright, in points (text: once writingFont() is ready). */
export function itemSize(item) {
  if (item.kind === 'picture') return [item.w, item.h];
  if (item.kind !== 'text') return [item.size, item.size];
  textStyle(measurer, 100);
  const lines = item.text.split('\n');
  const widest = Math.max(...lines.map((line) => measurer.measureText(line).width));
  return [(widest / 100) * item.size, lines.length * LINE * item.size];
}

/** What takes an item's own points, upright from its corner, to the page's: [a, b, c, d, e, f]. */
export function itemMatrix(item) {
  const a = (-item.turn * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(a)), Math.round(Math.sin(a))];
  return [cos, sin, -sin, cos, item.x, item.y];
}

/** The box an item takes on the page: { x, y, w, h }. */
export function itemBox(item) {
  const [w, h] = itemSize(item);
  const [a, b, c, d, e, f] = itemMatrix(item);
  const xs = [0, a * w, c * h, a * w + c * h].map((v) => v + e);
  const ys = [0, b * w, d * h, b * w + d * h].map((v) => v + f);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** The item made k times as large, with the point x, y of the page where it was. */
export function scaled(item, k, x, y) {
  const moved = { ...item, x: x + (item.x - x) * k, y: y + (item.y - y) * k };
  return item.kind === 'picture' ? { ...moved, w: item.w * k, h: item.h * k } : { ...moved, size: item.size * k };
}

// ---- Drawing ----

const pictures = new Map(); // url -> Promise<HTMLImageElement>, then the image
const INK = '#000';

/** Have the font and pictures of items ready, for paintItems() to draw them. */
export async function prepareItems(items) {
  if (items.some((item) => item.kind === 'text')) await writingFont();
  await Promise.all(items.filter((item) => item.kind === 'picture').map((item) => picture(item.url)));
}

function picture(url) {
  if (!pictures.has(url)) {
    const img = new Image();
    img.src = url;
    pictures.set(url, img.decode().then(() => pictures.set(url, img) && img));
  }
  return pictures.get(url);
}

/** Draw items on a canvas whose units are the page's points (once prepareItems() is done). */
export function paintItems(ctx, items) {
  for (const item of items) {
    ctx.save();
    ctx.transform(...itemMatrix(item));
    paintItem(ctx, item);
    ctx.restore();
  }
}

function paintItem(ctx, item) {
  if (item.kind === 'picture') {
    const img = pictures.get(item.url);
    if (img instanceof HTMLImageElement) ctx.drawImage(img, 0, 0, item.w, item.h);
    return;
  }
  ctx.fillStyle = ctx.strokeStyle = INK;
  if (item.kind === 'text') {
    textStyle(ctx, item.size);
    item.text.split('\n').forEach((line, i) => ctx.fillText(line, 0, (ASCENT + i * LINE) * item.size));
    return;
  }
  ctx.lineWidth = MARK_WIDTH * item.size;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const line of MARKS[item.kind]) {
    line.forEach(([x, y], i) => (i ? ctx.lineTo(x * item.size, y * item.size) : ctx.moveTo(x * item.size, y * item.size)));
  }
  ctx.stroke();
}

// A tick and a cross, in a square 1 across.
const MARK_WIDTH = 0.12;
const MARKS = {
  tick: [[[0.12, 0.56], [0.38, 0.82], [0.88, 0.2]]],
  cross: [[[0.18, 0.18], [0.82, 0.82]], [[0.82, 0.18], [0.18, 0.82]]],
};

/** Draw a page's items on a canvas it was drawn on at scale (pixels per point), turned by rotation. */
export async function paintAdded(canvas, page, items, scale, rotation) {
  await prepareItems(items);
  paintAddedNow(canvas, page, items, scale, rotation);
}

/** Like paintAdded, once prepareItems() is done. */
export function paintAddedNow(canvas, page, items, scale, rotation) {
  const ctx = canvas.getContext('2d');
  const [w, h] = rotation % 180 === 0 ? [page.w, page.h] : [page.h, page.w];
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, (w * scale) / 2, (h * scale) / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.translate(-page.w / 2, -page.h / 2);
  paintItems(ctx, items);
  ctx.restore();
}

// ---- In a PDF ----

/** What takes points of a page from its top-left corner to those of a PDF page of that height, from its bottom. */
export const flipped = (height) => [1, 0, 0, -1, 0, height];

/** The opposite of a matrix [a, b, c, d, e, f]: what takes it back. */
export function inverse([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

const fonts = new WeakMap(); // by document
const images = new WeakMap(); // by document: url -> its image

/**
 * Draw items on a page of a pdf-lib document, as part of it. toPdf: what takes points of
 * the page as the app has it (see above) to the PDF page's own.
 */
export async function drawAddedPdf(doc, page, items, toPdf) {
  const { node } = page;
  const { context } = doc;
  const ops = [];
  const names = new Map(); // what's used -> its name on the page
  const nameOf = (key, add) => names.get(key) ?? names.set(key, add()).get(key);
  for (const item of items) {
    ops.push(`q ${numbers(...toPdf)} cm ${numbers(...itemMatrix(item))} cm`);
    if (item.kind === 'text') {
      const font = await documentFont(doc);
      const name = nameOf(font, () => node.newFontDictionary('Written', font.ref));
      ops.push(`BT ${name} ${numbers(item.size)} Tf 0 g`);
      item.text.split('\n').forEach((line, i) => {
        if (line) ops.push(`1 0 0 -1 0 ${numbers((ASCENT + i * LINE) * item.size)} Tm ${font.encodeText(line)} Tj`);
      });
      ops.push('ET');
    } else if (item.kind === 'picture') {
      const image = await documentImage(doc, item.url);
      const name = nameOf(image, () => node.newXObject('Written', image.ref));
      ops.push(`${numbers(item.w, 0, 0, -item.h, 0, item.h)} cm ${name} Do`);
    } else {
      const s = item.size;
      const lines = MARKS[item.kind].map((line) => line.map(([x, y], i) => `${numbers(x * s, y * s)} ${i ? 'l' : 'm'}`).join(' '));
      ops.push(`0 G ${numbers(MARK_WIDTH * s)} w 1 J 1 j ${lines.join(' ')} S`);
    }
    ops.push('Q');
  }
  ownContents(page, context);
  // What the page draws may leave its state changed: the items start afresh.
  node.wrapContentStreams(context.getPushGraphicsStateContentStream(), context.getPopGraphicsStateContentStream());
  node.addContentStream(context.register(context.flateStream(`${ops.join('\n')}\n`)));
}

/**
 * Give a page its own list of what it draws. Copies of a page can share one, and what's
 * added to it would be on all of them.
 */
export function ownContents(page, context) {
  const key = PDFName.of('Contents');
  const contents = page.node.get(key);
  const list = page.node.lookup(key);
  if (list instanceof PDFArray) page.node.set(key, context.obj(list.asArray().slice()));
  else if (contents instanceof PDFRef) page.node.set(key, context.obj([contents]));
}

function documentFont(doc) {
  if (!fonts.has(doc)) {
    fonts.set(doc, (async () => {
      await writingFont();
      doc.registerFontkit(window.fontkit);
      const bytes = new Uint8Array(await loadFontBytes());
      return doc.embedFont(bytes, { subset: true, features: { liga: false, clig: false, calt: false, kern: false } });
    })());
  }
  return fonts.get(doc);
}

function documentImage(doc, url) {
  if (!images.has(doc)) images.set(doc, new Map());
  const kept = images.get(doc);
  if (!kept.has(url)) {
    const binary = atob(url.slice(url.indexOf(',') + 1));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    kept.set(url, doc.embedPng(bytes));
  }
  return kept.get(url);
}

const numbers = (...values) => values.map((v) => String(Number(v.toFixed(4)))).join(' ');

// ---- Along with the page ----

/** An image page's items, moved along with the image when it's placed on its page in another way (see movedMarks). */
export function movedItems(items, source, before, after) {
  const a = imageLayout(source.width, source.height, before);
  const b = imageLayout(source.width, source.height, after);
  // Images are in the middle of their pages, so y is the same from the top and from the bottom.
  return items.map((item) => {
    const k = b.w / a.w;
    const larger = scaled(item, k, a.x, a.y);
    return { ...larger, x: larger.x + b.x - a.x, y: larger.y + b.y - a.y };
  });
}

const keys = new WeakMap();
let lastKey = 0;

/** A short name for what's written on a page, for telling apart pages that look different. */
export function addedKey(items) {
  if (!keys.has(items)) keys.set(items, ++lastKey);
  return keys.get(items);
}
