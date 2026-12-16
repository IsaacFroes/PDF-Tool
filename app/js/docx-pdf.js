// .docx documents made into PDFs by PDF Tool itself, in this page, the same on
// every computer: nothing else needs to be installed.
//
//   1. docx-preview (vendor/) lays the document out as a web page, out of sight,
//      with fonts that come with PDF Tool standing in for the document's own
//      (Carlito for Calibri, Caladea for Cambria, Liberation for Arial, Times New
//      Roman and Courier New, which take the same room), so the layout doesn't
//      depend on the fonts this computer has;
//   2. PDF Tool splits it into pages, and fills in page numbers;
//   3. each page is drawn into the PDF from where the browser placed things: the
//      text, as text, with those fonts embedded; images; shading and borders; links.
// The layout is close to Word's, but not always the same.

import {
  PDFDocument, PDFName, PDFString, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath,
  setCharacterSpacing, setCharacterSqueeze,
} from '../vendor/pdf-lib.esm.min.js';
import { t } from './i18n.js';

const CLASS = 'pdftool-docx';
const PX = 0.75; // points in a CSS pixel

// ---- Fonts ----

/** The fonts that come with PDF Tool: their files, regular, bold, italic and bold italic. */
const FONTS = {
  carlito: ['Carlito-Regular', 'Carlito-Bold', 'Carlito-Italic', 'Carlito-BoldItalic'],
  caladea: ['Caladea-Regular', 'Caladea-Bold', 'Caladea-Italic', 'Caladea-BoldItalic'],
  sans: ['LiberationSans-Regular', 'LiberationSans-Bold', 'LiberationSans-Italic', 'LiberationSans-BoldItalic'],
  serif: ['LiberationSerif-Regular', 'LiberationSerif-Bold', 'LiberationSerif-Italic', 'LiberationSerif-BoldItalic'],
  mono: ['LiberationMono-Regular', 'LiberationMono-Bold', 'LiberationMono-Italic', 'LiberationMono-BoldItalic'],
};
/** Where a character missing from a font is looked for. */
const FALLBACKS = ['sans', 'serif', 'carlito', 'mono'];

const KNOWN = {
  carlito: ['calibri', 'calibri light', 'carlito', 'aptos', 'aptos display', 'aptos narrow'],
  caladea: ['cambria', 'cambria math', 'caladea'],
  mono: ['courier new', 'courier', 'consolas', 'cousine', 'liberation mono', 'lucida console', 'lucida sans typewriter', 'monaco', 'menlo', 'monospace'],
  serif: ['times new roman', 'times', 'tinos', 'liberation serif', 'georgia', 'garamond', 'book antiqua', 'palatino linotype', 'palatino',
    'constantia', 'century schoolbook', 'bookman old style', 'century', 'baskerville old face', 'bodoni mt', 'perpetua', 'serif'],
};

/** Which of PDF Tool's fonts stands in for a font name. */
function fontFor(name) {
  const n = name.toLowerCase();
  for (const [key, names] of Object.entries(KNOWN)) if (names.includes(n)) return key;
  if (/mono|code|courier|console|typewriter/.test(n)) return 'mono';
  if (/(^|[^a-z])serif|times|roman|garamond|georgia|antiqua|palatino|minion|baskerville|bodoni|book|schoolbook|caslon|didot|cambria/.test(n) && !/sans/.test(n)) return 'serif';
  return 'sans';
}

const SYMBOL_FONTS = /^(symbol|wingdings( 2| 3)?|webdings)$/i;
/** Symbol fonts' characters (Word bullets) as ordinary ones that PDF Tool's fonts have. */
const SYMBOLS = {
  0xf0b7: '•', 0xf0a7: '▪', 0xf06e: '■', 0xf06c: '●', 0xf0a8: '◆', 0xf076: '◆', 0xf0d8: '►', 0xf0e8: '►', 0xf0f0: '►',
  0xf071: '□', 0xf0fc: '√', 0xf0fe: '√', 0xf0a1: '○', 0xf02d: '–', 0xf0de: '►', 0xf0d2: '►', 0xf0b2: '◊',
};
const fromSymbolFont = (text) =>
  text.replace(/[-]/g, (c) => SYMBOLS[c.charCodeAt(0)] ?? (c.charCodeAt(0) >= 0xf020 && c.charCodeAt(0) < 0xf07f ? String.fromCharCode(c.charCodeAt(0) - 0xf000) : '•'));

