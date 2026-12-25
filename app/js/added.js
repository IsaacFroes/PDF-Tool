// What's written on a page: items kept on the app's page objects (page.added), each one
//   { kind: 'text', x, y, turn, size, text }     lines of text, of size points
//   { kind: 'tick' | 'cross', x, y, turn, size }  a mark, size points across
//   { kind: 'picture', x, y, turn, w, h, url }    a picture, such as a signature: a PNG data: URL
//   { kind: 'watermark', text, layout, color, opacity, turn }  faint words across the whole
//       page: layout 'tile', repeated all over it, or 'middle', once across its middle;
//       color 'grey', 'red' or 'blue' (WATERMARK_COLORS)
// x, y is its top-left corner, in points of the page as displayed before the editor turns
// it, from its top-left corner, like what's erased (erase.js). turn is how the editor had
// the page turned when it was written, so that it was upright as shown: it turns with the
// page. Items are plain data, which can be kept as they are. A watermark has no place of
// its own: its size and place follow from the page's, and it's drawn over the rest.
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

/** The box an item takes on the page: { x, y, w, h } (not of a watermark). */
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
  if (items.some((item) => item.kind === 'text' || item.kind === 'watermark')) await writingFont();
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

/**
 * Draw items on a canvas whose units are the points of a page w by h (once prepareItems()
 * is done). A watermark goes over the rest.
 */
export function paintItems(ctx, items, w, h) {
  for (const item of items) {
    if (item.kind === 'watermark') continue;
    ctx.save();
    ctx.transform(...itemMatrix(item));
    paintItem(ctx, item);
    ctx.restore();
  }
  for (const item of items) if (item.kind === 'watermark') paintWatermark(ctx, item, w, h);
}

function paintWatermark(ctx, item, w, h) {
  const { path } = watermarkLine(item.text);
  ctx.save();
  ctx.globalAlpha = item.opacity;
  ctx.fillStyle = `rgb(${watermarkColor(item).join(' ')})`;
  for (const m of watermarkPlaces(item, w, h)) {
    ctx.save();
    ctx.transform(...m);
    ctx.fill(path);
    ctx.restore();
  }
  ctx.restore();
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
  paintItems(ctx, items, page.w, page.h);
  ctx.restore();
}

// ---- A watermark ----

// A mid grey shows on light and dark pages alike; red or blue shows on grey ones, such as photos.
export const WATERMARK_COLORS = { grey: [128, 128, 128], red: [198, 40, 40], blue: [31, 78, 156] };
const watermarkColor = (item) => WATERMARK_COLORS[item.color] ?? WATERMARK_COLORS.grey;
// Of Liberation Sans, in ems: how far its letters reach above and below the line.
const DESCENT = 434 / 2048;
const lines = new Map(); // text -> its outline, the last ones used (the dialog makes one a key)

/**
 * The outline of a line of text, from where it starts on its line, in ems, downward:
 * { width, path: a Path2D, ops: the same, drawn in a PDF } (once writingFont() is ready).
 * As outlines, the words aren't found when the page is searched, nor copied with its text.
 */
export function watermarkLine(text) {
  if (lines.has(text)) return lines.get(text);
  const run = face.layout(text, { liga: false, clig: false, calt: false, kern: false });
  const em = face.unitsPerEm;
  const path = new Path2D();
  const ops = [];
  let x = 0;
  run.glyphs.forEach((glyph, i) => {
    const at = run.positions[i];
    const dx = x + at.xOffset;
    const dy = -at.yOffset;
    const p = (px, py) => [(dx + px) / em, (dy - py) / em];
    let start = [0, 0];
    let last = [0, 0];
    for (const { command, args } of glyph.path.commands) {
      if (command === 'moveTo') {
        start = last = p(...args);
        path.moveTo(...last);
        ops.push(`${numbers(...last)} m`);
      } else if (command === 'lineTo') {
        last = p(...args);
        path.lineTo(...last);
        ops.push(`${numbers(...last)} l`);
      } else if (command === 'quadraticCurveTo') {
        const [q, end] = [p(args[0], args[1]), p(args[2], args[3])];
        path.quadraticCurveTo(...q, ...end);
        // A PDF has no such curves: the same one, as a cubic.
        const c1 = [last[0] + (2 / 3) * (q[0] - last[0]), last[1] + (2 / 3) * (q[1] - last[1])];
        const c2 = [end[0] + (2 / 3) * (q[0] - end[0]), end[1] + (2 / 3) * (q[1] - end[1])];
        ops.push(`${numbers(...c1, ...c2, ...end)} c`);
        last = end;
      } else if (command === 'bezierCurveTo') {
        const [c1, c2, end] = [p(args[0], args[1]), p(args[2], args[3]), p(args[4], args[5])];
        path.bezierCurveTo(...c1, ...c2, ...end);
        ops.push(`${numbers(...c1, ...c2, ...end)} c`);
        last = end;
      } else if (command === 'closePath') {
        path.closePath();
        ops.push('h');
        last = start;
      }
    }
    x += at.xAdvance;
  });
  const line = { width: x / em, path, ops: `${ops.join(' ')} f` };
  lines.set(text, line);
  if (lines.size > 24) lines.delete(lines.keys().next().value);
  return line;
}

