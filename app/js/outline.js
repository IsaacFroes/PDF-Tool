// Bookmarks (the outline a PDF reader shows beside the pages) in the PDFs PDF Tool makes:
// the bookmarks of the files the pages come from, going to where those pages are now, and,
// with pages from several files, one for each file, which holds that file's own.
// pdf.js reads a PDF's bookmarks; pdf-lib has nothing for them, so they're written as the
// objects PDF 1.7 describes (12.3.3): an /Outlines dictionary in the catalog, and a tree of
// items, each with its /Title and where it goes (/Dest).
//
// A bookmark here: { title, pageIndex, at, open, bold, italic, color, items }
//   pageIndex: the page it goes to, from 0 (null for one that only holds others);
//   at: where on the page, as the PDF had it, such as ['XYZ', left, top, zoom] or ['Fit'], in
//     the page's own points (left out: the top of the page);
//   open: whether its own bookmarks show; color: [r, g, b] from 0 to 1, left out for black;
//   items: the bookmarks inside it.

import { PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef } from '../vendor/pdf-lib.esm.min.js';
import { normAngle, stripExt } from './util.js';

const KEY = Object.fromEntries(
  ['Outlines', 'Type', 'First', 'Last', 'Count', 'Title', 'Parent', 'Prev', 'Next', 'Dest', 'F', 'C', 'PageMode', 'UseOutlines']
    .map((name) => [name, PDFName.of(name)]),
);
// How many numbers each kind of destination has (PDF 1.7, 12.3.2.2).
const PLACES = { XYZ: 3, Fit: 0, FitH: 1, FitV: 1, FitR: 4, FitB: 0, FitBH: 1, FitBV: 1 };
const MAX_DEPTH = 32;
const MAX_ITEMS = 20000; // of one PDF: more is a damaged or hostile one

// ---- Reading ----

const read = new WeakMap(); // pdf.js document -> Promise of its bookmarks

/**
 * The bookmarks of a PDF opened with pdf.js (see the top of this file): pageIndex is a page
 * of that PDF. Those that go nowhere in it (a web address, another file) have pageIndex null.
 * Read once for each document.
 */
export function readOutline(pdf) {
  if (!read.has(pdf)) read.set(pdf, readTree(pdf).catch(() => []));
  return read.get(pdf);
}

async function readTree(pdf) {
  const tree = await pdf.getOutline();
  if (!tree?.length) return [];
  let left = MAX_ITEMS;
  const pages = new Map(); // page reference -> index
  const pageOf = async (ref) => {
    if (Number.isInteger(ref)) return ref >= 0 && ref < pdf.numPages ? ref : null;
    if (!ref || typeof ref !== 'object') return null;
    const key = `${ref.num} ${ref.gen}`;
    if (!pages.has(key)) pages.set(key, pdf.getPageIndex(ref).catch(() => null));
    return pages.get(key);
  };
  const target = async (dest) => {
    try {
      if (typeof dest === 'string') dest = await pdf.getDestination(dest);
      if (!Array.isArray(dest) || !dest.length) return null;
      const pageIndex = await pageOf(dest[0]);
      if (!Number.isInteger(pageIndex)) return null;
      const kind = dest[1]?.name;
      const values = dest.slice(2, 2 + (PLACES[kind] ?? 0));
      const fine = kind in PLACES && values.length === PLACES[kind] && values.every((v) => v === null || Number.isFinite(v));
      return { pageIndex, at: fine && !(kind === 'FitR' && values.includes(null)) ? [kind, ...values] : undefined };
    } catch {
      return null;
    }
  };
  const level = async (items, depth) => {
    const out = [];
    for (const item of items) {
      if (left-- <= 0) break;
      const to = await target(item.dest);
      const [r, g, b] = item.color ?? [0, 0, 0];
      out.push({
        title: String(item.title ?? ''),
        pageIndex: to?.pageIndex ?? null,
        at: to?.at,
        open: item.count > 0,
        bold: Boolean(item.bold),
        italic: Boolean(item.italic),
        color: r || g || b ? [r / 255, g / 255, b / 255] : undefined,
        items: depth < MAX_DEPTH && item.items?.length ? await level(item.items, depth + 1) : [],
      });
    }
    return out;
  };
  return level(tree, 1);
}

// ---- For a PDF made of pages ----

/**
 * The bookmarks of a PDF made of pages (from store.js), in their order: each file's own
 * bookmarks that go to its pages there, going to where they are now. With pages from several
 * files, one bookmark for each run of pages in a row from the same file, titled with its name,
 * holds that file's. Blank pages belong to no file: they neither get a bookmark nor end a run.
 *   sources: the Map of sources by id (state.sources);
 *   exact(i): whether page i of the new PDF is the file's page as it was, so that a bookmark
 *     can keep its place on it (not when it was made a picture).
 */
export async function pagesOutline(pages, sources, { exact = () => true } = {}) {
  const runs = [];
  let run = null;
  pages.forEach((page, i) => {
    if (!page.sourceId) return;
    if (run?.sourceId !== page.sourceId) runs.push((run = { sourceId: page.sourceId, start: i, places: new Map() }));
    // A page there twice: its bookmarks go to the first.
    if (page.type === 'pdf' && !run.places.has(page.index)) run.places.set(page.index, i);
  });
  const entries = [];
  for (const { sourceId, start, places } of runs) {
    const source = sources.get(sourceId);
    const own = source?.kind === 'pdf' && source.pdf ? await readOutline(source.pdf) : [];
    const items = kept(own, (index) => {
      const i = places.get(index);
      return i === undefined ? null : { pageIndex: i, exact: exact(i) };
    });
    if (runs.length > 1) entries.push({ title: stripExt(source?.name ?? ''), pageIndex: start, open: false, items });
    else entries.push(...items);
  }
  return entries;
}