const fontBytes = new Map(); // file -> Promise<ArrayBuffer>
const loadFile = (file) => {
  if (!fontBytes.has(file)) {
    fontBytes.set(file, fetch(new URL(`../vendor/fonts/${file}.ttf`, import.meta.url)).then((r) => {
      if (!r.ok) throw new Error(t('PDF Tool’s document converter couldn’t be loaded.'));
      return r.arrayBuffer();
    }));
  }
  return fontBytes.get(file);
};
const fileOf = (key, bold, italic) => FONTS[key][(bold ? 1 : 0) + (italic ? 2 : 0)];

/**
 * Font names made to use PDF Tool's fonts in this page, for as long as a
 * document is being converted: { add(names), has(name), remove() }.
 */
function fontAliases() {
  const faces = [];
  const names = new Set();
  return {
    async add(list) {
      for (const name of list) {
        const n = name.toLowerCase();
        if (names.has(n) || /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|inherit|initial)$/.test(n)) continue;
        names.add(n);
        const key = SYMBOL_FONTS.test(name) ? 'sans' : fontFor(name);
        for (const bold of [false, true]) {
          for (const italic of [false, true]) {
            const face = new FontFace(name, await loadFile(fileOf(key, bold, italic)), { weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal' });
            await face.load();
            document.fonts.add(face);
            faces.push(face);
          }
        }
      }
    },
    has: (name) => names.has(name.toLowerCase()) || /^(serif|sans-serif|monospace)$/i.test(name),
    remove() {
      for (const face of faces) document.fonts.delete(face);
    },
  };
}

/** The first font name in a CSS font-family list. */
function firstFamily(list) {
  const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(list ?? '');
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

// ---- The document as a page ----

/** The .docx in data as a PDF (bytes). */
export async function docxToPdf(data) {
  await Promise.all([loadScript('docx-preview.min.js', 'docx'), loadScript('fontkit.umd.min.js', 'fontkit')]);
  const zip = await window.JSZip.loadAsync(data);
  await markPageNumbers(zip);
  const docx = await zip.generateAsync({ type: 'uint8array' });

  const aliases = fontAliases();
  const host = document.createElement('div');
  // Laid out at its real size, out of sight, and apart from this page's own styles.
  host.style.cssText = 'position:fixed;left:-30000px;top:0;pointer-events:none;contain:layout style;'; // seen, so its visibility counts
  const root = host.attachShadow({ mode: 'open' });
  document.body.append(host);
  try {
    await aliases.add([...(await documentFonts(zip)), 'Times New Roman']);
    const spaced = await contextualStyles(zip);
    let body = await render(docx, root, spaced);
    // Fonts the document names that weren't found beforehand: add them and lay it out again.
    const missing = usedFonts(body).filter((name) => !aliases.has(name));
    if (missing.length) {
      await aliases.add(missing);
      body = await render(docx, root, spaced);
    }
    const pages = paginate(body, root);
    fillPageNumbers(pages);
    await document.fonts.ready;
    return await drawPdf(pages, aliases);
  } finally {
    host.remove();
    aliases.remove();
  }
}

async function render(docx, root, spaced) {
  root.replaceChildren();
  const base = document.createElement('style');
  base.textContent = `
:host { all: initial; display: block; }
.wrap { font-family: "Times New Roman"; color: #000; background: #fff; }
.wrap * { font-kerning: none !important; font-variant-ligatures: none !important; font-feature-settings: "liga" 0, "clig" 0, "kern" 0 !important; }
.pdftool-nomarker::before { content: none !important; }
.${CLASS}-wrapper { background: none !important; padding: 0 !important; display: block !important; }`;
  const styles = document.createElement('div');
  const body = document.createElement('div');
  body.className = 'wrap';
  root.append(base, styles, body);
  await window.docx.renderAsync(docx, body, styles, {
    className: CLASS,
    inWrapper: true, // its list numbers start counting on the wrapper
    breakPages: true,
    ignoreLastRenderedPageBreak: false,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    renderComments: false,
    // "altChunk" parts are web pages inside the document: never load them (their scripts
    // would run as PDF Tool). index.html's Content-Security-Policy blocks them too.
    renderAltChunks: false,
    useBase64URL: true,
    experimental: true,
  });
  // A document can leave out its page size and margins: then A4 and 2.54 cm, as in Word.
  for (const { style } of body.querySelectorAll(`section.${CLASS}`)) {
    if (!style.width) [style.width, style.minHeight] = ['210mm', '297mm'];
    if (!style.paddingLeft) style.padding = '25.4mm';
  }
  await Promise.all([...body.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
  contextualSpacing(body, spaced);
  markers(body);
  await document.fonts.ready;
  return body.querySelector(`.${CLASS}-wrapper`) ?? body;
}

/** The fonts the document names: in its font table and its theme. */
async function documentFonts(zip) {
  const names = new Set();
  for (const [path, re] of [['word/fontTable.xml', /<w:font\s[^>]*w:name="([^"]+)"/g], ['word/theme/theme1.xml', /<a:latin\s[^>]*typeface="([^"]+)"/g]]) {
    const xml = await zip.file(path)?.async('string');
    if (xml) for (const m of xml.matchAll(re)) if (m[1]) names.add(decodeXml(m[1]));
  }
  return [...names];
}

const decodeXml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function usedFonts(body) {
  const names = new Set();
  for (const el of body.querySelectorAll('*')) names.add(firstFamily(getComputedStyle(el).fontFamily));
  names.delete('');
  return [...names];
}

// ---- Spacing ----

/**
 * The classes docx-preview gives paragraphs whose style leaves out the space
 * between paragraphs of that same style (Word's contextual spacing, used in lists).
 */
async function contextualStyles(zip) {
  const xml = await zip.file('word/styles.xml')?.async('string');
  if (!xml) return new Set();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const styles = new Map();
  for (const style of doc.getElementsByTagNameNS(W, 'style')) {
    if (style.getAttributeNS(W, 'type') !== 'paragraph') continue;
    const own = [...style.getElementsByTagNameNS(W, 'contextualSpacing')][0];
    const based = [...style.getElementsByTagNameNS(W, 'basedOn')][0];
    styles.set(style.getAttributeNS(W, 'styleId'), {
      own: own ? !/^(0|false|off)$/.test(own.getAttributeNS(W, 'val') ?? '') : null,
      based: based?.getAttributeNS(W, 'val') ?? null,
    });
  }
  const on = (id, depth = 0) => {
    const s = styles.get(id);
    if (!s || depth > 20) return false;
    return s.own ?? on(s.based, depth + 1);
  };
  const classes = new Set();
  for (const id of styles.keys()) if (on(id)) classes.add(`${CLASS}_${id.replace(/[ .]+/g, '-').replace(/[&]+/g, 'and').toLowerCase()}`);
  return classes;
}

function contextualSpacing(body, classes) {
  if (!classes.size) return;
  for (const p of body.querySelectorAll('p')) {
    const next = p.nextElementSibling;
    if (next?.tagName !== 'P') continue;
    if ([...p.classList].some((c) => classes.has(c) && next.classList.contains(c))) {
      p.style.marginBottom = '0';
      next.style.marginTop = '0';
    }
  }
}

// ---- List numbers and bullets ----

/**
 * Turn the numbers and bullets of lists, which docx-preview writes as CSS
 * (::before, with counters), into text in the page, which PDF Tool can draw.
 */
function markers(body) {
  const counters = new Map();
  const parse = (value) => {
    const out = [];
    for (const m of (value ?? 'none').matchAll(/(-?[_a-zA-Z][\w-]*)(?:\s+(-?\d+))?/g)) if (m[1] !== 'none') out.push([m[1], m[2] === undefined ? null : Number(m[2])]);
    return out;
  };
  const apply = (style) => {
    for (const [name, n] of parse(style.counterReset)) counters.set(name, n ?? 0);
    for (const [name, n] of parse(style.counterSet)) counters.set(name, n ?? 0);
    for (const [name, n] of parse(style.counterIncrement)) counters.set(name, (counters.get(name) ?? 0) + (n ?? 1));
  };
  for (const el of body.querySelectorAll('*')) {
    apply(getComputedStyle(el));
    const before = getComputedStyle(el, '::before');
    const content = before.content;
    if (!content || content === 'none' || content === 'normal') continue;
    apply(before);
    let text = contentText(content, counters);
    if (text === null) continue;
    const span = document.createElement('span');
    for (const prop of MARKER_STYLE) span.style.setProperty(prop, before.getPropertyValue(prop));
    if (SYMBOL_FONTS.test(firstFamily(before.fontFamily))) {
      text = fromSymbolFont(text);
      span.style.fontFamily = '"Times New Roman"';
    }
    // A tab after the number or bullet: the text starts at the paragraph's
    // indent when it hangs, as in Word, or else at the next tab stop.
    if (text.endsWith('\t')) {
      const indent = parseFloat(getComputedStyle(el).textIndent) || 0;
      if (indent < 0) {
        text = text.slice(0, -1);
        span.style.display = 'inline-block';
        span.style.minWidth = `${-indent}px`;
        span.style.textIndent = '0'; // it would get the paragraph's otherwise
      } else {
        span.style.whiteSpace = 'pre';
        span.style.tabSize = '48px'; // Word's default tab stops, every half inch
      }
    }
    span.textContent = text;
    span.className = 'pdftool-marker';
    el.classList.add('pdftool-nomarker');
    el.prepend(span);
  }
}

const MARKER_STYLE = [
  'display', 'font-family', 'font-size', 'font-weight', 'font-style', 'color', 'background-color', 'background-image', 'background-size',
  'background-repeat', 'background-position', 'width', 'min-width', 'height', 'padding-left', 'padding-right', 'margin-left', 'margin-right',
  'white-space', 'tab-size', 'text-decoration', 'vertical-align', 'letter-spacing', 'text-transform',
];

/** The text of a computed CSS content value, with counters' values; null when it's an image or something else. */
function contentText(content, counters) {
  let out = '';
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|counters?\(\s*([\w-]+)\s*(?:,\s*"[^"]*"\s*)?(?:,\s*([\w-]+)\s*)?\))/gy;
  let m;
  while ((m = re.exec(content))) {
    if (m[3]) out += formatCounter(counters.get(m[3]) ?? 0, m[4] ?? 'decimal');
    else out += unescapeCss(m[1] ?? m[2]);
    if (re.lastIndex >= content.length) return out;
  }
  return re.lastIndex === 0 && !out ? null : out;
}

const unescapeCss = (s) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, c) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : c));

function formatCounter(n, style) {
  const alpha = (k, a) => {
    let s = '';
    for (let x = k; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(a + ((x - 1) % 26)) + s;
    return s || String(k);
  };
  const roman = (k) => {
    if (k <= 0 || k >= 4000) return String(k);
    let s = '';
    for (const [v, r] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) {
      for (; k >= v; k -= v) s += r;
    }
    return s;
  };
  switch (style) {
    case 'lower-alpha': case 'lower-latin': return alpha(n, 97);
    case 'upper-alpha': case 'upper-latin': return alpha(n, 65);
    case 'lower-roman': return roman(n);
    case 'upper-roman': return roman(n).toUpperCase();
    case 'decimal-leading-zero': return n < 10 && n >= 0 ? `0${n}` : String(n);
    case 'disc': return '•';
    case 'circle': return '○';
    case 'square': return '▪';
    case 'none': return '';
    default: return String(n);
  }
}

// ---- Pages ----

const PAGE_TOKEN = '';
const PAGES_TOKEN = '';

/**
 * Mark where page numbers go (PAGE fields, and NUMPAGES and SECTIONPAGES for
 * the number of pages), in the headers, footers and body: docx-preview shows
 * whatever number Word last saved there.
 */
async function markPageNumbers(zip) {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const parts = Object.keys(zip.files).filter((p) => /^word\/(header\d*|footer\d*|document)\.xml$/.test(p));
  for (const path of parts) {
    const xml = await zip.file(path).async('string');
    if (!/PAGE/.test(xml)) continue;
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) continue;
    let changed = false;
    const tokenFor = (instr) => (/^\s*PAGE\b/i.test(instr) ? PAGE_TOKEN : /^\s*(NUMPAGES|SECTIONPAGES)\b/i.test(instr) ? PAGES_TOKEN : null);
    const setResult = (texts, token) => {
      texts.forEach((t, i) => (t.textContent = i ? '' : token));
      changed = true;
    };
    // Simple fields: their runs, with the number.
    for (const field of [...doc.getElementsByTagNameNS(W, 'fldSimple')]) {
      const token = tokenFor(field.getAttributeNS(W, 'instr') ?? '');
      const texts = [...field.getElementsByTagNameNS(W, 't')];
      if (token && texts.length) setResult(texts, token);
      field.replaceWith(...field.childNodes);
      changed = true;
    }
    // Complex fields: begin, instruction, separate, the number, end.
    let state = null;
    for (const node of [...doc.getElementsByTagNameNS(W, '*')]) {
      if (node.localName === 'fldChar') {
        const type = node.getAttributeNS(W, 'fldCharType');
        if (type === 'begin') state = { instr: '', texts: [], result: false };
        else if (type === 'separate' && state) state.result = true;
        else if (type === 'end' && state) {
          const token = tokenFor(state.instr);
          if (token && state.texts.length) setResult(state.texts, token);
          state = null;
        }
      } else if (state && node.localName === 'instrText' && !state.result) {
        state.instr += node.textContent;
      } else if (state?.result && node.localName === 't') {
        state.texts.push(node);
      }
    }
    if (changed) zip.file(path, new XMLSerializer().serializeToString(doc));
  }
}

function fillPageNumbers(pages) {
  pages.forEach((page, i) => {
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.data.includes(PAGE_TOKEN) || node.data.includes(PAGES_TOKEN)) {
        node.data = node.data.replaceAll(PAGE_TOKEN, String(i + 1)).replaceAll(PAGES_TOKEN, String(pages.length));
      }
    }
  });
}

