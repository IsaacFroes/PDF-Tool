// Digital signatures (PAdES baseline B, ETSI.CAdES.detached).
//
// A signature is added as an incremental update: the PDF's bytes are kept
// exactly as they are and the signature field, its stamp and the signature
// itself are appended after them. Signatures already in the PDF cover only the
// bytes before the update, so they stay valid and a PDF can be signed by
// several people one after another.
//
// PDF Tool's local helper (PDF Tool.exe, or server.py on Windows; see
// packaging/signing.cs) receives only the SHA-256 digest of the bytes being
// signed and signs it with a certificate installed in Windows, one on an ID
// card such as the Spanish DNIe, or a .pfx/.p12 file. It can also check that
// the certificate isn't revoked, and get the signature timestamped by a
// timestamp authority (PAdES B-T), which receives only a hash of the signature.

import {
  PDFArray, PDFCrossRefSection, PDFCrossRefStream, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef,
  PDFString, PDFTrailer, PDFTrailerDict, StandardFontEmbedder, StandardFonts,
} from '../vendor/pdf-lib.esm.min.js';
import { clamp, escapeHtml, normAngle } from './util.js';

/** Room reserved in the PDF for the signature (a CMS structure with the certificate chain), in bytes. */
const RESERVE = { plain: 16384, timestamped: 24576 };

/** A timestamp authority that is free to use and qualified under the EU's eIDAS rules. */
export const DEFAULT_TSA = 'http://timestamp.sectigo.com/qualified';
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
  'not-found': "That certificate is no longer installed. If it's on a card, insert the card and try again.",
  damaged: "This PDF's internal structure is damaged, so a signature can't be added to it as it is.",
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

/** The person's certificates that can sign: [{ id, name, serialNumber, issuer, notBefore, notAfter, kind, purpose }]. */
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
 * Ask the certificate's issuers, online, whether it has been revoked. Resolves to
 * { revocation: 'good' | 'revoked' | 'unknown', detail }. The card isn't used.
 */
export function checkCertificate(signer) {
  return call('check', signer.pfx ? { pfx: signer.pfx, password: signer.password } : { cert: signer.id });
}

// ---- Signatures already in a PDF ----

/**
 * The signatures in a pdf-lib document: how many signature fields are signed,
 * and whether a certification signature forbids any further change (DocMDP
 * level 1), which another signature would break.
 */
export function signatureInfo(doc) {
  const info = { count: 0, locked: false };
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const visit = (fields, depth) => {
      if (!(fields instanceof PDFArray) || depth > 16) return;
      for (let i = 0; i < fields.size(); i++) {
        const field = fields.lookup(i);
        if (!(field instanceof PDFDict)) continue;
        if (isSignatureField(field) && field.lookup(PDFName.of('V')) instanceof PDFDict) info.count++;
        visit(field.lookup(PDFName.of('Kids')), depth + 1);
      }
    };
    visit(form?.lookup(PDFName.of('Fields')), 0);

    const certification = doc.catalog.lookupMaybe(PDFName.of('Perms'), PDFDict)?.lookupMaybe(PDFName.of('DocMDP'), PDFDict);
    const references = certification?.lookupMaybe(PDFName.of('Reference'), PDFArray);
    for (let i = 0; i < (references?.size() ?? 0); i++) {
      const params = references.lookup(i, PDFDict).lookupMaybe(PDFName.of('TransformParams'), PDFDict);
      if (params?.lookupMaybe(PDFName.of('P'), PDFNumber)?.asNumber() === 1) info.locked = true;
    }
  } catch {
    /* an unusual form structure: report what was found */
  }
  return info;
}

/**
 * Where the stamps of the signature fields on a page of a pdf-lib document are:
 * [{ x, y, w, h }] in points of the page as displayed, from its top-left corner.
 */
export function signatureStamps(doc, index) {
  const page = doc.getPages()[index];
  const annots = page?.node.Annots();
  const stamps = [];
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    try {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict) || !isSignatureField(annot)) continue;
      const stamp = viewRect(page, annot.lookup(PDFName.of('Rect'), PDFArray).asRectangle());
      if (stamp.w > 1 && stamp.h > 1) stamps.push(stamp); // invisible signatures have an empty Rect
    } catch {
      /* an annotation without a usable Rect */
    }
  }
  return stamps;
}

