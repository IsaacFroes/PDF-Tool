// Digital signatures (PAdES baseline B, ETSI.CAdES.detached).
//
// The PDF is prepared here: a signature field, an optional visible stamp, and a
// placeholder for the signature. PDF Tool's local helper (PDF Tool.exe, or
// server.py on Windows; see packaging/signing.cs) receives only the SHA-256
// digest of the bytes being signed and signs it with a certificate installed in
// Windows, one on an ID card such as the Spanish DNIe, or a .pfx/.p12 file.

import { PDFDict, PDFHexString, PDFName, PDFString, StandardFonts } from '../vendor/pdf-lib.esm.min.js';
import { normAngle } from './util.js';

/** Room reserved in the PDF for the signature (a CMS structure with the certificate chain). */
const SIGNATURE_BYTES = 16384;
const BYTE_RANGE_PLACEHOLDER = '[ 0 /********** /********** /********** ]';

export class SignError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SignError';
    this.code = code;
  }
}

const MESSAGES = {
  unsupported: 'Digital signatures need PDF Tool for Windows (PDF Tool.exe).',
  unavailable: "PDF Tool's background helper isn't running. Save your work, then reopen PDF Tool.",
  cancelled: 'Signing was cancelled.',
  pin: 'The PIN is wrong. Careful: the card locks itself after a few wrong attempts.',
  blocked: "The card's PIN is blocked. A DNIe can be unblocked at a DNIe update point (PAD) at a police station that issues them.",
  card: "The card couldn't be read. Check that the reader is connected and the card is inserted, then try again.",
  key: "This certificate's private key isn't available. If it's on a card, insert the card and try again.",
};

/** Ask PDF Tool's local helper to do something with certificates. */
async function call(action, fields = {}) {
  let response;
  try {
    response = await fetch(`/__pdftool_sign/${action}`, {
      method: 'POST',
      headers: { 'X-PDFTool': '1', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
      cache: 'no-store',
    });
  } catch {
    throw new SignError('unavailable', MESSAGES.unavailable);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* older helpers answer without a body */
  }
  if (!data || data.error) {
    const code = data?.code ?? (response.ok || [404, 405, 501].includes(response.status) ? 'unsupported' : 'failed');
    throw new SignError(code, MESSAGES[code] ?? data?.error ?? `Signing failed (error ${response.status}).`);
  }
  return data;
}

/** The person's certificates that can sign: [{ id, name, issuer, notBefore, notAfter, kind, purpose }]. */
export async function listCertificates() {
  const { certificates } = await call('certs');
  return certificates;
}

/** Open a .pfx/.p12 file. Resolves to a signer like listCertificates() returns, carrying the file. */
export async function openCertificateFile(file, password) {
  const pfx = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  const { certificate } = await call('inspect', { pfx, password });
  return { ...certificate, pfx, password };
}

export const isCardSigner = (signer) => signer.kind === 'dnie' || signer.kind === 'card';

/**
 * Sign a pdf-lib document and return the bytes of the signed PDF. The document
 * must be complete: anything changed after signing would break the signature.
 *   visible: 'none' | 'first' | 'last' | 'custom'  where to show the signature stamp
 *   position: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'  corner, for first/last
 *   place: { page, x, y, scale } for custom: the page's index, the stamp's top-left
 *          corner as fractions of the displayed page, and its size (1 = normal)
 *   reason, location: optional text stored with the signature
 */
export async function signPdf(doc, signer, { visible = 'none', position = 'bottom-right', place = null, reason = '', location = '' } = {}) {
  const date = new Date();
  await addSignatureField(doc, signer, { visible, position, place, reason, location, date });
  // Keep every object out of compressed object streams, so the signature's
  // placeholder can be found and filled in place.
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });

  const { contentsStart, contentsEnd } = fillByteRange(bytes);
  const signed = new Uint8Array(bytes.length - (contentsEnd - contentsStart));
  signed.set(bytes.subarray(0, contentsStart));
  signed.set(bytes.subarray(contentsEnd), contentsStart);
  const digest = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', signed)));

  const request = signer.pfx ? { digest, pfx: signer.pfx, password: signer.password } : { digest, cert: signer.id };
  const { cms } = await call('sign', request);
  const hex = toHex(base64ToBytes(cms));
  if (hex.length > SIGNATURE_BYTES * 2) throw new SignError('failed', 'The signature is larger than the space reserved for it.');
  for (let i = 0; i < hex.length; i++) bytes[contentsStart + 1 + i] = hex.charCodeAt(i);
  return bytes;
}

