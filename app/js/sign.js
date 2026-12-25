// Digital signatures (PAdES baseline B, ETSI.CAdES.detached).
//
// A signature is added as an incremental update: the PDF's bytes are kept
// exactly as they are and the signature field, its stamp and the signature
// itself are appended after them. Signatures already in the PDF cover only the
// bytes before the update, so they stay valid and a PDF can be signed by
// several people one after another.
//
// PDF Tool's local helper (PDF Tool Helper.exe or server.py on Windows, see
// packaging/signing.cs; desktop/signer.js on macOS and Linux) receives only the
// SHA-256 digest of the bytes being signed and signs it with a certificate
// installed in Windows, one on an ID card such as the Spanish DNIe, or a
// .pfx/.p12 file (on macOS and Linux, only a file). It can also check that
// the certificate isn't revoked, and get the signature timestamped by a
// timestamp authority (PAdES B-T), which receives only a hash of the signature.
// For long-term validation (PAdES B-LT and B-LTA), two more updates follow the
// signature: the certificates and revocation answers that let it be checked
// years later, then a timestamp of the whole document.

import {
  PDFArray, PDFCrossRefSection, PDFCrossRefStream, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef,
  PDFString, PDFTrailer, PDFTrailerDict, StandardFontEmbedder, StandardFonts,
} from '../vendor/pdf-lib.esm.min.js';
import { Crypt, readProtection, unlock, loadUnlocked } from './crypt.js';
import { t, lang } from './i18n.js';
import { canvasToBlob, clamp, escapeHtml, normAngle } from './util.js';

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

/** Messages for the helper's error codes, in English: t() translates them where they're used. */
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
  window: "This window can't use your certificates. Close it and open PDF Tool again from its shortcut.",
};

/**
 * The secret that lets this window use the helper. PDF Tool.exe (or server.py) makes a
 * new one each time it starts and opens its window at ...#k=<secret>; other programs on
 * the computer don't know it, so they can't sign with the person's certificates. It's
 * kept for this window (reloads included) and taken out of the address bar.
 */
const helperKey = (() => {
  const name = 'pdftool-helper-key';
  try {
    const found = /^#k=([A-Za-z0-9_-]{16,})$/.exec(location.hash);
    if (found) {
      sessionStorage.setItem(name, found[1]);
      history.replaceState(history.state, '', location.pathname + location.search);
    }
    return sessionStorage.getItem(name) ?? '';
  } catch {
    return '';
  }
})();

/** Ask PDF Tool's local helper to do something with certificates. */
async function call(action, fields = {}) {
  let response;
  try {
    response = await fetch(`/__pdftool_sign/${action}`, {
      method: 'POST',
      headers: { 'X-PDFTool': helperKey || '-', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, lang }), // the helper answers in PDF Tool's language
      cache: 'no-store',
    });
  } catch {
    throw new SignError('unavailable', t(MESSAGES.unavailable));
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* older helpers answer without a body */
  }
  if (!data || data.error) {
    const code = data?.code ?? (response.ok || [404, 405, 501].includes(response.status) ? 'unsupported' : 'failed');
    throw new SignError(code, MESSAGES[code] ? t(MESSAGES[code]) : data?.error ?? t('Signing failed (error {status}).', { status: response.status }));
  }
  return data;
}

/** Ask the helper directly (see verify.js). */
export const callHelper = (action, fields) => call(action, fields);

/**
 * The person's certificates that can sign: { list: [{ id, name, serialNumber, issuer, notBefore,
 * notAfter, kind, purpose }], store }. store is false where only certificate files can sign
 * (PDF Tool for macOS and Linux).
 */