/** The document's pages, split where their content runs past the bottom margin. */
function paginate(body, root) {
  const pages = [];
  for (let page = body.querySelector(`:scope > section.${CLASS}`); page; page = page.nextElementSibling) {
    if (!page.matches(`section.${CLASS}`)) continue;
    page.style.height = page.style.minHeight || '297mm';
    page.style.overflow = 'hidden';
    page.style.margin = '0';
    page.style.boxShadow = 'none';
    const next = splitPage(page, lengthInPixels(page.style.height, root));
    if (next) page.after(next);
    pages.push(page);
  }
  return pages;
}

/**
 * Move what doesn't fit on a page (its content past the bottom margin) to a new
 * page with the same size, margins, header and footer, which is returned; null
 * when it all fits. Paragraphs move whole; tables are split between rows.
 */
function splitPage(page, height) {
  const style = getComputedStyle(page);
  const limit = page.getBoundingClientRect().top + height - parseFloat(style.paddingBottom) + 0.5;
  const blocks = [];
  for (const article of page.querySelectorAll(':scope > article')) for (const child of article.children) blocks.push({ article, child });
  let cut = blocks.findIndex(({ child }) => child.getBoundingClientRect().bottom > limit);
  if (cut < 0) return null;

  const moved = [];
  const first = blocks[cut];
  const rest = first.child.tagName === 'TABLE' ? splitTable(first.child, limit) : null;
  if (rest) {
    moved.push({ article: first.article, child: rest });
    cut++;
  } else if (cut === 0 || (cut === 1 && isEmpty(blocks[0].child))) {
    // Taller than a page on its own: it stays, cut off at the page's end.
    cut = blocks.findIndex(({ child }, i) => i > cut);
    if (cut < 0) return null;
  }
  moved.push(...blocks.slice(cut));

  const next = page.cloneNode(false);
  const header = page.querySelector(':scope > header');
  const footer = page.querySelector(':scope > footer');
  if (header) next.append(header.cloneNode(true));
  let into = null;
  let from = null;
  for (const { article, child } of moved) {
    if (article !== from) {
      into = article.cloneNode(false);
      next.append(into);
      from = article;
    }
    into.append(child);
  }
  if (footer) next.append(footer.cloneNode(true));
  return next;
}