/**
 * The signature fields nobody has signed yet, where a signature can go:
 * [{ ref, widget, name, page, x, y, w, h }]. ref and widget are [number,
 * generation] of the field and of its widget annotation (often the same
 * object); the box is in points of the page as displayed, from its top-left corner.
 */
export function emptySignatureFields(doc) {
  const found = [];
  const T = PDFName.of('T');
  const Kids = PDFName.of('Kids');
  let pages;
  const pageOf = new Map(); // widget ref -> page index
  try {
    pages = doc.getPages();
    pages.forEach((page, i) => {
      const annots = page.node.Annots();
      for (let k = 0; k < (annots?.size() ?? 0); k++) {
        const ref = annots.get(k);
        if (ref instanceof PDFRef) pageOf.set(ref, i);
      }
    });
  } catch {
    return found;
  }
  const visit = (list, prefix, depth) => {
    if (!(list instanceof PDFArray) || depth > 16) return;
    for (let i = 0; i < list.size(); i++) {
      try {
        const ref = list.get(i);
        const field = list.lookup(i);
        if (!(ref instanceof PDFRef) || !(field instanceof PDFDict)) continue;
        const partial = field.lookup(T);
        const name = [prefix, partial instanceof PDFString || partial instanceof PDFHexString ? partial.decodeText() : ''].filter(Boolean).join('.');
        const kids = field.lookup(Kids);
        const isKids = kids instanceof PDFArray && kids.size() > 0;
        // Kids with names are fields of their own; nameless ones are this field's widgets.
        if (isKids && kids.asArray().some((_, k) => kids.lookup(k) instanceof PDFDict && kids.lookup(k).has(T))) {
          visit(kids, name, depth + 1);
          continue;
        }
        if (!isSignatureField(field) || field.lookup(PDFName.of('V')) instanceof PDFDict) continue;
        const widgetRef = isKids ? kids.get(0) : ref;
        const widget = isKids ? kids.lookup(0) : field;
        if (!(widgetRef instanceof PDFRef) || !(widget instanceof PDFDict)) continue;
        const flags = widget.lookup(PDFName.of('F'));
        if (flags instanceof PDFNumber && flags.asNumber() & 2) continue; // hidden
        let page = pageOf.get(widgetRef);
        if (page === undefined) page = pages.findIndex((p) => p.ref === widget.get(PDFName.of('P')));
        if (!(page >= 0)) continue;
        const box = viewRect(pages[page], widget.lookup(PDFName.of('Rect'), PDFArray).asRectangle());
        if (box.w < 4 || box.h < 4) continue; // a field meant for an invisible signature
        found.push({ ref: [ref.objectNumber, ref.generationNumber], widget: [widgetRef.objectNumber, widgetRef.generationNumber], name: name || 'Signature', page, ...box });
      } catch {
        /* a field that can't be used */
      }
    }
  };
  try {
    visit(doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)?.lookup(PDFName.of('Fields')), '', 0);
  } catch {
    /* no usable form */
  }
  return found;
}