export async function listCertificates() {
  const { certificates, store = true } = await call('certs');
  return { list: certificates, store };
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
 * The signatures in a pdf-lib document: how many signature fields are signed
 * (document timestamps aside), whether it was certified (certified: the changes
 * its certification allows, 1 to 3, or 0), and whether that certification
 * forbids any change (level 1), which another signature would break.
 */
export function signatureInfo(doc) {
  const info = { count: 0, timestamps: 0, locked: false, certified: 0 };
  try {
    const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const visit = (fields, depth) => {
      if (!(fields instanceof PDFArray) || depth > 16) return;
      for (let i = 0; i < fields.size(); i++) {
        const field = fields.lookup(i);
        if (!(field instanceof PDFDict)) continue;
        const value = field.lookup(PDFName.of('V'));
        if (isSignatureField(field) && value instanceof PDFDict) {
          if (value.lookup(PDFName.of('Type')) === PDFName.of('DocTimeStamp')) info.timestamps++;
          else info.count++;
        }
        visit(field.lookup(PDFName.of('Kids')), depth + 1);
      }
    };
    visit(form?.lookup(PDFName.of('Fields')), 0);

    const certification = doc.catalog.lookupMaybe(PDFName.of('Perms'), PDFDict)?.lookupMaybe(PDFName.of('DocMDP'), PDFDict);
    const references = certification?.lookupMaybe(PDFName.of('Reference'), PDFArray);
    for (let i = 0; i < (references?.size() ?? 0); i++) {
      const params = references.lookup(i, PDFDict).lookupMaybe(PDFName.of('TransformParams'), PDFDict);
      const level = params?.lookupMaybe(PDFName.of('P'), PDFNumber)?.asNumber() ?? 2;
      info.certified = level;
      if (level === 1) info.locked = true;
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

/** A rectangle in a page's own coordinates, as { x, y, w, h } on the page as displayed (turned further by turn degrees), from its top-left corner. */
export function viewRect(page, rect, turn = 0) {
  const rot = normAngle(page.getRotation().angle + turn);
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

/** Whether a field, or one of its widgets, is for a signature. */
export function isSignatureField(dict) {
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
 *   image: { bytes, width, height } of a PNG for the stamp (a handwritten
 *          signature or a logo), shown when show.image
 *   reason, location: optional text stored with the signature
 *   certify: 1, 2 or 3 to certify the document, allowing no changes, filling in
 *          forms and signing, or also comments; 0 for an ordinary signature
 *   fields: empty signature fields to add for other people, [{ name, page, w, h, fx, fy }]
 *   tsa: address of a timestamp authority, to timestamp the signature
 *   ltv: add what's needed to check the signature years later (PAdES B-LT, and
 *          B-LTA with a timestamp)
 *   onTimestampError(message): when the timestamp fails; resolves to true to
 *          save the signature without one, false to cancel
 *   onNote(message): something that didn't work out but didn't stop the signing
 *   unlockWith: for a password-protected PDF, its password or its Crypt (see crypt.js)
 */
export async function signPdf(bytes, signer, options) {
  const {
    place = null, field = null, show = STAMP_DEFAULTS, image = null, reason = '', location = '', language = '', certify = 0, fields = [],
    tsa = '', ltv = false, onTimestampError = null, onNote = null, unlockWith = '',
  } = options;
  const date = new Date();
  const reserve = tsa ? RESERVE.timestamped : RESERVE.plain;
  const update = await openUpdate(bytes, unlockWith);
  const { doc, context, changed } = update;

  const pages = doc.getPages();
  const target = field ? emptySignatureFields(doc).find((f) => f.ref[0] === field[0] && f.ref[1] === field[1]) : null;
  if (field && !target) throw new SignError('failed', t('The signature field to sign in is no longer in the PDF.'));
  const page = pages[target ? target.page : clamp(place.page, 0, pages.length - 1)];
  let spot = place;
  if (target) {
    const [vw, vh] = viewSize(page);
    spot = { w: target.w, h: target.h, fx: vw > target.w ? target.x / (vw - target.w) : 0, fy: vh > target.h ? target.y / (vh - target.h) : 0 };
  }
  const picture = show.image && image?.bytes ? image : null;
  const layout = stampLayout(stampItems(signer, { show, reason, location, date, language }), spot.w, spot.h, picture);
  const stamp = await drawStamp(doc, page, layout, spot, picture);
  const signature = addSignature(context, signer, { reason, location, date, reserve, certify });
  if (certify) certifyDocument(doc, changed, signature);
  if (target) fillSignatureField(doc, changed, page, target, stamp, signature);
  else addSignatureField(doc, changed, page, stamp, signature);
  for (const extra of fields) addEmptyField(doc, changed, extra);

  const out = await finishUpdate(bytes, update);
  const { contentsStart, contentsEnd } = fillByteRange(out, bytes.length, reserve);
  const digest = await digestAround(out, contentsStart, contentsEnd);
  const request = signer.pfx ? { digest, pfx: signer.pfx, password: signer.password } : { digest, cert: signer.id };
  if (tsa) request.tsa = tsa;
  const { cms, timestampError } = await call('sign', request);
  if (timestampError && !(await onTimestampError?.(timestampError))) throw new SignError('cancelled', t(MESSAGES.cancelled));
  writeContents(out, contentsStart, cms, reserve);
  if (!ltv) return out;

  // Long-term validation: the certificates and revocation answers, then a timestamp of it all.
  let result = out;
  try {
    const data = await call('validation', { cms });
    result = await addValidationData(out, data, update.crypt);
    if (data.missing?.length) {
      onNote?.(t('Saved with long-term validation data, but without the revocation status of {names}, which couldn’t be fetched.', { names: data.missing.join(', ') }));
    }
  } catch (err) {
    onNote?.(t('Saved without long-term validation data: {reason}', { reason: err.message }));
    return out;
  }
  if (tsa && !timestampError) {
    try {
      result = await addDocumentTimestamp(result, tsa, update.crypt);
    } catch (err) {
      onNote?.(t('Saved with long-term validation data, but without its document timestamp: {reason}', { reason: err.message }));
    }
  }
  return result;
}

/**
 * Add empty signature fields for other people to sign in, as an update after
 * the PDF's bytes, which keeps any signature it has. fields: [{ name, page, w, h, fx, fy }].
 * unlockWith: for a password-protected PDF, its password or its Crypt.
 */
export async function addSignatureFields(bytes, fields, unlockWith = '') {
  return updatePdf(bytes, unlockWith, (doc, changed) => {
    for (const field of fields) addEmptyField(doc, changed, field);
  });
}

/**
 * Change a PDF with an update after its bytes, which keeps its signatures:
 * edit(doc, changed) changes the pdf-lib document, and adds to changed the refs
 * of the objects it had that are different now.
 */
export async function updatePdf(bytes, unlockWith, edit) {
  const update = await openUpdate(bytes, unlockWith);
  edit(update.doc, update.changed);
  return finishUpdate(bytes, update);
}

/**
 * The PDF read for an update: new objects are numbered after all of its own.
 * A password-protected PDF is decrypted with unlockWith, its password or its
 * Crypt; what the update writes is then encrypted the same way (update.crypt).
 */
async function openUpdate(bytes, unlockWith = '') {
  const previous = lastCrossReference(bytes);
  let doc;
  let crypt = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (!/encrypt/i.test(String(err?.message))) throw err;
    crypt = unlockWith instanceof Crypt ? unlockWith : await unlockBytes(bytes, unlockWith);
    doc = await loadUnlocked(bytes, crypt, { keepEncryption: true });
  }
  const { context } = doc;
  // Including the object and cross-reference streams pdf-lib doesn't keep.
  context.largestObjectNumber = Math.max(context.largestObjectNumber, previous.size - 1);
  return { doc, context, previous, firstNew: context.largestObjectNumber + 1, changed: new Set(), crypt };
}

/** The key to a protected PDF that can be changed with password. */
async function unlockBytes(bytes, password) {
  const p = await readProtection(bytes);
  const crypt = p?.supported ? await unlock(p, password) : null;
  if (!crypt) throw new SignError('failed', t('This PDF is password-protected, and PDF Tool can’t open it to add to it.'));
  if (!crypt.fullAccess) throw new SignError('failed', t('This PDF is protected against changes, so nothing can be added to it.'));
  return crypt;
}

/** The PDF's bytes followed by the update. */
async function finishUpdate(bytes, { context, changed, firstNew, previous, crypt }) {
  const separator = bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d ? '' : '\n';
  const update = await writeUpdate(context, changed, firstNew, previous, bytes.length + separator.length, crypt);
  const out = new Uint8Array(bytes.length + separator.length + update.length);
  out.set(bytes);
  out.set(ascii(separator), bytes.length);
  out.set(update, bytes.length + separator.length);
  return out;
}

/** SHA-256, in hex, of everything but the signature's placeholder. */
async function digestAround(out, contentsStart, contentsEnd) {
  const signed = new Uint8Array(out.length - (contentsEnd - contentsStart));
  signed.set(out.subarray(0, contentsStart));
  signed.set(out.subarray(contentsEnd), contentsStart);
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', signed)));
}

function writeContents(out, contentsStart, base64, reserve) {
  const hex = toHex(base64ToBytes(base64));
  if (hex.length > reserve * 2) throw new SignError('failed', t('The signature is larger than the space reserved for it.'));
  for (let i = 0; i < hex.length; i++) out[contentsStart + 1 + i] = hex.charCodeAt(i);
}

/** The Document Security Store: the certificates, OCSP answers and CRLs (base64) the helper gathered. */
async function addValidationData(bytes, { certs = [], ocsps = [], crls = [] }, crypt = null) {
  if (!certs.length && !ocsps.length && !crls.length) throw new Error(t('none could be fetched.'));
  const update = await openUpdate(bytes, crypt ?? '');
  const { doc, context, changed } = update;
  const dss = child(context, changed, { obj: doc.catalog, ref: context.trailerInfo.Root }, 'DSS', () => context.obj({}));
  for (const [key, list] of [['Certs', certs], ['OCSPs', ocsps], ['CRLs', crls]]) {
    if (!list.length) continue;
    const array = child(context, changed, dss, key, () => context.obj([]));
    for (const item of list) array.obj.push(context.register(context.flateStream(base64ToBytes(item))));
  }
  return finishUpdate(bytes, update);
}

/** A timestamp of the whole document, signature and validation data included (PAdES B-LTA). */
async function addDocumentTimestamp(bytes, tsa, crypt = null) {
  const reserve = RESERVE.plain;
  const update = await openUpdate(bytes, crypt ?? '');
  const { doc, context, changed } = update;
  const value = context.register(
    context.obj({
      Type: 'DocTimeStamp',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'ETSI.RFC3161',
      ByteRange: [0, '**********', '**********', '**********'],
      Contents: PDFHexString.of('0'.repeat(reserve * 2)),
    }),
  );
  const form = signatureForm(doc, changed);
  const fields = child(context, changed, form, 'Fields', () => context.obj([]));
  const page = doc.getPages()[0];
  const widget = context.register(
    context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of(uniqueFieldName(fields.obj, 'Timestamp')), V: value, F: 4 | 128, P: page.ref, Rect: [0, 0, 0, 0] }),
  );
  fields.obj.push(widget);
  child(context, changed, { obj: page.node, ref: page.ref }, 'Annots', () => context.obj([])).obj.push(widget);

  const out = await finishUpdate(bytes, update);
  const { contentsStart, contentsEnd } = fillByteRange(out, bytes.length, reserve);
  const { token } = await call('timestamp', { digest: await digestAround(out, contentsStart, contentsEnd), tsa });
  writeContents(out, contentsStart, token, reserve);
  return out;
}

/** The signature dictionary, with placeholders for the byte range and the signature. */
function addSignature(context, signer, { reason, location, date, reserve, certify }) {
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
      Reference: certify
        ? [{ Type: 'SigRef', TransformMethod: 'DocMDP', TransformParams: { Type: 'TransformParams', P: certify, V: '1.2' } }]
        : undefined,
    }),
  );
}