/**
 * The bookmarks that go to pages that are kept, or hold some that do. place(index) says where
 * a page went: { pageIndex, exact } or null. One that goes nowhere but holds some that are kept
 * goes to the first of those.
 */
function kept(items, place) {
  const out = [];
  for (const item of items) {
    const inside = kept(item.items ?? [], place);
    const to = item.pageIndex === null ? null : place(item.pageIndex);
    if (!to && !inside.length) continue;
    out.push({
      ...item,
      pageIndex: to ? to.pageIndex : inside[0].pageIndex,
      at: to?.exact ? item.at : undefined,
      items: inside,
    });
  }
  return out;
}

// ---- Writing ----

/**
 * Add bookmarks (see the top of this file) to a pdf-lib document, after any it has. Those
 * that go to no page of it and hold none that do are left out. places: false to send each to
 * the top of its page, for pages that aren't as they were (made pictures). The reader is asked
 * to show the bookmarks when it opens the PDF.
 */
export function addBookmarks(doc, entries, { places = true } = {}) {
  const pages = doc.getPages();
  const valid = (list, depth = 1) => list.flatMap((e) => {
    const items = depth < MAX_DEPTH ? valid(e.items ?? [], depth + 1) : [];
    const pageIndex = Number.isInteger(e.pageIndex) && pages[e.pageIndex] ? e.pageIndex : items[0]?.pageIndex;
    return pageIndex === undefined ? [] : [{ ...e, pageIndex, items }];
  });
  const marks = valid(entries);
  if (!marks.length) return;
  const { context, catalog } = doc;

  let outlinesRef = catalog.get(KEY.Outlines);
  let outlines = catalog.lookup(KEY.Outlines);
  if (!(outlines instanceof PDFDict)) {
    outlines = context.obj({ Type: 'Outlines' });
    outlinesRef = null;
  }
  // Items point back to the outline, so it has to be an object of its own.
  if (!(outlinesRef instanceof PDFRef)) {
    outlinesRef = context.register(outlines);
    catalog.set(KEY.Outlines, outlinesRef);
  }

  // How many bookmarks inside one show: those in it, and those in the open ones of them.
  const shown = (e) => e.items.reduce((n, item) => n + 1 + (item.open ? shown(item) : 0), 0);

  /** Write a list of bookmarks inside parent: their references. */
  const write = (list, parentRef, before) => {
    const refs = list.map(() => context.nextRef());
    list.forEach((mark, k) => {
      const item = context.obj({});
      item.set(KEY.Title, PDFHexString.fromText(mark.title)); // any characters, brackets included
      item.set(KEY.Parent, parentRef);
      const prev = k > 0 ? refs[k - 1] : before;
      if (prev instanceof PDFRef) item.set(KEY.Prev, prev);
      if (k < list.length - 1) item.set(KEY.Next, refs[k + 1]);
      item.set(KEY.Dest, destination(context, pages[mark.pageIndex], places ? mark.at : undefined));
      if (mark.items.length) {
        const inside = write(mark.items, refs[k], null);
        item.set(KEY.First, inside[0]);
        item.set(KEY.Last, inside[inside.length - 1]);
        item.set(KEY.Count, PDFNumber.of(mark.open ? shown(mark) : -shown(mark)));
      }
      const style = (mark.italic ? 1 : 0) | (mark.bold ? 2 : 0);
      if (style) item.set(KEY.F, PDFNumber.of(style));
      if (mark.color?.length === 3 && mark.color.every((v) => v >= 0 && v <= 1)) item.set(KEY.C, context.obj(mark.color));
      context.assign(refs[k], item);
    });
    return refs;
  };

  const before = outlines.get(KEY.Last); // the last bookmark it already has
  const last = before instanceof PDFRef ? context.lookup(before) : null;
  const after = last instanceof PDFDict;
  const refs = write(marks, outlinesRef, after ? before : null);
  if (after) last.set(KEY.Next, refs[0]);
  else outlines.set(KEY.First, refs[0]);
  outlines.set(KEY.Last, refs[refs.length - 1]);
  const count = outlines.lookup(KEY.Count);
  const had = count instanceof PDFNumber && after ? Math.abs(count.asNumber()) : 0;
  outlines.set(KEY.Count, PDFNumber.of(had + marks.reduce((n, m) => n + 1 + (m.open ? shown(m) : 0), 0)));
  catalog.set(KEY.PageMode, KEY.UseOutlines);
}

/**
 * Where a bookmark goes on a page: at, as the PDF had it, or the top of the page as it's
 * shown, at the zoom in use: [page /XYZ left top null]. That point is in the page's own
 * coordinates, so with the page turned (/Rotate) it's another corner of its box.
 */
function destination(context, page, at) {
  if (at) return context.obj([page.ref, PDFName.of(at[0]), ...at.slice(1).map((v) => (v === null ? null : PDFNumber.of(v)))]);
  const { x, y, width, height } = page.getCropBox();
  const corner = {
    0: [x, y + height],
    90: [x, y],
    180: [x + width, y],
    270: [x + width, y + height],
  }[normAngle(page.getRotation().angle)];
  return context.obj([page.ref, 'XYZ', ...corner, null]);
}
