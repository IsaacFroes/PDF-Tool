// Making a PDF fit a maximum size, losing as little quality as possible.
//
// In order, stopping as soon as it fits:
//   1. the PDF as it is;
//   2. packed without losing anything: streams left uncompressed are
//      compressed, and objects go into object streams;
//   3. its photos and scans made lighter: each image is encoded as JPEG at a
//      series of steps (smaller and lower quality one step after another), and
//      the best step at which the whole PDF fits is used for all of them. An
//      image is never replaced by a larger one;
//   4. if allowed, its pages turned into images (text no longer selectable),
//      at the highest resolution and quality that fit.
// Everything happens in this tab.

import { PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict, PDFRawStream, PDFRef, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import { openPdf } from './pdfjs.js';
import { addBookmarks, readOutline } from './outline.js';

/** Image steps, best first: the longest side an image keeps (pixels), and the JPEG quality. */
const IMAGE_STEPS = [
  [Infinity, 0.92], [Infinity, 0.88], [Infinity, 0.84], [3600, 0.82], [3200, 0.8], [2800, 0.8], [2800, 0.76], [2400, 0.76],
  [2400, 0.72], [2100, 0.72], [1800, 0.72], [1800, 0.68], [1600, 0.68], [1400, 0.66], [1250, 0.64], [1100, 0.62],
  [950, 0.6], [850, 0.58], [750, 0.55], [650, 0.52], [560, 0.5], [480, 0.46], [400, 0.42],
];
/** Page-image steps, best first: resolution (dots per inch) and JPEG quality. */
const PAGE_STEPS = [
  [200, 0.85], [170, 0.8], [150, 0.78], [130, 0.74], [115, 0.7], [100, 0.66], [90, 0.62], [80, 0.58], [72, 0.54], [60, 0.5], [50, 0.45], [40, 0.4],
];
/** Images smaller than this aren't worth recompressing. */
const SMALL_IMAGE = 12 * 1024;

export class SizeError extends Error {
  /** smallest: the size, in bytes, of the smallest PDF that could be made. */
  constructor(smallest) {
    super('too large');
    this.smallest = smallest;
  }
}

/**
 * Makes one PDF fit maximum sizes. What takes long (encoding every image, or
 * every page, at every step) is done once, the first time it's needed, so
 * fitting it again to a smaller size is quick.
 *   allowPages(smallest): asked once, when nothing else is enough, whether its
 *     pages may be turned into images; resolves to true or false. Leave it out to never do that.
 *   onProgress(fraction, label), and labels: { packing, saving, images(i, n), pages(i, n) }.
 */
export class Shrinker {
  constructor(bytes, { allowPages = null, onProgress = () => {}, labels = {} } = {}) {
    this.bytes = bytes;
    this.allowPages = allowPages;
    this.onProgress = onProgress;
    this.labels = labels;
    this.smallest = bytes.length;
  }

  /**
   * The PDF at most maxBytes long: { bytes, how }, where how is 'none',
   * 'packed', 'images' or 'pages'. Rejects with SizeError when it can't be made that small.
   */
  async fit(maxBytes) {
    if (this.bytes.length <= maxBytes) return { bytes: this.bytes, how: 'none' };
    const { onProgress, labels } = this;

    if (!this.packed) {
      onProgress(0, labels.packing);
      const doc = await PDFDocument.load(this.bytes, { updateMetadata: false });
      await packStreams(doc);
      this.packed = await save(doc);
      this.images = findImages(doc);
      this.smallest = Math.min(this.smallest, this.packed.length);
    }
    if (this.packed.length <= maxBytes) return { bytes: this.packed, how: 'packed' };

    const { images } = this;
    if (images.length) {
      if (!this.encoded) {
        for (let i = 0; i < images.length; i++) {
          onProgress((i / images.length) * 0.8, labels.images?.(i + 1, images.length));
          images[i].steps = await encodeSteps(images[i]);
        }
        this.encoded = true;
      }
      // The PDF's size at a step is the rest of it plus its images at that step.
      const rest = this.packed.length - images.reduce((n, image) => n + image.size, 0);
      const sizeAt = (s) => rest + images.reduce((n, image) => n + Math.min(image.size, image.steps?.[s]?.size ?? image.size), 0);
      for (let s = 0; s < IMAGE_STEPS.length; s++) {
        if (sizeAt(s) > maxBytes * 0.99 && s < IMAGE_STEPS.length - 1) continue;
        // The estimate leaves out small changes to the images' dictionaries: check, and go one step further if needed.
        onProgress(0.85, labels.saving);
        const out = await save(await withImages(this.packed, images, s));
        this.smallest = Math.min(this.smallest, out.length);
        if (out.length <= maxBytes) return { bytes: out, how: 'images' };
      }
    }

    this.pagesAllowed ??= !!this.allowPages && !!(await this.allowPages(this.smallest));
    if (!this.pagesAllowed) throw new SizeError(this.smallest);
    this.pages ??= await renderPages(this.packed, onProgress, labels);
    const out = await pagesPdf(this.pages, maxBytes, onProgress, labels);
    this.smallest = Math.min(this.smallest, out.length);
    if (out.length > maxBytes) throw new SizeError(this.smallest);
    return { bytes: out, how: 'pages' };
  }
}

const save = (doc) => doc.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false });

