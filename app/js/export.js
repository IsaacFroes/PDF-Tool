// Building output files from the page list.

import { PDFDocument, StandardFonts, degrees, rgb } from '../vendor/pdf-lib.esm.min.js';
import { state } from './store.js';
import { imageLayout } from './geometry.js';
import { erasedImage, flattenPage } from './flatten.js';
import { drawAddedPdf, flipped, inverse } from './added.js';
import { bilevelImageStream } from './photo.js';
import { photoKey, pictureOf } from './pictures.js';
import { addBookmarks, pagesOutline } from './outline.js';
import { copyPdfPages, finishForm } from './forms.js';
import { renderPage } from './render.js';
import { t } from './i18n.js';
import { canvasToBlob, describePages, normAngle, parseRanges } from './util.js';

// Pages of PDFs that pdf-lib can't read are rendered at this many pixels per point (~180 DPI).
const RASTER_SCALE = 2.5;

/**
 * Create a PDF from pages (in order) and return its bytes. Options:
 *   pageNumbers: { format, position, start, size } to stamp numbers on every page
 *   title, author: document properties
 *   stamps: false to leave out the stamps of signatures the pages had, which can't be kept
 */
export async function buildPdf(pages, options = {}) {
  const doc = await assemblePdf(pages, options);
  return doc.save();
}

/** Like buildPdf, but returns the pdf-lib document, e.g. to sign it before saving. */
export async function assemblePdf(pages, { pageNumbers, title, author, stamps, onProgress } = {}) {
  const out = await PDFDocument.create();

  const copied = await copyPdfPages(out, pages, { stamps });

  const embeddedImages = new Map();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const source = state.sources.get(p.sourceId);
    onProgress?.(i / pages.length);

    if (copied[i]) {
      const page = out.addPage(copied[i]);
      if (p.erased) await flattenPage(out, page, p, source);
      if (p.added) {
        // The page as pdf.js shows it, which is how the app has it, from its own points.
        const viewport = (await source.pdf.getPage(p.index + 1)).getViewport({ scale: 1 });
        await drawAddedPdf(out, page, p.added, inverse(viewport.transform), [p.w, p.h]);
      }
      page.setRotation(degrees(normAngle(page.getRotation().angle + p.rotation)));
    } else if (p.type === 'pdf') {
      // What's written goes over the picture, as text and lines and not in it.
      const canvas = await renderPage(p, { scale: RASTER_SCALE, added: false });
      const image = await out.embedJpg(await canvasBytes(canvas, 'image/jpeg', 0.9));
      const page = out.addPage([p.w, p.h]);
      page.drawImage(image, { x: 0, y: 0, width: p.w, height: p.h });
      if (p.added) await drawAddedPdf(out, page, p.added, flipped(p.h), [p.w, p.h]);
      page.setRotation(degrees(p.rotation));
    } else if (p.type === 'image') {
      // The image's own picture, or what's made of the photo (see pictures.js), once for all its pages.
      const picture = await pictureOf(p);
      const key = photoKey(p) ?? source.id;
      let image = p.erased ? await erasedImage(out, p, picture) : embeddedImages.get(key);
      if (!image) {
        const { bytes, format } = picture.embed;
        image = format === 'jpg' ? await out.embedJpg(bytes) : format === 'bilevel' ? await bilevelImageStream(out, picture.img) : await out.embedPng(bytes);
        embeddedImages.set(key, image);
      }
      const box = imageLayout(picture.width, picture.height, p.layout);
      const page = out.addPage([box.pw, box.ph]);
      page.drawImage(image, { x: box.x, y: box.y, width: box.w, height: box.h });
      if (p.added) await drawAddedPdf(out, page, p.added, flipped(box.ph), [p.w, p.h]);
      page.setRotation(degrees(p.rotation));
    } else {
      const page = out.addPage([p.w, p.h]);
      if (p.added) await drawAddedPdf(out, page, p.added, flipped(p.h), [p.w, p.h]);
      page.setRotation(degrees(p.rotation));
    }
  }

  finishForm(out);

  if (pageNumbers) await stampPageNumbers(out, pageNumbers);
  // The files' own bookmarks, and with pages from several files one for each (see outline.js).
  const outline = await pagesOutline(pages, state.sources, { exact: (i) => Boolean(copied[i]) });
  if (outline.length) addBookmarks(out, outline);
  if (title) out.setTitle(title);
  if (author) out.setAuthor(author);
  out.setCreator('PDF Tool');
  out.setProducer('PDF Tool (pdf-lib)');
  onProgress?.(1);
  return out;
}

