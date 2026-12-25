// Pages with something erased, in the PDFs made from them. Painting over it would leave
// it in the file, to be found by selecting the text or opening the PDF in an editor. So
// the page is made anew: a picture of it as it looks with that erased, and over it, unseen,
// the text of the rest, to search and copy. Nothing else of the page goes into the PDF but
// its form fields, and its links and comments where nothing was erased.

import { PDFName, PDFRawStream, PDFString } from '../vendor/pdf-lib.esm.min.js';
import { paintMarks, touches } from './erase.js';
import { imageLayout } from './geometry.js';
import { renderPage } from './render.js';
import { bilevelImageStream } from './photo.js';
import { canvasToBlob } from './util.js';

const DPI = 300;
const KEPT = ['Type', 'Parent', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'UserUnit', 'Annots', 'Tabs', 'Trans', 'Dur'];

/** Make a page copied into a PDF (see copyPdfPages) anew, without what was erased on it. */
export async function flattenPage(doc, copy, page, source) {
  const pdfPage = await source.pdf.getPage(page.index + 1);
  const canvas = await renderPage(page, { scale: DPI / 72, rotation: -pdfPage.rotate, bare: true });
  const picture = await embedCanvas(doc, canvas);
  const [x1, y1, x2, y2] = pdfPage.view;
  const text = textLeft(await pdfPage.getTextContent(), page, pdfPage.getViewport({ scale: 1 }));
  const content = `q ${numbers(x2 - x1, 0, 0, y2 - y1, x1, y1)} cm /Page Do Q\n${text}`;

  const { context } = doc;
  for (const key of copy.node.keys()) if (!KEPT.includes(key.decodeText())) copy.node.delete(key);
  const resources = { XObject: { Page: picture } };
  if (text) resources.Font = { Unseen: await unseenFont(doc) };
  copy.node.set(PDFName.of('Resources'), context.obj(resources));
  copy.node.set(PDFName.of('Contents'), context.obj([context.register(context.flateStream(content))]));
}

/** The picture of an image page (see pictures.js) without what was erased on it, for its PDF. */
export async function erasedImage(doc, page, picture) {
  const { bytes, format } = picture.embed;
  const type = format === 'jpg' ? 'image/jpeg' : 'image/png';
  // Its colours as they are in the file, which is how a PDF shows them.
  const image = await createImageBitmap(new Blob([bytes], { type }), { colorSpaceConversion: 'none' });
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0);
  image.close();
  const box = imageLayout(picture.width, picture.height, page.layout);
  ctx.setTransform(canvas.width / box.w, 0, 0, canvas.height / box.h, (-box.x * canvas.width) / box.w, (-box.y * canvas.height) / box.h);
  paintMarks(ctx, page.erased);
  // Black and white stays so: what's erased is white.
  if (format === 'bilevel') {
    const stream = await bilevelImageStream(doc, canvas);
    canvas.width = canvas.height = 0;
    return stream;
  }
  const out = new Uint8Array(await (await canvasToBlob(canvas, type, 0.95)).arrayBuffer());
  canvas.width = canvas.height = 0;
  return format === 'jpg' ? doc.embedJpg(out) : doc.embedPng(out);
}

// ---- The picture ----

/** Put a canvas in a PDF: exactly as it is, or as a JPEG where that's much smaller (photos and scans). */
async function embedCanvas(doc, canvas) {
  const { width, height } = canvas;
  const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.92);
  const { rows, colours } = imageRows(canvas.getContext('2d').getImageData(0, 0, width, height));
  canvas.width = canvas.height = 0;
  const exact = await deflate(rows);
  const image = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8 };
  const isExact = exact.length <= jpeg.size * 1.2;
  if (isExact) {
    Object.assign(image, {
      ColorSpace: colours === 1 ? 'DeviceGray' : 'DeviceRGB',
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: colours, BitsPerComponent: 8, Columns: width },
    });
  } else Object.assign(image, { ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' });
  const data = isExact ? exact : new Uint8Array(await jpeg.arrayBuffer());
  return doc.context.register(PDFRawStream.of(doc.context.obj(image), data));
}

/** Pixels as a PNG has them, each row as what changes from the one above: { rows, colours }, with 1 colour if all are gray. */
function imageRows({ data, width, height }) {
  let gray = true;
  for (let i = 0; gray && i < data.length; i += 4) gray = data[i] === data[i + 1] && data[i] === data[i + 2];
  const colours = gray ? 1 : 3;
  const rows = new Uint8Array((width * colours + 1) * height);
  const above = width * 4;
  let at = 0;
  for (let y = 0, i = 0; y < height; y++) {
    rows[at++] = 2; // "Up"
    for (let x = 0; x < width; x++, i += 4) {
      for (let c = 0; c < colours; c++) rows[at++] = data[i + c] - (y ? data[i + c - above] : 0);
    }
  }
  return { rows, colours };
}

const deflate = async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

// ---- The text ----

/**
 * Drawing instructions for the text of a page, unseen, where it is on the page. Each
 * piece of text goes in whole or, if any of it may have been erased, not at all: what's
 * erased mustn't be left here because a letter was thought to be a little to one side.
 */
function textLeft({ items }, page, viewport) {
  const lines = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [a, b, c, d, x, y] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    const down = item.dir === 'ttb';
    const length = down ? item.height : item.width;
    if (!size || !length) continue;
    const angle = Math.atan2(b, a) - (down ? Math.PI / 2 : 0);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // Generous: letters can reach out of their line.
    const [low, high] = down ? [-1, 1] : [-0.4, 1.2];
    const corners = [[0, low], [length, low], [0, high], [length, high]].map(([along, up]) =>
      viewport.convertToViewportPoint(x + along * cos - up * size * sin, y + along * sin + up * size * cos));
    const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    if (touches(page.erased, { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top }, size / 4)) continue;

    const text = item.dir === 'rtl' ? [...item.str].reverse().join('') : item.str;
    let codes = '';
    for (let i = 0; i < text.length; i++) codes += text.charCodeAt(i).toString(16).padStart(4, '0');
    const stretch = (length / (text.length * size * GLYPH_WIDTH)) * 100;
    lines.push(`/Unseen ${numbers(size)} Tf ${numbers(stretch)} Tz ${numbers(cos, sin, -sin, cos, x, y)} Tm <${codes}> Tj`);
  }
  return lines.length ? `BT 3 Tr\n${lines.join('\n')}\nET\n` : '';
}