/**
 * Where a watermark's words go on a page w by h: what takes the outline of its line
 * (watermarkLine) to the page's points, for each time it's there. They rise across the
 * page as it was shown when it was added, at 45°, and turn with it.
 */
export function watermarkPlaces(item, w, h) {
  const { width } = watermarkLine(item.text);
  const short = Math.min(w, h);
  const angle = (-(item.turn + 45) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  // A line from x, y along the page, upright from where it starts, as the canvas has it.
  const at = (size, u, v) => [size * cos, size * sin, -size * sin, size * cos, w / 2 + u * cos - v * sin, h / 2 + u * sin + v * cos];
  // Down to the line from the middle of the letters.
  const drop = (ASCENT - DESCENT) / 2;
  if (item.layout === 'middle') {
    // As large as fits across the page, turned: as wide as high, whichever way.
    const size = Math.min((0.85 * short * Math.SQRT2) / (width + ASCENT + DESCENT), 0.25 * short);
    return [at(size, (-width * size) / 2, drop * size)];
  }
  const size = Math.min(22, Math.max(7, 0.035 * short));
  const long = width * size;
  const across = long + 2.5 * size; // from one to the next on a line
  const down = 4 * size; // from one line to the next
  const reach = Math.hypot(w, h) / 2 + long;
  const places = [];
  for (let k = Math.floor(-reach / down); k <= Math.ceil(reach / down); k++) {
    const shift = (Math.abs(k) % 2) * (across / 2);
    for (let j = Math.floor((-reach - shift) / across); j <= Math.ceil((reach - shift) / across); j++) {
      const m = at(size, j * across + shift - long / 2, k * down + drop * size);
      if (touches(m, width, w, h)) places.push(m);
    }
  }
  return places;
}

/** Whether a line put on the page by m comes on a page w by h. */
function touches([a, b, c, d, e, f], width, w, h) {
  const corners = [[0, -ASCENT], [width, -ASCENT], [0, DESCENT], [width, DESCENT]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return Math.max(...xs) > 0 && Math.min(...xs) < w && Math.max(...ys) > 0 && Math.min(...ys) < h;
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
const forms = new WeakMap(); // by document: a watermark's text -> its line, drawn

/**
 * Draw items on a page of a pdf-lib document, as part of it. toPdf: what takes points of
 * the page as the app has it (see above) to the PDF page's own; w, h: its size, in them.
 */
export async function drawAddedPdf(doc, page, items, toPdf, [w, h]) {
  const { node } = page;
  const { context } = doc;
  const ops = [];
  const names = new Map(); // what's used -> its name on the page
  const nameOf = (key, add) => names.get(key) ?? names.set(key, add()).get(key);
  for (const item of items) {
    if (item.kind === 'watermark') continue;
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
  // Over the rest, only on the page, and marked as not part of what it says.
  for (const item of items) {
    if (item.kind !== 'watermark') continue;
    await writingFont();
    const line = documentLine(doc, item.text);
    const name = nameOf(line, () => node.newXObject('Watermark', line));
    const faint = nameOf(`ca ${item.opacity}`, () => node.newExtGState('Watermark', context.obj({ Type: 'ExtGState', ca: item.opacity })));
    ops.push(`q ${numbers(...toPdf)} cm 0 0 ${numbers(w, h)} re W n ${faint} gs ${numbers(...watermarkColor(item).map((v) => v / 255))} rg /Artifact <</Type /Pagination /Subtype /Watermark>> BDC`);
    for (const m of watermarkPlaces(item, w, h)) ops.push(`q ${numbers(...m)} cm ${name} Do Q`);
    ops.push('EMC Q');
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

/** A watermark's line, drawn once in a document for all the times it's on its pages. */
function documentLine(doc, text) {
  if (!forms.has(doc)) forms.set(doc, new Map());
  const kept = forms.get(doc);
  if (!kept.has(text)) {
    const { width, ops } = watermarkLine(text);
    const bbox = [-0.5, -1.5, width + 0.5, 0.75];
    kept.set(text, doc.context.register(doc.context.flateStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: bbox })));
  }
  return kept.get(text);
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
    if (item.kind === 'watermark') return item;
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