async function addSignatureField(doc, signer, { visible, position, place, reason, location, date }) {
  const { context, catalog } = doc;
  const signature = context.register(
    context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'ETSI.CAdES.detached',
      // Becomes "[ 0 /********** /********** /********** ]", rewritten once the offsets are known.
      ByteRange: [0, '**********', '**********', '**********'],
      Contents: PDFHexString.of('0'.repeat(SIGNATURE_BYTES * 2)),
      M: PDFString.fromDate(date),
      Name: PDFHexString.fromText(signer.name),
      Reason: reason ? PDFHexString.fromText(reason) : undefined,
      Location: location ? PDFHexString.fromText(location) : undefined,
    }),
  );

  const pages = doc.getPages();
  removeCopiedSignatureFields(pages);
  const custom = visible === 'custom' && place;
  const page = custom ? pages[Math.min(Math.max(0, place.page), pages.length - 1)] : visible === 'last' ? pages[pages.length - 1] : pages[0];
  const stamp = visible === 'none' ? null : await drawStamp(doc, page, signer, { position, place: custom ? place : null, reason, location, date });
  const widget = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFString.of('Signature1'),
      V: signature,
      F: 4 | 128, // print, locked
      P: page.ref,
      Rect: stamp ? stamp.rect : [0, 0, 0, 0],
      AP: stamp ? { N: stamp.appearance } : undefined,
    }),
  );
  page.node.addAnnot(widget);
  catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [widget], SigFlags: 3 }));
}

/**
 * Pages copied from a signed PDF keep its signature fields, whose signatures no
 * longer match anything. Drop them so the new signature is the only one.
 */
function removeCopiedSignatureFields(pages) {
  for (const page of pages) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annot = annots.lookup(i);
      if (annot instanceof PDFDict && isSignatureField(annot)) annots.remove(i);
    }
  }
}

function isSignatureField(dict) {
  // The field type can be inherited from a parent field.
  for (let d = dict, depth = 0; d instanceof PDFDict && depth < 16; d = d.lookup(PDFName.of('Parent')), depth++) {
    const type = d.lookup(PDFName.of('FT'));
    if (type) return type === PDFName.of('Sig');
  }
  return false;
}

/** Write the real ByteRange over the placeholder. Returns where the signature's hex string starts and ends. */
function fillByteRange(bytes) {
  const at = indexOf(bytes, BYTE_RANGE_PLACEHOLDER);
  if (at < 0 || indexOf(bytes, BYTE_RANGE_PLACEHOLDER, at + 1) >= 0) throw new Error('The signature placeholder could not be found.');
  const marker = indexOf(bytes, '/Contents <', at);
  const contentsStart = marker + '/Contents '.length;
  const contentsEnd = contentsStart + SIGNATURE_BYTES * 2 + 2;
  if (marker < 0 || bytes[contentsEnd - 1] !== 0x3e /* > */) throw new Error('The signature placeholder could not be found.');

  const range = `[0 ${contentsStart} ${contentsEnd} ${bytes.length - contentsEnd}`;
  const text = range + ' '.repeat(BYTE_RANGE_PLACEHOLDER.length - range.length - 1) + ']';
  for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  return { contentsStart, contentsEnd };
}