/** A rectangle in a page's own coordinates, as { x, y, w, h } on the page as displayed, from its top-left corner. */
function viewRect(page, rect) {
  const rot = normAngle(page.getRotation().angle);
  const box = page.getCropBox();
  const VH = rot % 180 === 0 ? box.height : box.width;
  // The inverse of drawStamp's toPage.
  const toView = (X, Y) => {
    const [u, v] = [X - box.x, Y - box.y];
    const [x, fromBottom] =
      rot === 90 ? [v, box.width - u] : rot === 180 ? [box.width - u, box.height - v] : rot === 270 ? [box.height - v, u] : [u, v];
    return [x, VH - fromBottom];
  };
  const [x1, y1] = toView(rect.x, rect.y);
  const [x2, y2] = toView(rect.x + rect.width, rect.y + rect.height);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** The size of a page as displayed. */
function viewSize(page) {
  const box = page.getCropBox();
  return normAngle(page.getRotation().angle) % 180 === 0 ? [box.width, box.height] : [box.height, box.width];
}

/**
 * Pages copied from a signed PDF into a new document keep its signature fields,
 * whose signatures no longer match anything. Drop them before signing the new document.
 */
export function removeSignatureFields(doc) {
  for (const page of doc.getPages()) {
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

// ---- Signing ----

/**
 * Sign the PDF in bytes and return the signed PDF: bytes followed by an update
 * holding the signature. Options:
 *   field: [number, generation] of an empty signature field to sign in (see
 *          emptySignatureFields), or else
 *   place: { page, w, h, fx, fy }  where a new stamp goes (see fitSpot)
 *   show: which details the stamp shows (see STAMP_DEFAULTS)
 *   reason, location: optional text stored with the signature
 *   tsa: address of a timestamp authority, to timestamp the signature
 *   onTimestampError(message): when the timestamp fails; resolves to true to
 *          save the signature without one, false to cancel
 */
export async function signPdf(bytes, signer, options) {
  const { place = null, field = null, show = STAMP_DEFAULTS, reason = '', location = '', tsa = '', onTimestampError = null } = options;
  const date = new Date();
  const reserve = tsa ? RESERVE.timestamped : RESERVE.plain;
  const previous = lastCrossReference(bytes);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context } = doc;
  // New objects are numbered after every object of the PDF, including the
  // object and cross-reference streams pdf-lib doesn't keep.
  context.largestObjectNumber = Math.max(context.largestObjectNumber, previous.size - 1);
  const firstNew = context.largestObjectNumber + 1;
  const changed = new Set(); // refs of existing objects the update rewrites

  const pages = doc.getPages();
  const target = field ? emptySignatureFields(doc).find((f) => f.ref[0] === field[0] && f.ref[1] === field[1]) : null;
  if (field && !target) throw new SignError('failed', 'The signature field to sign in is no longer in the PDF.');
  const page = pages[target ? target.page : clamp(place.page, 0, pages.length - 1)];
  let spot = place;
  if (target) {
    const [vw, vh] = viewSize(page);
    spot = { w: target.w, h: target.h, fx: vw > target.w ? target.x / (vw - target.w) : 0, fy: vh > target.h ? target.y / (vh - target.h) : 0 };
  }
  const layout = stampLayout(stampItems(signer, { show, reason, location, date }), spot.w, spot.h);
  const stamp = drawStamp(context, page, layout, spot);
  const signature = addSignature(context, signer, { reason, location, date, reserve });
  if (target) fillSignatureField(doc, changed, page, target, stamp, signature);
  else addSignatureField(doc, changed, page, stamp, signature);

  const separator = bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d ? '' : '\n';
  const update = writeUpdate(context, changed, firstNew, previous, bytes.length + separator.length);
  const out = new Uint8Array(bytes.length + separator.length + update.length);
  out.set(bytes);
  out.set(ascii(separator), bytes.length);
  out.set(update, bytes.length + separator.length);

  const { contentsStart, contentsEnd } = fillByteRange(out, bytes.length, reserve);
  const signed = new Uint8Array(out.length - (contentsEnd - contentsStart));
  signed.set(out.subarray(0, contentsStart));
  signed.set(out.subarray(contentsEnd), contentsStart);
  const digest = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', signed)));

  const request = signer.pfx ? { digest, pfx: signer.pfx, password: signer.password } : { digest, cert: signer.id };
  if (tsa) request.tsa = tsa;
  const { cms, timestampError } = await call('sign', request);
  if (timestampError && !(await onTimestampError?.(timestampError))) throw new SignError('cancelled', MESSAGES.cancelled);
  const hex = toHex(base64ToBytes(cms));
  if (hex.length > reserve * 2) throw new SignError('failed', 'The signature is larger than the space reserved for it.');
  for (let i = 0; i < hex.length; i++) out[contentsStart + 1 + i] = hex.charCodeAt(i);
  return out;
}

/** The signature dictionary, with placeholders for the byte range and the signature. */
function addSignature(context, signer, { reason, location, date, reserve }) {
  return context.register(
    context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'ETSI.CAdES.detached',
      // Becomes "[ 0 /********** /********** /********** ]", rewritten once the offsets are known.
      ByteRange: [0, '**********', '**********', '**********'],
      Contents: PDFHexString.of('0'.repeat(reserve * 2)),
      M: PDFString.fromDate(date),
      Name: PDFHexString.fromText(signer.name),
      Reason: reason ? PDFHexString.fromText(reason) : undefined,
      Location: location ? PDFHexString.fromText(location) : undefined,
    }),
  );
}