/** The rows of a table from the first that doesn't fit, as a table of their own; null if none fit. */
function splitTable(table, limit) {
  const rows = [...table.rows];
  const k = rows.findIndex((row) => row.getBoundingClientRect().bottom > limit);
  if (k <= 0) return null;
  const rest = table.cloneNode(false);
  for (const part of table.querySelectorAll(':scope > colgroup')) rest.append(part.cloneNode(true));
  let section = null;
  for (const row of rows.slice(k)) {
    if (section?.source !== row.parentElement) {
      section = { source: row.parentElement, el: row.parentElement.cloneNode(false) };
      rest.append(section.el);
    }
    section.el.append(row);
  }
  return rest;
}

const isEmpty = (el) => !el.textContent.trim() && !el.querySelector('img, svg, table');

/** A CSS length, such as "841.9pt", in pixels. */
function lengthInPixels(length, root) {
  const probe = document.createElement('div');
  probe.style.height = length;
  root.append(probe);
  const px = probe.getBoundingClientRect().height;
  probe.remove();
  return px;
}

// ---- Drawing the PDF ----

async function drawPdf(pages, aliases) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(window.fontkit);
  const fonts = new Map(); // file -> { font (pdf-lib), face (fontkit) }
  const fontOf = async (key, bold, italic) => {
    const file = fileOf(key, bold, italic);
    if (!fonts.has(file)) {
      const bytes = new Uint8Array(await loadFile(file));
      const font = await pdf.embedFont(bytes, { subset: true, features: { liga: false, clig: false, calt: false, kern: false } });
      fonts.set(file, { font, face: window.fontkit.create(bytes) });
    }
    return fonts.get(file);
  };
  const images = new Map(); // src -> Promise<PDFImage | null>
  const baselines = new Map();

  for (const page of pages) {
    const box = page.getBoundingClientRect();
    const pdfPage = pdf.addPage([box.width * PX, box.height * PX]);
    const H = box.height;
    const X = (x) => (x - box.left) * PX;
    const Y = (y) => (H - (y - box.top)) * PX;
    const inPage = (r) => r.width > 0 && r.height > 0 && r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right;
    const fillRect = (x, y, w, h, color) => pdfPage.drawRectangle({ x: X(x), y: Y(y + h), width: w * PX, height: h * PX, color });
    let current = null; // the font set on the page: pdf-lib adds the font to the page each time it changes
    const elements = [page, ...page.querySelectorAll('*')].filter((el) => !el.closest('svg') || el.tagName.toLowerCase() === 'svg');

    // Shading and borders, in the order they're painted.
    for (const el of elements) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility !== 'visible') continue;
      const bg = color(cs.backgroundColor);
      if (bg && !(el === page && isWhite(bg))) for (const r of el.getClientRects()) if (inPage(r)) fillRect(r.left, r.top, r.width, r.height, bg);
      const r = el.getBoundingClientRect();
      if (!inPage(r) && !(r.width > 0 || r.height > 0)) continue;
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const w = parseFloat(cs.getPropertyValue(`border-${side}-width`));
        const kind = cs.getPropertyValue(`border-${side}-style`);
        const c = color(cs.getPropertyValue(`border-${side}-color`));
        if (!(w > 0) || !c || kind === 'none' || kind === 'hidden') continue;
        const horizontal = side === 'top' || side === 'bottom';
        const at = side === 'top' ? r.top + w / 2 : side === 'bottom' ? r.bottom - w / 2 : side === 'left' ? r.left + w / 2 : r.right - w / 2;
        const dash = kind === 'dashed' ? [w * 3 * PX, w * 2 * PX] : kind === 'dotted' ? [w * PX, w * PX] : undefined;
        pdfPage.drawLine({
          start: horizontal ? { x: X(r.left), y: Y(at) } : { x: X(at), y: Y(r.top) },
          end: horizontal ? { x: X(r.right), y: Y(at) } : { x: X(at), y: Y(r.bottom) },
          thickness: w * PX,
          color: c,
          dashArray: dash,
        });
      }
    }

    // Pictures.
    for (const el of elements) {
      const tag = el.tagName.toLowerCase();
      if (tag !== 'img' && tag !== 'svg') continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.visibility !== 'visible' || !inPage(r)) continue;
      const key = tag === 'img' ? el.currentSrc || el.src : null;
      let image;
      if (key) {
        if (!images.has(key)) images.set(key, embedImage(pdf, el));
        image = await images.get(key);
      } else {
        image = await embedSvg(pdf, el, r);
      }
      if (!image) continue;
      const clipTo = clipBox(el, page);
      pdfPage.pushOperators(pushGraphicsState());
      if (clipTo) pdfPage.pushOperators(rectangle(X(clipTo.left), Y(clipTo.bottom), clipTo.width * PX, clipTo.height * PX), clip(), endPath());
      pdfPage.drawImage(image, { x: X(r.left), y: Y(r.bottom), width: r.width * PX, height: r.height * PX });
      pdfPage.pushOperators(popGraphicsState());
    }

    // Text.
    const range = document.createRange();
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement.closest('svg, style, script') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/\S/.test(node.data)) continue;
      const el = node.parentElement;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'visible') continue;
      const ink = color(cs.color);
      if (!ink) continue;
      const family = firstFamily(cs.fontFamily);
      const key = SYMBOL_FONTS.test(family) ? 'sans' : fontFor(family);
      const bold = (parseInt(cs.fontWeight, 10) || 400) >= 600;
      const italic = cs.fontStyle !== 'normal';
      const size = parseFloat(cs.fontSize);
      const spacing = parseFloat(cs.letterSpacing) || 0;
      const main = await fontOf(key, bold, italic);
      const ratio = baselineRatio(family, cs, baselines, page);
      const symbol = SYMBOL_FONTS.test(family);

      for (const m of node.data.matchAll(/\S+/g)) {
        // A word in pieces each font can draw.
        let text = transform(symbol ? fromSymbolFont(m[0]) : m[0], cs.textTransform);
        if (text.length !== m[0].length) text = m[0];
        const pieces = [];
        for (let i = 0; i < text.length; ) {
          const cp = text.codePointAt(i);
          const n = cp > 0xffff ? 2 : 1;
          let use = main.face.hasGlyphForCodePoint(cp) ? main : null;
          for (const k of FALLBACKS) {
            if (use) break;
            const f = await fontOf(k, bold, italic);
            if (f.face.hasGlyphForCodePoint(cp)) use = f;
          }
          const last = pieces.at(-1);
          if (last && last.font === use) last.end += n;
          else pieces.push({ font: use, start: i, end: i + n });
          i += n;
        }
        for (const piece of pieces) {
          if (!piece.font) continue; // a character none of the fonts has
          range.setStart(node, m.index + piece.start);
          range.setEnd(node, m.index + piece.end);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0);
          if (!rects.length) continue;
          const chunk = text.slice(piece.start, piece.end);
          if (rects.length === 1) drawWord(chunk, rects[0], piece.font.font);
          else for (let i = 0; i < chunk.length; i++) {
            // Broken across lines: one character at a time.
            range.setStart(node, m.index + piece.start + i);
            range.setEnd(node, m.index + piece.start + i + 1);
            const r = range.getBoundingClientRect();
            if (r.width > 0) drawWord(chunk[i], r, piece.font.font);
          }
        }
      }

      function drawWord(word, r, font) {
        if (!inPage(r)) return;
        const baseline = r.top + ratio * size;
        const natural = font.widthOfTextAtSize(word, size * PX) + spacing * PX * word.length;
        const squeeze = natural > 0 ? Math.max(50, Math.min(200, ((r.width * PX) / natural) * 100)) : 100;
        const ops = [];
        if (Math.abs(squeeze - 100) > 0.5) ops.push(setCharacterSqueeze(squeeze));
        if (spacing) ops.push(setCharacterSpacing(spacing * PX));
        if (ops.length) pdfPage.pushOperators(pushGraphicsState(), ...ops);
        if (font !== current) pdfPage.setFont((current = font));
        pdfPage.drawText(word, { x: X(r.left), y: Y(baseline), size: size * PX, color: ink });
        if (ops.length) pdfPage.pushOperators(popGraphicsState());
      }

      // Underlines and strikethroughs, across the spaces between words too.
      const lines = decorations(el);
      if (lines.length) {
        const from = node.data.search(/\S/);
        const to = node.data.length - (node.data.length - node.data.trimEnd().length);
        range.setStart(node, from);
        range.setEnd(node, to);
        const upm = main.face.unitsPerEm;
        const thick = Math.max(0.5, ((main.face.underlineThickness || upm / 14) / upm) * size * PX);
        for (const r of range.getClientRects()) {
          if (!inPage(r) || !r.width) continue;
          const baseline = r.top + ratio * size;
          for (const line of lines) {
            const offsets = line.kind === 'underline' ? [-(main.face.underlinePosition || -upm / 10) / upm * size]
              : line.kind === 'line-through' ? [-0.3 * size] : [-0.85 * size];
            if (line.double) offsets.push(offsets[0] + thick / PX * 2);
            for (const dy of offsets) {
              pdfPage.drawLine({ start: { x: X(r.left), y: Y(baseline + dy) }, end: { x: X(r.right), y: Y(baseline + dy) }, thickness: thick, color: line.color ?? ink });
            }
          }
        }
      }
    }

    // Links.
    for (const a of page.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (!/^(https?:|mailto:)/i.test(href)) continue;
      for (const r of a.getClientRects()) {
        if (!inPage(r)) continue;
        const link = pdf.context.obj({
          Type: 'Annot', Subtype: 'Link', Rect: [X(r.left), Y(r.bottom), X(r.right), Y(r.top)], Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(href) },
        });
        pdfPage.node.addAnnot(pdf.context.register(link));
      }
    }
  }
  return pdf.save({ addDefaultPage: false });
}