const numbers = (...values) => values.map((v) => String(Number(v.toFixed(4)))).join(' ');

// A font of one empty glyph, which stands for every character: its codes are UTF-16.
const GLYPH_WIDTH = 0.5;
const FONT_FILE =
  'AAEAAAAKAIAAAwAgT1MvMkT/RHgAAAEoAAAAYGNtYXAADABzAAABkAAAADRnbHlmAAAAAAAAAcwAAAABaGVhZF8WQOAAAACsAAAANmhoZWEDIgEuAAAA5AAAACRobXR4Af' +
  'QAAAAAAYgAAAAGbG9jYQAAAAAAAAHEAAAABm1heHAAAwACAAABCAAAACBuYW1l9ssctwAAAdAAAAB1cG9zdAADAAAAAAJIAAAAIAABAAAAAQAAZYdVl18PPPUAAwPoAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwACAAAAAAAAAAEAAAMg/zgAAAH0AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAAAAAAAAAAAAgAAAAAAAAAAAAAAAA' +
  'AAAAAAAwH0AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAACAAIAMgAAAAAAMgAMgAAAAAAAAAAAAAAAAAAAAg' +
  'AAAB9AAAAAAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAAIP//AAAAIP///+EAAQAAAAAAAAAAAAAAAAAAAAAAAAAGAE4AAQAAAAAAAQAGAAAAAQAAAA' +
  'AAAgAHAAYAAQAAAAAABgAGAAAAAwABBAkAAQAMAA0AAwABBAkAAgAOABkAAwABBAkABgAMAA1VbnNlZW5SZWd1bGFyAFUAbgBzAGUAZQBuAFIAZQBnAHUAbABhAHIAAAAA' +
  'AwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

const fonts = new WeakMap(); // by document

function unseenFont(doc) {
  if (!fonts.has(doc)) fonts.set(doc, makeFont(doc));
  return fonts.get(doc);
}

async function makeFont({ context }) {
  const stream = (data, extra = {}) => context.register(context.flateStream(data, extra));
  const file = Uint8Array.from(atob(FONT_FILE), (c) => c.charCodeAt(0));
  const glyphs = new Uint8Array(2 * 65536);
  for (let i = 1; i < glyphs.length; i += 2) glyphs[i] = 1;
  const pages = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0')).map((h) => `<${h}00> <${h}ff> <${h}00>`);
  const ranges = [];
  for (let i = 0; i < pages.length; i += 100) {
    const some = pages.slice(i, i + 100);
    ranges.push(`${some.length} beginbfrange\n${some.join('\n')}\nendbfrange`);
  }
  const toUnicode = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <ffff>
endcodespacerange
${ranges.join('\n')}
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
  const descriptor = context.register(context.obj({
    Type: 'FontDescriptor', FontName: 'Unseen', Flags: 4, FontBBox: [0, -200, 500, 800],
    ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 800, StemV: 80, FontFile2: stream(file, { Length1: file.length }),
  }));
  const system = { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 };
  const descendant = context.register(context.obj({
    Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Unseen', CIDSystemInfo: system, FontDescriptor: descriptor,
    DW: GLYPH_WIDTH * 1000, CIDToGIDMap: stream(glyphs),
  }));
  return context.register(context.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'Unseen', Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: stream(toUnicode),
  }));
}