// ---- Without losing anything ----

/** Compress the streams that aren't (content left uncompressed by some programs). */
async function packStreams(doc) {
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.has(PDFName.of('Filter'))) continue;
    const type = obj.dict.lookup(PDFName.of('Type'));
    if (type === PDFName.of('XRef') || type === PDFName.of('Metadata')) continue;
    const contents = obj.getContents();
    if (contents.length < 512) continue;
    const packed = await transcode(contents, new CompressionStream('deflate'));
    if (packed.length >= contents.length * 0.95) continue;
    obj.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    doc.context.assign(ref, PDFRawStream.of(obj.dict, packed));
  }
}

const transcode = async (data, stream) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());

// ---- Images ----

/**
 * The PDF's images that can be recompressed: photos and scans in RGB or gray,
 * stored as JPEG or (8 bits per sample) Flate. Left alone: masks, images other
 * images use as masks, CMYK and indexed-colour images, black-and-white scans
 * (CCITT, JBIG2), JPEG 2000, and small images.
 */
function findImages(doc) {
  const { context } = doc;
  const masks = new Set();
  const found = [];
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    for (const key of ['SMask', 'Mask']) {
      const mask = obj.dict.get(PDFName.of(key));
      if (mask instanceof PDFRef) masks.add(mask.toString());
    }
    found.push({ ref, obj });
  }
  const images = [];
  for (const { ref, obj } of found) {
    if (masks.has(ref.toString())) continue;
    const image = describeImage(context, obj);
    if (image) images.push({ ref, ...image, size: obj.getContents().length });
  }
  return images;
}

function describeImage(context, stream) {
  const d = stream.dict;
  const get = (key) => d.lookup(PDFName.of(key));
  const number = (key) => (get(key) instanceof PDFNumber ? get(key).asNumber() : NaN);
  if (stream.getContents().length < SMALL_IMAGE) return null;
  if (get('ImageMask')?.asBoolean?.() || get('Mask') instanceof PDFArray) return null;
  const width = number('Width');
  const height = number('Height');
  if (!(width > 0 && height > 0) || number('BitsPerComponent') !== 8) return null;

  let filter = get('Filter');
  if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : null;
  const kind = filter === PDFName.of('DCTDecode') ? 'jpeg' : filter === PDFName.of('FlateDecode') ? 'flate' : null;
  if (!kind) return null;

  const components = colorComponents(context, get('ColorSpace'));
  if (components !== 1 && components !== 3) return null;
  // A Decode array other than the plain one: only gray inverted is understood.
  let invert = false;
  const decode = get('Decode');
  if (decode instanceof PDFArray) {
    const values = decode.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN)).join(',');
    if (components === 1 && values === '1,0') invert = true;
    else if (values !== (components === 1 ? '0,1' : '0,1,0,1,0,1')) return null;
  }
  let predictor = 1;
  if (kind === 'flate') {
    let parms = get('DecodeParms');
    if (parms instanceof PDFArray) parms = parms.lookup(0);
    if (parms instanceof PDFDict) {
      const p = (key, fallback) => (parms.lookup(PDFName.of(key)) instanceof PDFNumber ? parms.lookup(PDFName.of(key)).asNumber() : fallback);
      predictor = p('Predictor', 1);
      if (predictor !== 1 && !(predictor >= 10 && p('Colors', 1) === components && p('BitsPerComponent', 8) === 8 && p('Columns', 1) === width)) return null;
    }
  }
  return { stream, kind, width, height, components, invert, predictor };
}