/**
 * Where a font's baseline is, as a fraction of its size below the top of its
 * text: measured here, so it's where the browser put it.
 */
function baselineRatio(family, cs, cache, page) {
  const key = `${family}|${cs.fontWeight}|${cs.fontStyle}`;
  if (!cache.has(key)) {
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;left:0;top:0;white-space:nowrap;line-height:normal;font-family:${cs.fontFamily};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};font-size:100px;`;
    const text = document.createTextNode('Hxg');
    const mark = document.createElement('span');
    mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
    probe.append(text, mark);
    page.append(probe);
    const range = document.createRange();
    range.selectNodeContents(text);
    cache.set(key, (mark.getBoundingClientRect().bottom - range.getBoundingClientRect().top) / 100);
    probe.remove();
  }
  return cache.get(key);
}

function transform(text, how) {
  if (how === 'uppercase') return text.toLocaleUpperCase();
  if (how === 'lowercase') return text.toLocaleLowerCase();
  if (how === 'capitalize') return text.charAt(0).toLocaleUpperCase() + text.slice(1);
  return text;
}

/** The lines through or under an element's text, which it may get from the elements around it. */
function decorations(el) {
  const out = [];
  for (let e = el; e && e.tagName !== 'SECTION'; e = e.parentElement) {
    const cs = getComputedStyle(e);
    const line = cs.textDecorationLine;
    if (line && line !== 'none') {
      for (const kind of ['underline', 'line-through', 'overline']) {
        if (line.includes(kind)) out.push({ kind, color: color(cs.textDecorationColor), double: cs.textDecorationStyle === 'double' });
      }
    }
    if (!cs.display.startsWith('inline')) break;
  }
  return out;
}

/** The part of the page an element is seen in, when something around it cuts it off; else null. */
function clipBox(el, page) {
  let box = null;
  for (let e = el.parentElement; e && e !== page; e = e.parentElement) {
    if (getComputedStyle(e).overflow === 'visible') continue;
    const r = e.getBoundingClientRect();
    box = box
      ? new DOMRect(Math.max(box.left, r.left), Math.max(box.top, r.top), Math.min(box.right, r.right) - Math.max(box.left, r.left), Math.min(box.bottom, r.bottom) - Math.max(box.top, r.top))
      : r;
  }
  return box && box.width > 0 && box.height > 0 ? box : null;
}

function color(css) {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(css ?? '');
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  if (alpha < 0.05) return null;
  return rgb(m[1] / 255, m[2] / 255, m[3] / 255);
}
const isWhite = (c) => c.red > 0.99 && c.green > 0.99 && c.blue > 0.99;

/** A picture in the document, embedded in the PDF; null if it can't be shown. */
async function embedImage(pdf, img) {
  const src = img.currentSrc || img.src;
  const m = /^data:image\/(png|jpe?g);base64,/i.exec(src);
  try {
    if (m) {
      const bytes = Uint8Array.from(atob(src.slice(m[0].length)), (c) => c.charCodeAt(0));
      return /png/i.test(m[1]) ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    }
  } catch {
    /* drawn below instead */
  }
  // Other kinds (GIF, BMP, TIFF…), as PNG, when the browser can show them.
  if (!img.naturalWidth) return null;
  const k = Math.min(1, 3000 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob ? pdf.embedPng(new Uint8Array(await blob.arrayBuffer())) : null;
}

/** A drawing (a shape) in the document, as a picture. */
async function embedSvg(pdf, svg, r) {
  const copy = svg.cloneNode(true);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', r.width);
  copy.setAttribute('height', r.height);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(r.width * 3));
    canvas.height = Math.max(1, Math.round(r.height * 3));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? await pdf.embedPng(new Uint8Array(await blob.arrayBuffer())) : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- Scripts loaded when needed ----

const scripts = new Map();

function loadScript(file, global) {
  if (window[global]) return Promise.resolve();
  if (!scripts.has(file)) {
    scripts.set(file, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL(`../vendor/${file}`, import.meta.url).href;
      script.onload = resolve;
      script.onerror = () => {
        scripts.delete(file);
        reject(new Error(t('PDF Tool’s document converter couldn’t be loaded.')));
      };
      document.head.append(script);
    }));
  }
  return scripts.get(file);
}