async function canvasBytes(canvas, type, quality) {
  const blob = await canvasToBlob(canvas, type, quality);
  canvas.width = canvas.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

// ---- Page numbers ----

function pageNumberText(format, n, last) {
  switch (format) {
    case 'page-n': return t('Page {n}', { n });
    case 'n-of-total': return `${n} / ${last}`;
    case 'page-n-of-total': return t('Page {n} of {total}', { n, total: last });
    default: return String(n);
  }
}

async function stampPageNumbers(doc, { format, position, start, size }) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const last = start + pages.length - 1;
  pages.forEach((page, i) => drawUpright(page, pageNumberText(format, start + i, last), font, size, position));
}

/**
 * Draw text along an edge of the page as it is displayed. A page's /Rotate turns
 * the whole page when shown, so the text position and angle are worked out in
 * display coordinates and then mapped back into the page's own coordinates.
 */
function drawUpright(page, text, font, size, position) {
  const rot = normAngle(page.getRotation().angle);
  const box = page.getCropBox();
  const W = box.width;
  const H = box.height;
  const [VW, VH] = rot % 180 === 0 ? [W, H] : [H, W];
  const textWidth = font.widthOfTextAtSize(text, size);
  const margin = Math.max(18, Math.min(VW, VH) * 0.045);
  const [vertical, horizontal] = position.split('-');
  const vx = horizontal === 'left' ? margin : horizontal === 'right' ? VW - margin - textWidth : (VW - textWidth) / 2;
  const vy = vertical === 'top' ? VH - margin - size * 0.72 : margin;
  const [u, v] =
    rot === 90 ? [W - vy, vx] :
    rot === 180 ? [W - vx, H - vy] :
    rot === 270 ? [vy, H - vx] :
    [vx, vy];
  page.drawText(text, { x: box.x + u, y: box.y + v, size, font, color: rgb(0.15, 0.15, 0.15), rotate: degrees(rot) });
}

// ---- Splitting ----

/**
 * Work out the files a split will produce. Returns { parts: [{ indices, label }] }
 * or { error }. Indices are 0-based positions in the current page list.
 */
export function planSplit(mode, { n, ranges, selected }, total) {
  let groups;
  if (mode === 'every') {
    const size = Math.floor(Number(n));
    if (!(size >= 1)) return { error: t('Enter how many pages each file should have.') };
    groups = [];
    for (let i = 0; i < total; i += size) groups.push(range(i, Math.min(total, i + size)));
  } else if (mode === 'ranges') {
    const parsed = parseRanges(ranges, total);
    if (parsed.error) return parsed;
    groups = parsed.groups;
  } else {
    const starts = [...new Set(selected)].filter((i) => i > 0).sort((a, b) => a - b);
    if (!starts.length) return { error: t('Select the pages where new files should start (other than page 1).') };
    const bounds = [0, ...starts, total];
    groups = bounds.slice(0, -1).map((from, k) => range(from, bounds[k + 1]));
  }
  return { parts: groups.map((indices) => ({ indices, label: describePages(indices) })) };
}

const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

/** File-name-safe version of a part label: "1-3, 7" -> "1-3_7". */
export const labelForFile = (label) => label.replace(/,\s*/g, '_');

// ---- Images ----

export async function renderImages(pages, { format, dpi, quality, onProgress }) {
  const type = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const blobs = [];
  for (let i = 0; i < pages.length; i++) {
    onProgress?.(i / pages.length);
    const canvas = await renderPage(pages[i], { scale: dpi / 72, rotation: pages[i].rotation });
    blobs.push(await canvasToBlob(canvas, type, quality));
    canvas.width = canvas.height = 0;
  }
  onProgress?.(1);
  return blobs;
}