/** Make the signature the document's certification: the catalog's DocMDP permission. */
function certifyDocument(doc, changed, signature) {
  const { context, catalog } = doc;
  const perms = child(context, changed, { obj: catalog, ref: context.trailerInfo.Root }, 'Perms', () => context.obj({}));
  perms.obj.set(PDFName.of('DocMDP'), signature);
}

/** An empty signature field for someone else to sign in, with a light dashed frame and its name. */
function addEmptyField(doc, changed, { name, page: index, w, h, fx, fy }) {
  const { context } = doc;
  const page = doc.getPages()[clamp(index, 0, doc.getPageCount() - 1)];
  const form = signatureForm(doc, changed, 1);
  const fields = child(context, changed, form, 'Fields', () => context.obj([]));
  const { rect, matrix } = spotRect(page, { w, h, fx, fy });
  const label = safeText(FONTS.regular, name);
  const size = clamp(Math.min(h * 0.2, 8), 3, 8);
  const ops = [
    'q', '0.55 0.6 0.68 RG 0.6 w [3 2] 0 d', `0.3 0.3 ${num(w - 0.6)} ${num(h - 0.6)} re S`,
    'BT', '0.45 0.5 0.58 rg', `/F1 ${num(size)} Tf`, `1 0 0 1 ${num(Math.min(4, w * 0.05))} ${num(h - size - Math.min(3, h * 0.08))} Tm`,
    `${FONTS.regular.encodeText(fitText((t, s) => FONTS.regular.widthOfTextAtSize(t, s), label, size, Math.max(1, w - 8)))} Tj`, 'ET', 'Q',
  ];
  const appearance = context.register(
    context.stream(ops.join('\n'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, w, h],
      Matrix: matrix,
      Resources: { Font: { F1: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' })) } },
    }),
  );
  const widget = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFHexString.fromText(uniqueFieldName(fields.obj, name)),
      F: 4, // print
      P: page.ref,
      Rect: rect,
      AP: { N: appearance },
    }),
  );
  fields.obj.push(widget);
  child(context, changed, { obj: page.node, ref: page.ref }, 'Annots', () => context.obj([])).obj.push(widget);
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