/** How many colour components a colour space has: 1 or 3 for those handled, else 0. */
function colorComponents(context, space) {
  if (space instanceof PDFRef) space = context.lookup(space);
  if (space instanceof PDFName) return { '/DeviceRGB': 3, '/CalRGB': 3, '/DeviceGray': 1, '/CalGray': 1 }[space.asString()] ?? 0;
  if (space instanceof PDFArray) {
    const family = space.lookup(0);
    if (family === PDFName.of('CalRGB')) return 3;
    if (family === PDFName.of('CalGray')) return 1;
    if (family === PDFName.of('ICCBased')) {
      const profile = space.lookup(1);
      const n = profile?.dict?.lookup(PDFName.of('N'));
      return n instanceof PDFNumber && [1, 3].includes(n.asNumber()) ? n.asNumber() : 0;
    }
  }
  return 0;
}

/** The image encoded at every step: [{ width, height, bytes, size }], or null if it can't be read. */
async function encodeSteps(image) {
  let source;
  try {
    source = await decodeImage(image);
  } catch (err) {
    console.warn('An image PDF Tool can’t recompress:', err);
    return null;
  }
  const steps = [];
  let canvas = null;
  for (const [side, quality] of IMAGE_STEPS) {
    const k = Math.min(1, side / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * k));
    const height = Math.max(1, Math.round(source.height * k));
    if (!canvas || canvas.width !== width || canvas.height !== height) {
      canvas = makeCanvas(width, height);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, width, height);
    }
    const blob = await toJpeg(canvas, quality);
    steps.push({ width, height, blob, size: blob.size });
  }
  source.close?.();
  return steps;
}

/** The image's pixels, as something a canvas can draw. */
async function decodeImage({ stream, kind, width, height, components, invert, predictor }) {
  if (kind === 'jpeg') {
    const jpeg = stream.getContents();
    if (jpegComponents(jpeg) !== components) throw new Error('unexpected JPEG');
    if (invert) throw new Error('inverted JPEG');
    // A PDF shows a JPEG as it's stored: without its EXIF rotation or its colour profile.
    const blob = new Blob([withoutExif(jpeg)], { type: 'image/jpeg' });
    try {
      return await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    } catch {
      return createImageBitmap(blob); // browsers without that option
    }
  }
  let raw;
  try {
    raw = await transcode(stream.getContents(), new DecompressionStream('deflate'));
  } catch {
    raw = decodePDFRawStream(stream).decode(); // more forgiving of damaged data
  }
  if (predictor >= 10) raw = unpredictPng(raw, width * components, height, components);
  if (raw.length < width * height * components) throw new Error('short image data');
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += 4) {
    if (components === 3) {
      rgba[j] = raw[i * 3];
      rgba[j + 1] = raw[i * 3 + 1];
      rgba[j + 2] = raw[i * 3 + 2];
    } else {
      const g = invert ? 255 - raw[i] : raw[i];
      rgba[j] = rgba[j + 1] = rgba[j + 2] = g;
    }
    rgba[j + 3] = 255;
  }
  return createImageBitmap(new ImageData(rgba, width, height));
}

/** A canvas to draw on, off the page where the browser has them. */
const makeCanvas = (width, height) => {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

function toJpeg(canvas, quality) {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('JPEG'))), 'image/jpeg', quality));
}

/** A JPEG without its EXIF data, which may say to rotate it. */
function withoutExif(b) {
  const parts = [b.subarray(0, 2)];
  let removed = false;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda) {
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    const exif = b[i + 1] === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66; // APP1 "Exif"
    if (exif) removed = true;
    else parts.push(b.subarray(i, end));
    i = end;
  }
  if (!removed || i >= b.length) return b;
  parts.push(b.subarray(i));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The number of colour components a JPEG has (from its frame header). */
function jpegComponents(b) {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return 0;
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return b[i + 9];
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return 0;
}