/** A new signature field with its stamp. */
function addSignatureField(doc, changed, page, stamp, signature) {
  const { context } = doc;
  const form = signatureForm(doc, changed);
  const fields = child(context, changed, form, 'Fields', () => context.obj([]));
  const widget = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFString.of(uniqueFieldName(fields.obj)),
      V: signature,
      F: 4 | 128, // print, locked
      P: page.ref,
      Rect: stamp.rect,
      AP: { N: stamp.appearance },
    }),
  );
  fields.obj.push(widget);
  child(context, changed, { obj: page.node, ref: page.ref }, 'Annots', () => context.obj([])).obj.push(widget);
}

/** Sign in a field the PDF already has: its value becomes the signature, its widget shows the stamp. */
function fillSignatureField(doc, changed, page, target, stamp, signature) {
  const { context } = doc;
  const fieldRef = PDFRef.of(...target.ref);
  const widgetRef = PDFRef.of(...target.widget);
  context.lookup(fieldRef, PDFDict).set(PDFName.of('V'), signature);
  changed.add(fieldRef);
  const widget = context.lookup(widgetRef, PDFDict);
  widget.set(PDFName.of('AP'), context.obj({ N: stamp.appearance }));
  const flags = widget.lookup(PDFName.of('F'));
  widget.set(PDFName.of('F'), PDFNumber.of((flags instanceof PDFNumber ? flags.asNumber() : 0) | 4)); // print
  changed.add(widgetRef);
  signatureForm(doc, changed);
  // A widget belongs in its page's annotations; add it if the PDF left it out.
  const annots = page.node.Annots();
  if (!annots?.asArray().includes(widgetRef)) child(context, changed, { obj: page.node, ref: page.ref }, 'Annots', () => context.obj([])).obj.push(widgetRef);
}

/** The PDF's form, marked as holding signatures. */
function signatureForm(doc, changed) {
  const { context, catalog } = doc;
  const form = child(context, changed, { obj: catalog, ref: context.trailerInfo.Root }, 'AcroForm', () => context.obj({}));
  const flags = form.obj.lookup(PDFName.of('SigFlags'));
  form.obj.set(PDFName.of('SigFlags'), PDFNumber.of((flags instanceof PDFNumber ? flags.asNumber() : 0) | 3));
  changed.add(form.ref);
  return form;
}

/**
 * The dict or array at holder.obj[key], created with make() when missing.
 * holder.ref is the object holding it in the file; whichever object ends up
 * changed by editing the result is marked to be rewritten.
 */
function child(context, changed, holder, key, make) {
  const name = PDFName.of(key);
  const value = holder.obj.get(name);
  if (value instanceof PDFRef) {
    changed.add(value);
    return { obj: context.lookup(value), ref: value };
  }
  changed.add(holder.ref);
  if (value) return { obj: value, ref: holder.ref };
  const obj = make();
  holder.obj.set(name, obj);
  return { obj, ref: holder.ref };
}

function uniqueFieldName(fields) {
  const taken = new Set();
  for (let i = 0; i < fields.size(); i++) {
    const name = fields.lookup(i)?.lookup?.(PDFName.of('T'));
    if (name instanceof PDFString || name instanceof PDFHexString) taken.add(name.decodeText());
  }
  let n = 1;
  while (taken.has(`Signature${n}`)) n++;
  return `Signature${n}`;
}

// ---- Writing the incremental update ----

/**
 * Where the PDF's last cross-reference section is, whether it is a stream, and
 * the number of objects its trailer declares.
 */
function lastCrossReference(bytes) {
  const tailStart = Math.max(0, bytes.length - 4096);
  const tail = latin1(bytes.subarray(tailStart));
  const at = tail.lastIndexOf('startxref');
  const offset = at < 0 ? NaN : Number(/^startxref\s+(\d+)/.exec(tail.slice(at))?.[1]);
  if (!(offset >= 0 && offset < bytes.length)) throw new SignError('damaged', MESSAGES.damaged);

  const head = latin1(bytes.subarray(offset, Math.min(bytes.length, offset + 64)));
  const stream = /^\s*\d+\s+\d+\s+obj/.test(head);
  if (!stream && !/^\s*xref/.test(head)) throw new SignError('damaged', MESSAGES.damaged);
  // The trailer follows a table; a stream's dictionary starts it.
  const trailerAt = stream ? offset : indexOf(bytes, 'trailer', offset);
  const trailer = trailerAt < 0 ? '' : latin1(bytes.subarray(trailerAt, Math.min(bytes.length, trailerAt + 4096)));
  const size = Number(/\/Size\s+(\d+)/.exec(trailer)?.[1] ?? 0);
  return { offset, stream, size };
}

