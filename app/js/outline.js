// Bookmarks (the outline a PDF reader shows beside the pages) in the PDFs PDF Tool makes:
// one for each file the pages come from, which takes the reader to where its pages start.
// pdf-lib reads and writes a PDF's objects but has nothing for bookmarks, so they are made
// of those objects, as PDF 1.7 describes them (12.3.3): an /Outlines dictionary in the
// catalog, and a list of items, each with its /Title and the page it goes to (/Dest).

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from '../vendor/pdf-lib.esm.min.js';
import { normAngle, stripExt } from './util.js';

const KEY = Object.fromEntries(
  ['Outlines', 'Type', 'First', 'Last', 'Count', 'Title', 'Parent', 'Prev', 'Next', 'Dest', 'A', 'S', 'D', 'GoTo', 'PageMode', 'UseOutlines']
    .map((name) => [name, PDFName.of(name)]),
);

/**
 * Where each file's pages start in a page list (see store.js): [{ title, pageIndex }],
 * one for each run of pages in a row from the same file, titled with the file's name
 * without its extension. Blank pages belong to no file: they neither get a bookmark nor
 * end a run. sources: the Map of sources by id (state.sources).
 */
export function fileBookmarks(pages, sources) {
  const entries = [];
  let last = null;
  pages.forEach((page, pageIndex) => {
    if (!page.sourceId || page.sourceId === last) return;
    last = page.sourceId;
    entries.push({ title: stripExt(sources.get(page.sourceId)?.name ?? ''), pageIndex });
  });
  return entries;
}

/**
 * Add bookmarks to a pdf-lib document, after any it has: entries is [{ title, pageIndex }]
 * (pageIndex counts from 0). Each one opens its page at the top, at the zoom the reader
 * has. The reader is asked to show the bookmarks when it opens the PDF.
 */
export function addFileBookmarks(doc, entries) {
  const pages = doc.getPages();
  const marks = entries.filter((e) => Number.isInteger(e.pageIndex) && pages[e.pageIndex]);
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

  const before = outlines.get(KEY.Last); // the last bookmark it already has
  const refs = marks.map(() => context.nextRef());
  marks.forEach((mark, k) => {
    const item = context.obj({});
    item.set(KEY.Title, PDFHexString.fromText(mark.title)); // any characters, brackets included
    item.set(KEY.Parent, outlinesRef);
    const prev = k > 0 ? refs[k - 1] : before;
    if (prev instanceof PDFRef) item.set(KEY.Prev, prev);
    if (k < marks.length - 1) item.set(KEY.Next, refs[k + 1]);
    item.set(KEY.Dest, destination(context, pages[mark.pageIndex]));
    context.assign(refs[k], item);
  });

  const last = before instanceof PDFRef ? context.lookup(before) : null;
  if (last instanceof PDFDict) last.set(KEY.Next, refs[0]);
  else outlines.set(KEY.First, refs[0]);
  outlines.set(KEY.Last, refs[refs.length - 1]);
  // How many bookmarks are shown: all of them, as none has others inside it.
  const count = outlines.lookup(KEY.Count);
  outlines.set(KEY.Count, PDFNumber.of((count instanceof PDFNumber && last ? Math.abs(count.asNumber()) : 0) + marks.length));
  catalog.set(KEY.PageMode, KEY.UseOutlines);
}

/**
 * The top of a page, as it's shown, at the zoom in use: [page /XYZ left top null]. The
 * point is in the page's own coordinates, so with the page turned (/Rotate) it's another
 * corner of its box.
 */
function destination(context, page) {
  const { x, y, width, height } = page.getCropBox();
  const corner = {
    0: [x, y + height],
    90: [x, y],
    180: [x + width, y],
    270: [x + width, y + height],
  }[normAngle(page.getRotation().angle)];
  return context.obj([page.ref, 'XYZ', ...corner, null]);
}

/**
 * The bookmarks of a pdf-lib document, the first level of them: [{ title, pageIndex }],
 * to give them to another PDF made of its pages (see compress.js). Bookmarks that go to
 * no page of it, or to a named place, are left out.
 */
export function readBookmarks(doc) {
  const { context, catalog } = doc;
  const outlines = catalog.lookup(KEY.Outlines);
  if (!(outlines instanceof PDFDict)) return [];
  const pageIndex = new Map(doc.getPages().map((page, i) => [page.ref.toString(), i]));
  const entries = [];
  const seen = new Set(); // a damaged list can go round in circles
  for (let ref = outlines.get(KEY.First); ref instanceof PDFRef && !seen.has(ref.toString()); ) {
    seen.add(ref.toString());
    const item = context.lookup(ref);
    if (!(item instanceof PDFDict)) break;
    const title = item.lookup(KEY.Title);
    let dest = item.lookup(KEY.Dest);
    const action = item.lookup(KEY.A);
    if (!dest && action instanceof PDFDict && action.lookup(KEY.S) === KEY.GoTo) dest = action.lookup(KEY.D);
    const page = dest instanceof PDFArray ? dest.get(0) : null;
    const index = page instanceof PDFRef ? pageIndex.get(page.toString()) : undefined;
    if (index !== undefined && (title instanceof PDFHexString || title instanceof PDFString)) {
      entries.push({ title: title.decodeText(), pageIndex: index });
    }
    ref = item.get(KEY.Next);
  }
  return entries;
}