/** Undo PNG row filters (PDF's Predictor 10 to 15) for 8-bit samples. */
function unpredictPng(data, rowBytes, rows, bpp) {
  const out = new Uint8Array(rowBytes * rows);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowBytes + 1)];
    const src = r * (rowBytes + 1) + 1;
    const at = r * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = data[src + i] ?? 0;
      const left = i >= bpp ? out[at + i - bpp] : 0;
      const up = r ? out[at - rowBytes + i] : 0;
      const corner = r && i >= bpp ? out[at - rowBytes + i - bpp] : 0;
      let v = x;
      if (type === 1) v = x + left;
      else if (type === 2) v = x + up;
      else if (type === 3) v = x + ((left + up) >> 1);
      else if (type === 4) {
        const p = left + up - corner;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - corner);
        v = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : corner);
      }
      out[at + i] = v & 0xff;
    }
  }
  return out;
}

/** The packed PDF with its images at a step (each only where that's smaller). */
async function withImages(packed, images, s) {
  const doc = await PDFDocument.load(packed, { updateMetadata: false });
  for (const image of images) {
    const step = image.steps?.[s];
    if (!step || step.size >= image.size) continue;
    const old = doc.context.lookup(image.ref);
    if (!(old instanceof PDFRawStream)) continue;
    const dict = old.dict;
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    dict.delete(PDFName.of('DecodeParms'));
    dict.delete(PDFName.of('Decode'));
    dict.set(PDFName.of('Width'), PDFNumber.of(step.width));
    dict.set(PDFName.of('Height'), PDFNumber.of(step.height));
    dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    // Browsers write colour JPEGs: gray images become RGB (still gray).
    if (image.components === 1) dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
    doc.context.assign(image.ref, PDFRawStream.of(dict, new Uint8Array(await step.blob.arrayBuffer())));
  }
  return doc;
}

// ---- Pages as images ----

/** Every page rendered at every step: [{ width, height, steps: [Blob], title, author }]. */
async function renderPages(bytes, onProgress, labels) {
  const pdf = await openPdf(bytes, async () => null);
  const pages = [];
  try {
    for (let i = 0; i < pdf.numPages; i++) {
      onProgress((i / pdf.numPages) * 0.85, labels.pages?.(i + 1, pdf.numPages));
      const page = await pdf.getPage(i + 1);
      const size = page.getViewport({ scale: 1 });
      const top = page.getViewport({ scale: PAGE_STEPS[0][0] / 72 });
      const full = document.createElement('canvas');
      full.width = Math.max(1, Math.round(top.width));
      full.height = Math.max(1, Math.round(top.height));
      const ctx = full.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, full.width, full.height);
      await page.render({ canvasContext: ctx, viewport: top }).promise;
      const steps = [];
      for (const [dpi, quality] of PAGE_STEPS) {
        const k = dpi / PAGE_STEPS[0][0];
        const canvas = makeCanvas(Math.max(1, Math.round(full.width * k)), Math.max(1, Math.round(full.height * k)));
        const c = canvas.getContext('2d');
        c.imageSmoothingQuality = 'high';
        c.drawImage(full, 0, 0, canvas.width, canvas.height);
        steps.push(await toJpeg(canvas, quality));
      }
      full.width = full.height = 0;
      page.cleanup();
      pages.push({ width: size.width, height: size.height, steps });
    }
    const info = await pdf.getMetadata().catch(() => null);
    pages.title = info?.info?.Title ?? '';
    pages.author = info?.info?.Author ?? '';
    pages.outline = await readOutline(pdf);
  } finally {
    pdf.destroy();
  }
  return pages;
}

/** A PDF of the rendered pages, at the best step that fits (or the last), with the bookmarks (see outline.js). */
async function pagesPdf(pages, maxBytes, onProgress, labels) {
  const overhead = 2048 + pages.length * 400;
  let s = PAGE_STEPS.findIndex((_, k) => pages.reduce((n, p) => n + p.steps[k].size, overhead) <= maxBytes * 0.99);
  if (s < 0) s = PAGE_STEPS.length - 1;
  for (; ; s++) {
    onProgress(0.9, labels.saving);
    const doc = await PDFDocument.create();
    if (pages.title) doc.setTitle(pages.title);
    if (pages.author) doc.setAuthor(pages.author);
    for (const p of pages) {
      const image = await doc.embedJpg(new Uint8Array(await p.steps[s].arrayBuffer()));
      doc.addPage([p.width, p.height]).drawImage(image, { x: 0, y: 0, width: p.width, height: p.height });
    }
    // Each goes to the top of its page: the pages are pictures now.
    addBookmarks(doc, pages.outline, { places: false });
    const out = await save(doc);
    if (out.length <= maxBytes || s === PAGE_STEPS.length - 1) return out;
  }
}