/** The PDF's form, marked as holding signature fields (1), and signatures that updates must keep (2). */
function signatureForm(doc, changed, sigFlags = 3) {
  const { context, catalog } = doc;
  const form = child(context, changed, { obj: catalog, ref: context.trailerInfo.Root }, 'AcroForm', () => context.obj({}));
  const flags = form.obj.lookup(PDFName.of('SigFlags'));
  form.obj.set(PDFName.of('SigFlags'), PDFNumber.of((flags instanceof PDFNumber ? flags.asNumber() : 0) | sigFlags));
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

/** A field name not taken yet: the name asked for, else it followed by a number. Dots separate field names, so none. */
function uniqueFieldName(fields, wanted = 'Signature') {
  const taken = new Set();
  for (let i = 0; i < fields.size(); i++) {
    const name = fields.lookup(i)?.lookup?.(PDFName.of('T'));
    if (name instanceof PDFString || name instanceof PDFHexString) taken.add(name.decodeText());
  }
  const base = String(wanted).replace(/\./g, ' ').trim() || 'Signature';
  if (base !== 'Signature' && base !== 'Timestamp' && !taken.has(base)) return base;
  let n = 1;
  while (taken.has(`${base}${n}`)) n++;
  return `${base}${n}`;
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
  if (!(offset >= 0 && offset < bytes.length)) throw new SignError('damaged', t(MESSAGES.damaged));

  const head = latin1(bytes.subarray(offset, Math.min(bytes.length, offset + 64)));
  const stream = /^\s*\d+\s+\d+\s+obj/.test(head);
  if (!stream && !/^\s*xref/.test(head)) throw new SignError('damaged', t(MESSAGES.damaged));
  // The trailer follows a table; a stream's dictionary starts it.
  const trailerAt = stream ? offset : indexOf(bytes, 'trailer', offset);
  const trailer = trailerAt < 0 ? '' : latin1(bytes.subarray(trailerAt, Math.min(bytes.length, trailerAt + 4096)));
  const size = Number(/\/Size\s+(\d+)/.exec(trailer)?.[1] ?? 0);
  return { offset, stream, size };
}

/**
 * The objects the update adds or rewrites, then a cross-reference section of
 * the same kind as the PDF's last one. With crypt, the objects are encrypted.
 */
async function writeUpdate(context, changed, firstNew, previous, start, crypt = null) {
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
  for (const ref of refs) {
    const obj = context.lookup(ref);
    writeObject(ref, crypt ? await crypt.encryptObject(ref, obj) : obj);
  }

  // A protected PDF's ID is part of its key, and its Encrypt dictionary says how to open it.
  const { Root, Info, ID, Encrypt } = context.trailerInfo;
  const trailer = (size) => ({ Size: size, Root, Info, ID, Encrypt, Prev: previous.offset });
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
  if (at < 0 || indexOf(bytes, BYTE_RANGE_PLACEHOLDER, at + 1) >= 0) throw new Error(t('The signature’s placeholder can’t be found.'));
  const marker = indexOf(bytes, '/Contents <', at);
  const contentsStart = marker + '/Contents '.length;
  const contentsEnd = contentsStart + reserve * 2 + 2;
  if (marker < 0 || bytes[contentsEnd - 1] !== 0x3e /* > */) throw new Error(t('The signature’s placeholder can’t be found.'));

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

/**
 * The language a stamp is written in: the one chosen (en, es or pt), else
 * PDF Tool's. It is a choice of its own: a document in Spanish may well be
 * signed by someone who uses PDF Tool in Portuguese.
 */
export function stampLanguage(chosen) {
  if (STAMP_TEXT[chosen]) return chosen;
  return lang === 'pt-BR' ? 'pt' : STAMP_TEXT[lang] ? lang : 'en';
}

/** What the stamp can show, and what it shows unless the person chooses otherwise. */
export const STAMP_DEFAULTS = { image: true, heading: true, name: true, id: true, date: true, time: true, reason: true, location: true, issuer: false };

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
export function stampItems(signer, { show = STAMP_DEFAULTS, reason = '', location = '', date = new Date(), language = '' } = {}) {
  const words = STAMP_TEXT[stampLanguage(language)];
  const items = [];
  if (show.heading) items.push({ text: words.signedBy });
  if (show.name) items.push({ text: holderName(signer), bold: true });
  const id = show.id && idNumber(signer);
  if (id) items.push({ text: `${id.label}: ${id.number}` });
  const when = [show.date && formatDay(date), show.time && formatTime(date)].filter(Boolean).join(' ');
  if (when) items.push({ text: `${show.date ? words.date : words.time}: ${when}` });
  if (show.reason && reason) items.push({ text: `${words.reason}: ${reason}` });
  if (show.location && location) items.push({ text: `${words.location}: ${location}` });
  if (show.issuer && signer?.issuer) items.push({ text: `${words.issuer}: ${signer.issuer}` });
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

/** Writing the standard PDF fonts don't have (Greek, Cyrillic, Chinese…) is drawn by the browser, in this font. */
const BROWSER_FONT = 'Helvetica, Arial, "Segoe UI", "Noto Sans", sans-serif';
let measuring = null;

/** How wide a line is, in points at size: in the PDF's font, or as the browser draws it. */
function measure(line) {
  if (!line.picture) {
    const font = line.bold ? FONTS.bold : FONTS.regular;
    return (text, size) => font.widthOfTextAtSize(text, size);
  }
  return (text, size) => {
    measuring ??= document.createElement('canvas').getContext('2d');
    measuring.font = `${line.bold ? 'bold ' : ''}100px ${BROWSER_FONT}`;
    return (measuring.measureText(text).width / 100) * size;
  };
}

function encodable(font, text) {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lay the stamp out in a box of w x h points: the picture, if any (a handwritten
 * signature or a logo, { width, height }), then the text, as large as fits,
 * wrapping lines when the box is narrow and tall. Used for the PDF and for the
 * on-screen preview, so both show the same. Returns { w, h, bar, lines, image }
 * where each line is { text, size, bold, picture, x, y, width }, y being its
 * baseline from the top, and image is the picture's { x, y, w, h } from the top.
 */
export function stampLayout(items, w, h, image = null) {
  const bar = clamp(w * 0.014, 1.5, 4);
  const pad = clamp(Math.min(w, h) * 0.09, 1.5, 7);
  let room = { x: bar + pad, y: pad, w: Math.max(1, w - bar - 2 * pad), h: Math.max(1, h - 2 * pad) };
  let picture = null;
  if (image?.width > 0 && image?.height > 0) {
    const aspect = image.width / image.height;
    const fit = (rw, rh) => (rw / rh > aspect ? [rh * aspect, rh] : [rw, rw / aspect]);
    if (!items.length) {
      const [iw, ih] = fit(room.w, room.h);
      picture = { x: room.x + (room.w - iw) / 2, y: room.y + (room.h - ih) / 2, w: iw, h: ih };
      room = null;
    } else if (room.w / room.h >= 2.4) {
      // A wide stamp: the picture on the left, the text beside it.
      const [iw, ih] = fit(room.w * 0.42, room.h);
      picture = { x: room.x, y: room.y + (room.h - ih) / 2, w: iw, h: ih };
      room = { ...room, x: room.x + iw + pad, w: Math.max(1, room.w - iw - pad) };
    } else {
      // Otherwise the picture on top, the text under it.
      const [iw, ih] = fit(room.w, room.h * 0.5);
      const gap = pad * 0.6;
      picture = { x: room.x, y: room.y, w: iw, h: ih };
      room = { ...room, y: room.y + ih + gap, h: Math.max(1, room.h - ih - gap) };
    }
  }
  return { w, h, bar, lines: room ? layoutText(items, room) : [], image: picture };
}

function layoutText(items, room) {
  const prepared = items.map((item) => {
    const text = String(item.text).normalize('NFC').replace(/[\u0000-\u001f]+/g, ' ');
    return { ...item, text, bold: Boolean(item.bold), picture: !encodable(item.bold ? FONTS.bold : FONTS.regular, text) };
  });
  const set = (size, wrap) => prepared.flatMap((item) => {
    const width = measure(item);
    const s = item.bold ? size * NAME_SCALE : size;
    const texts = wrap ? wrapText(width, item.text, s, room.w) : [item.text];
    return texts.map((text) => ({ text, size: s, bold: item.bold, picture: item.picture, width: width(text, s) }));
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
      const width = measure(l);
      const text = fitText(width, l.text, l.size, room.w);
      return { ...l, text, width: width(text, l.size) };
    });
  }

  let y = room.y + Math.max(0, (room.h - blockHeight(lines)) / 2);
  for (const line of lines) {
    y += ASCENT * line.size;
    Object.assign(line, { x: room.x, y });
    y += (LINE - ASCENT) * line.size;
  }
  return lines;
}

function blockHeight(lines) {
  if (!lines.length) return 0;
  // From the top of the first line to the bottom of the last one's descenders.
  return lines.reduce((sum, l) => sum + LINE * l.size, 0) - (LINE - 1) * lines.at(-1).size;
}

/** Break text into lines no wider than width, between words where possible. widthOf(text, size) measures. */
function wrapText(widthOf, text, size, width) {
  const lines = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (widthOf(joined, size) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    // A word too long for a line of its own is split.
    while ([...word].length > 1 && widthOf(word, size) > width) {
      const chars = [...word];
      let n = chars.length - 1;
      while (n > 1 && widthOf(chars.slice(0, n).join(''), size) > width) n--;
      lines.push(chars.slice(0, n).join(''));
      word = chars.slice(n).join('');
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const COLORS = { bar: '#2f6fed', border: '#8c99ad', text: '#1a1c24' };

/**
 * The stamp as SVG elements for a viewBox of "0 0 w h": what drawStamp puts into
 * the PDF. imageUrl is the picture's address (a data: URL), when it has one.
 */
export function stampSvg({ w, h, bar, lines, image }, imageUrl = null) {
  return (
    `<rect width="${num(bar)}" height="${num(h)}" fill="${COLORS.bar}"/>` +
    `<rect x="0.3" y="0.3" width="${num(w - 0.6)}" height="${num(h - 0.6)}" fill="none" stroke="${COLORS.border}" stroke-width="0.6"/>` +
    (image && imageUrl
      ? `<image href="${escapeHtml(imageUrl)}" x="${num(image.x)}" y="${num(image.y)}" width="${num(image.w)}" height="${num(image.h)}" preserveAspectRatio="none"/>`
      : '') +
    lines.map((l) =>
      `<text x="${num(l.x)}" y="${num(l.y)}" font-size="${num(l.size)}"${l.bold ? ' font-weight="bold"' : ''} fill="${COLORS.text}"` +
      (l.picture ? ` font-family="${escapeHtml(BROWSER_FONT)}"` : '') +
      // Pin each line to its width in the PDF, whichever font the browser uses.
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
 * picture: the PNG of the stamp's image, { bytes }, when layout has one.
 */
async function drawStamp(doc, page, layout, place, picture) {
  const { context } = doc;
  const { w, h, bar } = layout;
  const fonts = {
    F1: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' })),
    F2: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' })),
  };
  const images = {};
  const embed = async (bytes) => {
    const image = await doc.embedPng(bytes);
    await image.embed();
    const name = `Im${Object.keys(images).length}`;
    images[name] = image.ref;
    return name;
  };
  const ops = [
    'q',
    '0.184 0.435 0.929 rg', `0 0 ${num(bar)} ${num(h)} re f`,
    '0.55 0.6 0.68 RG 0.6 w', `0.3 0.3 ${num(w - 0.6)} ${num(h - 0.6)} re S`,
  ];
  if (layout.image && picture?.bytes) {
    const r = layout.image;
    ops.push('q', `${num(r.w)} 0 0 ${num(r.h)} ${num(r.x)} ${num(h - r.y - r.h)} cm`, `/${await embed(picture.bytes)} Do`, 'Q');
  }
  const text = layout.lines.filter((l) => !l.picture);
  if (text.length) {
    ops.push('BT', '0.1 0.11 0.14 rg');
    for (const line of text) {
      const font = line.bold ? FONTS.bold : FONTS.regular;
      ops.push(`/${line.bold ? 'F2' : 'F1'} ${num(line.size)} Tf`, `1 0 0 1 ${num(line.x)} ${num(h - line.y)} Tm`, `${font.encodeText(line.text)} Tj`);
    }
    ops.push('ET');
  }
  // Writing the standard fonts don't have, drawn by the browser into a picture.
  for (const line of layout.lines.filter((l) => l.picture)) {
    const shot = await textPicture(line);
    ops.push('q', `${num(shot.w)} 0 0 ${num(shot.h)} ${num(line.x)} ${num(h - line.y - shot.descent)} cm`, `/${await embed(shot.bytes)} Do`, 'Q');
  }
  ops.push('Q');

  const { rect, matrix } = spotRect(page, place);
  const appearance = context.register(
    context.stream(ops.join('\n'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, w, h],
      Matrix: matrix,
      Resources: { Font: fonts, ...(Object.keys(images).length ? { XObject: images } : {}) },
    }),
  );
  return { rect, appearance };
}

/**
 * Where a spot on the page as displayed is in the page's own coordinates: its
 * Rect, and the Matrix that turns an appearance by the page's rotation, which
 * keeps it upright on screen (viewers scale it from its BBox to fill Rect).
 */
function spotRect(page, place) {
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
  const rad = (rot * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
  return { rect, matrix: [cos, sin, -sin, cos, 0, 0] };
}

/** A line of text as a sharp transparent PNG: { bytes, w, h, descent } in points. */
async function textPicture(line) {
  const scale = 8; // pixels per point: print quality at the stamp's size
  const ascent = line.size * 0.95;
  const descent = line.size * 0.3;
  const w = Math.max(1, line.width + line.size * 0.1);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil((ascent + descent) * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.font = `${line.bold ? 'bold ' : ''}${line.size}px ${BROWSER_FONT}`;
  ctx.fillStyle = COLORS.text;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(line.text, 0, ascent, line.width);
  const blob = await canvasToBlob(canvas, 'image/png');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h: ascent + descent, descent };
}

/** Shorten text with an ellipsis until it fits the width. widthOf(text, size) measures. */
function fitText(widthOf, text, size, width) {
  if (widthOf(text, size) <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && widthOf(`${chars.join('').trimEnd()}…`, size) > width) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** The standard PDF fonts only cover Western European letters: replace anything else (for labels). */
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