/** The objects the update adds or rewrites, then a cross-reference section of the same kind as the PDF's last one. */
function writeUpdate(context, changed, firstNew, previous, start) {
  const all = new Set(changed);
  for (const [ref] of context.enumerateIndirectObjects()) if (ref.objectNumber >= firstNew) all.add(ref);
  const refs = [...all].sort((a, b) => a.objectNumber - b.objectNumber);

  const chunks = [];
  let offset = start;
  const write = (part) => {
    const bytes = typeof part === 'string' ? ascii(part) : serialize(part);
    chunks.push(bytes);
    offset += bytes.length;
  };
  const offsets = [];
  const writeObject = (ref, obj) => {
    offsets.push([ref, offset]);
    write(`${ref.objectNumber} ${ref.generationNumber} obj\n`);
    write(obj);
    write('\nendobj\n');
  };
  for (const ref of refs) writeObject(ref, context.lookup(ref));

  const { Root, Info, ID } = context.trailerInfo;
  const trailer = (size) => ({ Size: size, Root, Info, ID, Prev: previous.offset });
  if (previous.stream) {
    const ref = context.nextRef();
    const xref = PDFCrossRefStream.of(context.obj(trailer(ref.objectNumber + 1)), [], true);
    for (const [r, at] of offsets) xref.addUncompressedEntry(r, at);
    xref.addUncompressedEntry(ref, offset);
    const xrefOffset = offset;
    writeObject(ref, xref);
    write(`startxref\n${xrefOffset}\n%%EOF\n`);
  } else {
    const section = PDFCrossRefSection.createEmpty();
    for (const [r, at] of offsets) section.addEntry(r, at);
    const xrefOffset = offset;
    write(section);
    write(PDFTrailerDict.of(context.obj(trailer(context.largestObjectNumber + 1))));
    write('\n');
    write(PDFTrailer.forLastCrossRefSectionOffset(xrefOffset));
    write('\n');
  }

  const out = new Uint8Array(offset - start);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function serialize(obj) {
  const bytes = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(bytes, 0);
  return bytes;
}

/** Write the real ByteRange over the placeholder, which is after from. Returns where the signature's hex string starts and ends. */
function fillByteRange(bytes, from, reserve) {
  const at = indexOf(bytes, BYTE_RANGE_PLACEHOLDER, from);
  if (at < 0 || indexOf(bytes, BYTE_RANGE_PLACEHOLDER, at + 1) >= 0) throw new Error('The signature placeholder could not be found.');
  const marker = indexOf(bytes, '/Contents <', at);
  const contentsStart = marker + '/Contents '.length;
  const contentsEnd = contentsStart + reserve * 2 + 2;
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
  en: { signedBy: 'Digitally signed by', date: 'Date', time: 'Time', reason: 'Reason', location: 'Location', issuer: 'Issued by' },
  es: { signedBy: 'Firmado digitalmente por', date: 'Fecha', time: 'Hora', reason: 'Motivo', location: 'Lugar', issuer: 'Emisor' },
  pt: { signedBy: 'Assinado digitalmente por', date: 'Data', time: 'Hora', reason: 'Motivo', location: 'Local', issuer: 'Emissor' },
};

/** The stamp is written in the language of the browser, when it's Spanish or Portuguese. */
function stampText() {
  for (const lang of navigator.languages ?? [navigator.language]) {
    const t = STAMP_TEXT[String(lang).slice(0, 2).toLowerCase()];
    if (t) return t;
  }
  return STAMP_TEXT.en;
}

/** What the stamp can show, and what it shows unless the person chooses otherwise. */
export const STAMP_DEFAULTS = { heading: true, name: true, id: true, date: true, time: true, reason: true, location: true, issuer: false };

/** Size of a new stamp, and the smallest one, in points. */
export const STAMP_SIZE = { w: 210, h: 58, minW: 36, minH: 14, margin: 28 };

/**
 * The holder's ID number from the certificate, labelled the Spanish way when it
 * is a DNI or NIE: { label, number }, or null. Spanish certificates write it as
 * "IDCES-12345678Z" (ETSI EN 319 412-1) or as the bare number.
 */
export function idNumber(signer) {
  const raw = String(signer?.serialNumber ?? '').trim();
  if (!raw) return null;
  const number = (/^(?:IDC|PAS|TIN|PNO|IDN)[A-Z]{2}[-:](.+)$/i.exec(raw)?.[1] ?? raw).trim();
  const label = /^\d{8}[A-Z]$/i.test(number) ? 'DNI' : /^[XYZ]\d{7}[A-Z]$/i.test(number) ? 'NIE' : 'ID';
  return { label, number };
}

/** The holder's name, without the ID number some certificates add to it ("NAME - 12345678Z"). */
function holderName(signer) {
  const name = String(signer?.name ?? '').trim();
  const id = idNumber(signer);
  if (!id) return name;
  const escaped = id.number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return name.replace(new RegExp(`\\s*-\\s*(?:(?:NIF|NIE|DNI)\\s*)?${escaped}$`, 'i'), '') || name;
}

/** The stamp's lines of text, before they are laid out: [{ text, bold? }]. */
export function stampItems(signer, { show = STAMP_DEFAULTS, reason = '', location = '', date = new Date() } = {}) {
  const t = stampText();
  const items = [];
  if (show.heading) items.push({ text: t.signedBy });
  if (show.name) items.push({ text: holderName(signer), bold: true });
  const id = show.id && idNumber(signer);
  if (id) items.push({ text: `${id.label}: ${id.number}` });
  const when = [show.date && formatDay(date), show.time && formatTime(date)].filter(Boolean).join(' ');
  if (when) items.push({ text: `${show.date ? t.date : t.time}: ${when}` });
  if (show.reason && reason) items.push({ text: `${t.reason}: ${reason}` });
  if (show.location && location) items.push({ text: `${t.location}: ${location}` });
  if (show.issuer && signer?.issuer) items.push({ text: `${t.issuer}: ${signer.issuer}` });
  return items.filter((item) => item.text.trim());
}

const FONTS = {
  regular: StandardFontEmbedder.for(StandardFonts.Helvetica),
  bold: StandardFontEmbedder.for(StandardFonts.HelveticaBold),
};
const NAME_SCALE = 1.35; // the name is this much larger than the other lines
const TEXT_SIZE = { min: 2, max: 18 }; // of the other lines, in points
const ASCENT = 0.78; // of the font size, above the baseline
const LINE = 1.2; // from one baseline to the next, for lines of the same size

/**
 * Lay the stamp's text out in a box of w x h points: as large as fits, wrapping
 * lines when the box is narrow and tall. Used for the PDF and for the on-screen
 * preview, so both show the same. Returns { w, h, bar, lines } where each line
 * is { text, size, bold, x, y, width }, y being its baseline from the top.
 */
export function stampLayout(items, w, h) {
  const bar = clamp(w * 0.014, 1.5, 4);
  const pad = clamp(Math.min(w, h) * 0.09, 1.5, 7);
  const left = bar + pad;
  const room = { w: Math.max(1, w - left - pad), h: Math.max(1, h - 2 * pad) };
  const prepared = items.map((item) => ({ ...item, text: safeText(item.bold ? FONTS.bold : FONTS.regular, item.text) }));

  const set = (size, wrap) => prepared.flatMap((item) => {
    const font = item.bold ? FONTS.bold : FONTS.regular;
    const s = item.bold ? size * NAME_SCALE : size;
    const texts = wrap ? wrapText(font, item.text, s, room.w) : [item.text];
    return texts.map((text) => ({ text, size: s, bold: Boolean(item.bold), width: font.widthOfTextAtSize(text, s) }));
  });
  const fits = (lines) => blockHeight(lines) <= room.h && lines.every((l) => l.width <= room.w + 0.01);
  const largest = (wrap) => {
    if (!fits(set(TEXT_SIZE.min, wrap))) return 0;
    let [lo, hi] = [TEXT_SIZE.min, TEXT_SIZE.max];
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (fits(set(mid, wrap))) lo = mid;
      else hi = mid;
    }
    return Math.floor(lo * 10) / 10;
  };

  // One line per detail, unless wrapping lets the text be clearly larger.
  const single = largest(false);
  const wrapped = largest(true);
  let lines;
  if (single && !(wrapped > single * 1.2)) lines = set(single, false);
  else if (wrapped) lines = set(wrapped, true);
  else {
    // Too much for the box even at the smallest size: shorten the lines; the box cuts off the rest.
    lines = set(TEXT_SIZE.min, false).map((l) => {
      const font = l.bold ? FONTS.bold : FONTS.regular;
      const text = fitText(font, l.text, l.size, room.w);
      return { ...l, text, width: font.widthOfTextAtSize(text, l.size) };
    });
  }

  let y = pad + Math.max(0, (room.h - blockHeight(lines)) / 2);
  for (const line of lines) {
    y += ASCENT * line.size;
    Object.assign(line, { x: left, y });
    y += (LINE - ASCENT) * line.size;
  }
  return { w, h, bar, lines };
}