function indexOf(bytes, text, from = 0) {
  const first = text.charCodeAt(0);
  outer: for (let i = bytes.indexOf(first, from); i >= 0 && i <= bytes.length - text.length; i = bytes.indexOf(first, i + 1)) {
    for (let k = 1; k < text.length; k++) if (bytes[i + k] !== text.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

// ---- The visible stamp ----

const STAMP_TEXT = {
  en: { signedBy: 'Digitally signed by', date: 'Date', reason: 'Reason', location: 'Location' },
  es: { signedBy: 'Firmado digitalmente por', date: 'Fecha', reason: 'Motivo', location: 'Lugar' },
  pt: { signedBy: 'Assinado digitalmente por', date: 'Data', reason: 'Motivo', location: 'Local' },
};

/** The stamp is written in the language of the browser, when it's Spanish or Portuguese. */
function stampText() {
  for (const lang of navigator.languages ?? [navigator.language]) {
    const t = STAMP_TEXT[String(lang).slice(0, 2).toLowerCase()];
    if (t) return t;
  }
  return STAMP_TEXT.en;
}

export const STAMP_WIDTH = 210;
const STAMP_MARGIN = 28;
const PAD = 7;
export const STAMP_SCALE = { min: 0.5, max: 3 };

/**
 * The stamp's size in points and its lines of text, each with its baseline
 * measured from the bottom. Shared by the PDF and the on-screen placement preview.
 */
export function stampLayout({ name, reason, location, date = new Date() }) {
  const t = stampText();
  const lines = [
    { text: t.signedBy, size: 7 },
    { text: name, size: 9.5, bold: true },
    { text: `${t.date}: ${formatDate(date)}`, size: 7 },
    reason && { text: `${t.reason}: ${reason}`, size: 7 },
    location && { text: `${t.location}: ${location}`, size: 7 },
  ].filter(Boolean);
  const h = PAD * 2 + lines.reduce((sum, l) => sum + l.size * 1.3, 0) - lines.at(-1).size * 0.3;
  let y = h - PAD;
  for (const line of lines) {
    y -= line.size;
    line.baseline = y;
    y -= line.size * 0.3;
  }
  return { w: STAMP_WIDTH, h, x: PAD + 3, lines };
}

/** Where the stamp goes by default: a corner of the displayed page, in fractions like place.x and place.y. */
export function cornerPlace(position, pageWidth, pageHeight, stampHeight) {
  const scale = Math.min(1, (pageWidth - 2 * STAMP_MARGIN) / STAMP_WIDTH);
  const [vertical, horizontal] = position.split('-');
  const x = horizontal === 'left' ? STAMP_MARGIN : pageWidth - STAMP_MARGIN - STAMP_WIDTH * scale;
  const y = vertical === 'top' ? STAMP_MARGIN : pageHeight - STAMP_MARGIN - stampHeight * scale;
  return { x: x / pageWidth, y: y / pageHeight, scale };
}

/**
 * Build the signature's appearance: a box with who signed and when, at place
 * or in a corner of the page as it is displayed (taking the page's rotation
 * into account).
 */
async function drawStamp(doc, page, signer, { position, place, reason, location, date }) {
  const fonts = { F1: await doc.embedFont(StandardFonts.Helvetica), F2: await doc.embedFont(StandardFonts.HelveticaBold) };
  const layout = stampLayout({ name: signer.name, reason, location, date });
  const { w, h } = layout;
  const textWidth = w - layout.x - PAD;

  const ops = [
    'q',
    '0.184 0.435 0.929 rg', `0 0 3 ${h} re f`, // accent bar
    '0.55 0.6 0.68 RG 0.6 w', `0.3 0.3 ${w - 0.6} ${h - 0.6} re S`,
    'BT', '0.1 0.11 0.14 rg',
  ];
  for (const line of layout.lines) {
    const key = line.bold ? 'F2' : 'F1';
    const font = fonts[key];
    const size = line.bold ? fitSize(font, line.text, textWidth, line.size, 7) : line.size;
    const text = fitText(font, safeText(font, line.text), size, textWidth);
    ops.push(`/${key} ${size} Tf`, `1 0 0 1 ${layout.x} ${line.baseline.toFixed(2)} Tm`, `${font.encodeText(text)} Tj`);
  }
  ops.push('ET', 'Q');

  // Where the box goes on the displayed page (measured from its top-left corner),
  // then the same area in the page's own coordinates.
  const rot = normAngle(page.getRotation().angle);
  const box = page.getCropBox();
  const [VW, VH] = rot % 180 === 0 ? [box.width, box.height] : [box.height, box.width];
  const at = place ?? cornerPlace(position, VW, VH, h);
  const scale = Math.min(Math.max(at.scale, STAMP_SCALE.min), STAMP_SCALE.max, VW / w, VH / h);
  const [dw, dh] = [w * scale, h * scale];
  const vx = Math.min(Math.max(0, at.x * VW), VW - dw);
  const vy = VH - dh - Math.min(Math.max(0, at.y * VH), VH - dh); // from the bottom
  const toPage = (x, y) =>
    rot === 90 ? [box.width - y, x] : rot === 180 ? [box.width - x, box.height - y] : rot === 270 ? [y, box.height - x] : [x, y];
  const [x1, y1] = toPage(vx, vy);
  const [x2, y2] = toPage(vx + dw, vy + dh);
  const rect = [box.x + Math.min(x1, x2), box.y + Math.min(y1, y2), box.x + Math.max(x1, x2), box.y + Math.max(y1, y2)];

  // Turning the appearance by the page's rotation keeps the text upright on
  // screen; viewers scale it from its BBox to fill rect.
  const rad = (rot * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
  const appearance = doc.context.register(
    doc.context.stream(ops.join('\n'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, w, h],
      Matrix: [cos, sin, -sin, cos, 0, 0],
      Resources: { Font: { F1: fonts.F1.ref, F2: fonts.F2.ref } },
    }),
  );
  return { rect, appearance };
}

/** Largest size from max down to min at which the text fits the width. */
function fitSize(font, text, width, max, min) {
  const natural = font.widthOfTextAtSize(safeText(font, text), max);
  return natural <= width ? max : Math.max(min, Math.floor((max * width) / natural * 10) / 10);
}

/** Shorten text with an ellipsis until it fits the width. */
function fitText(font, text, size, width) {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let chars = [...text];
  while (chars.length > 1 && font.widthOfTextAtSize(`${chars.join('').trimEnd()}…`, size) > width) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** The standard PDF fonts only cover Western European letters: replace anything else. */
function safeText(font, text) {
  let out = '';
  for (const ch of String(text).normalize('NFC').replace(/[\u0000-\u001f]+/g, ' ')) {
    for (const option of [ch, ch.normalize('NFD')[0], '?']) {
      try {
        font.encodeText(option);
        out += option;
        break;
      } catch {
        /* try the next option */
      }
    }
  }
  return out;
}

/** e.g. "2026-12-03 18:30 +01:00", in the computer's time zone. */
function formatDate(d) {
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const zone = `${offset >= 0 ? '+' : '-'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ${zone}`;
}

// ---- Encoding helpers ----

function toHex(bytes) {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex.toUpperCase();
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