function blockHeight(lines) {
  if (!lines.length) return 0;
  // From the top of the first line to the bottom of the last one's descenders.
  return lines.reduce((sum, l) => sum + LINE * l.size, 0) - (LINE - 1) * lines.at(-1).size;
}

/** Break text into lines no wider than width, between words where possible. */
function wrapText(font, text, size, width) {
  const lines = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(joined, size) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    // A word too long for a line of its own is split.
    while (word.length > 1 && font.widthOfTextAtSize(word, size) > width) {
      let n = word.length - 1;
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const COLORS = { bar: '#2f6fed', border: '#8c99ad', text: '#1a1c24' };

/** The stamp as SVG elements for a viewBox of "0 0 w h": what drawStamp puts into the PDF. */
export function stampSvg({ w, h, bar, lines }) {
  return (
    `<rect width="${num(bar)}" height="${num(h)}" fill="${COLORS.bar}"/>` +
    `<rect x="0.3" y="0.3" width="${num(w - 0.6)}" height="${num(h - 0.6)}" fill="none" stroke="${COLORS.border}" stroke-width="0.6"/>` +
    lines.map((l) =>
      `<text x="${num(l.x)}" y="${num(l.y)}" font-size="${num(l.size)}"${l.bold ? ' font-weight="bold"' : ''} fill="${COLORS.text}"` +
      // Pin each line to its width in the PDF's font, whichever font the browser uses.
      (l.width > 0 ? ` textLength="${num(l.width)}" lengthAdjust="spacingAndGlyphs"` : '') +
      `>${escapeHtml(l.text)}</text>`,
    ).join('')
  );
}

/** Where a stamp goes on the displayed page when nothing else was chosen: bottom right. */
export function defaultSpot(vw, vh) {
  const m = STAMP_SIZE.margin;
  const w = Math.min(STAMP_SIZE.w, vw - 2 * m);
  const h = Math.min(STAMP_SIZE.h, vh - 2 * m);
  const fraction = (free, size) => (free - size > 0 ? (free - m - size) / (free - size) : 0);
  return fitSpot({ w, h, fx: fraction(vw, w), fy: fraction(vh, h) }, vw, vh);
}

/**
 * A stamp's spot, made to fit a displayed page of vw x vh points. The size (w, h)
 * is in points, so a stamp keeps its size on pages of other sizes; the position
 * (fx, fy) is the fraction of the free room left of and above it, so a stamp
 * in a corner stays in that corner.
 */
export function fitSpot({ w, h, fx, fy }, vw, vh) {
  const ok = (n, fallback) => (Number.isFinite(n) ? n : fallback);
  return {
    w: clamp(ok(w, STAMP_SIZE.w), Math.min(STAMP_SIZE.minW, vw), vw),
    h: clamp(ok(h, STAMP_SIZE.h), Math.min(STAMP_SIZE.minH, vh), vh),
    fx: clamp(ok(fx, 1), 0, 1),
    fy: clamp(ok(fy, 1), 0, 1),
  };
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether a spot on a displayed page of vw x vh points covers any of the stamps (see signatureStamps). */
export function spotCovers(spot, vw, vh, stamps) {
  const box = { x: spot.fx * (vw - spot.w), y: spot.fy * (vh - spot.h), w: spot.w, h: spot.h };
  return stamps.some((s) => overlaps(box, s));
}

/**
 * The spot, moved beside the stamps it would cover: to the free place nearest
 * to it among those right next to a stamp (left of, right of, above or below
 * it). Returns the spot unchanged when it covers none, or when there is no room.
 */
export function spotBeside(spot, vw, vh, stamps) {
  const { w, h } = spot;
  const [x0, y0] = [spot.fx * (vw - w), spot.fy * (vh - h)];
  const free = (x, y) => x > -0.01 && y > -0.01 && x + w < vw + 0.01 && y + h < vh + 0.01 && !stamps.some((s) => overlaps({ x, y, w, h }, s));
  if (free(x0, y0)) return spot;
  const gap = 8;
  const options = (start, size, room, near) => {
    const values = [start, ...near.flatMap(([from, length]) => [from - gap - size, from + length + gap])];
    return [...new Set([...values, ...values.map((v) => clamp(v, 0, room - size))])];
  };
  const xs = options(x0, w, vw, stamps.map((s) => [s.x, s.w]));
  const ys = options(y0, h, vh, stamps.map((s) => [s.y, s.h]));
  let best = null;
  for (const x of xs) {
    for (const y of ys) {
      const distance = Math.hypot(x - x0, y - y0);
      if ((!best || distance < best.distance) && free(x, y)) best = { x, y, distance };
    }
  }
  if (!best) return spot;
  return { w, h, fx: vw > w ? clamp(best.x / (vw - w), 0, 1) : 0, fy: vh > h ? clamp(best.y / (vh - h), 0, 1) : 0 };
}

/**
 * The stamp's appearance and where it goes on the page, which is the spot on
 * the page as it is displayed (taking the page's rotation into account).
 */
function drawStamp(context, page, layout, place) {
  const { w, h, bar } = layout;
  const fonts = {
    F1: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' })),
    F2: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' })),
  };
  const ops = [
    'q',
    '0.184 0.435 0.929 rg', `0 0 ${num(bar)} ${num(h)} re f`,
    '0.55 0.6 0.68 RG 0.6 w', `0.3 0.3 ${num(w - 0.6)} ${num(h - 0.6)} re S`,
    'BT', '0.1 0.11 0.14 rg',
  ];
  for (const line of layout.lines) {
    const font = line.bold ? FONTS.bold : FONTS.regular;
    ops.push(`/${line.bold ? 'F2' : 'F1'} ${num(line.size)} Tf`, `1 0 0 1 ${num(line.x)} ${num(h - line.y)} Tm`, `${font.encodeText(line.text)} Tj`);
  }
  ops.push('ET', 'Q');

  // The spot on the displayed page (y from the bottom), then the same area in the page's own coordinates.
  const rot = normAngle(page.getRotation().angle);
  const box = page.getCropBox();
  const [VW, VH] = rot % 180 === 0 ? [box.width, box.height] : [box.height, box.width];
  const spot = fitSpot(place, VW, VH);
  const vx = spot.fx * (VW - spot.w);
  const vy = VH - spot.h - spot.fy * (VH - spot.h);
  const toPage = (x, y) =>
    rot === 90 ? [box.width - y, x] : rot === 180 ? [box.width - x, box.height - y] : rot === 270 ? [y, box.height - x] : [x, y];
  const [x1, y1] = toPage(vx, vy);
  const [x2, y2] = toPage(vx + spot.w, vy + spot.h);
  const rect = [box.x + Math.min(x1, x2), box.y + Math.min(y1, y2), box.x + Math.max(x1, x2), box.y + Math.max(y1, y2)];

  // Turning the appearance by the page's rotation keeps the text upright on
  // screen; viewers scale it from its BBox to fill rect.
  const rad = (rot * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
  const appearance = context.register(
    context.stream(ops.join('\n'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, w, h],
      Matrix: [cos, sin, -sin, cos, 0, 0],
      Resources: { Font: fonts },
    }),
  );
  return { rect, appearance };
}

/** Shorten text with an ellipsis until it fits the width. */
function fitText(font, text, size, width) {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  const chars = [...text];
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

const pad2 = (n) => String(Math.abs(n)).padStart(2, '0');

/** e.g. "2026-12-03". */
const formatDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** e.g. "18:30 +01:00", in the computer's time zone. */
function formatTime(d) {
  const offset = -d.getTimezoneOffset();
  const zone = `${offset >= 0 ? '+' : '-'}${pad2(Math.trunc(offset / 60))}:${pad2(offset % 60)}`;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())} ${zone}`;
}

// ---- Encoding helpers ----

/** A number written briefly for PDF content and SVG. */
const num = (n) => String(Math.round(n * 1000) / 1000);

const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes);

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
