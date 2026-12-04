// Checking the signatures inside a PDF.
//
// Everything about the document itself is checked here, in the browser: that the
// bytes each signature covers are unchanged (their hash matches the one signed),
// that the signature over that hash is mathematically valid for the signer's
// certificate, which timestamps vouch for when it was signed, and what was added
// to the PDF after each signature. Whether the certificates come from an
// authority Windows trusts, and whether they have been revoked, is asked of
// PDF Tool's helper (see checkTrust), which asks their issuers online.

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import * as der from './der.js';
import { callHelper } from './sign.js';
import { t } from './i18n.js';

const OID = {
  signedData: '1.2.840.113549.1.7.2',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  timestampToken: '1.2.840.113549.1.9.16.2.14',
  rsa: '1.2.840.113549.1.1.1',
  rsaPss: '1.2.840.113549.1.1.10',
  ec: '1.2.840.10045.2.1',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  serialNumber: '2.5.4.5',
  subjectKeyId: '2.5.29.14',
};
const HASHES = {
  '1.3.14.3.2.26': 'SHA-1',
  '2.16.840.1.101.3.4.2.1': 'SHA-256',
  '2.16.840.1.101.3.4.2.2': 'SHA-384',
  '2.16.840.1.101.3.4.2.3': 'SHA-512',
};
const SIGNATURE_HASHES = {
  '1.2.840.113549.1.1.5': 'SHA-1',
  '1.2.840.113549.1.1.11': 'SHA-256',
  '1.2.840.113549.1.1.12': 'SHA-384',
  '1.2.840.113549.1.1.13': 'SHA-512',
  '1.2.840.10045.4.1': 'SHA-1',
  '1.2.840.10045.4.3.2': 'SHA-256',
  '1.2.840.10045.4.3.3': 'SHA-384',
  '1.2.840.10045.4.3.4': 'SHA-512',
};
const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32], '1.3.132.0.34': ['P-384', 48], '1.3.132.0.35': ['P-521', 66] };
const DETACHED = new Set(['ETSI.CAdES.detached', 'adbe.pkcs7.detached']);

/**
 * The signatures and document timestamps of a PDF, checked: bytes is the file,
 * doc the same file read by pdf-lib. Resolves to { items, ltv, dssCerts } where
 * ltv says whether the PDF carries long-term validation data, dssCerts are the
 * certificates in it (DER), and each item is
 *   { type: 'signature' | 'timestamp', field, page, name, reason, location,
 *     when, whenSource: 'timestamp' | 'claimed', integrity: 'valid' | 'changed' |
 *     'invalid' | 'unsupported', detail, whole, later, certified, cert, certs,
 *     timestamp, end, range }
 * (see readOne).
 */
export async function readSignatures(bytes, doc) {
  const items = [];
  for (const field of signedFields(doc)) {
    try {
      items.push(await readOne(bytes, field));
    } catch (err) {
      items.push({ type: 'signature', field: field.name, page: field.page, integrity: 'invalid', detail: t('The signature can’t be read ({reason}).', { reason: err.message }) });
    }
  }
  items.sort((a, b) => (a.end ?? Infinity) - (b.end ?? Infinity));
  describeLaterChanges(bytes, items);
  let ltv = false;
  const dssCerts = [];
  try {
    const dss = doc.catalog.lookupMaybe(PDFName.of('DSS'), PDFDict);
    ltv = ['Certs', 'OCSPs', 'CRLs'].some((key) => (dss?.lookupMaybe(PDFName.of(key), PDFArray)?.size() ?? 0) > 0);
    const certs = dss?.lookupMaybe(PDFName.of('Certs'), PDFArray);
    for (let i = 0; i < (certs?.size() ?? 0); i++) {
      try {
        const stream = certs.lookup(i);
        if (stream instanceof PDFRawStream) dssCerts.push(decodePDFRawStream(stream).decode());
      } catch {
        /* an unreadable certificate: the others still help */
      }
    }
  } catch {
    /* no usable DSS */
  }
  return { items, ltv, dssCerts };
}

/**
 * Ask PDF Tool's helper whether the certificates of an item (see readSignatures)
 * are trusted and not revoked: { signer, tsa }, each the helper's answer
 * { trust, timeValid, revocation, revokedOn, detail, chain }, or null. extra
 * are more certificates to build the chains with (the PDF's validation data).
 */
export async function checkTrust(item, extra = []) {
  const ask = (certs, when, timestamped) => {
    const all = [...certs, ...extra.filter((c) => !certs.some((d) => der.sameBytes(c, d)))];
    return callHelper('trust', { certs: all.map(toBase64).join(','), time: when ? when.toISOString() : '', timestamped: timestamped ? '1' : '0' });
  };
  const result = { signer: null, tsa: null };
  if (item.certs?.length) result.signer = await ask(item.certs, item.when, item.whenSource === 'timestamp');
  if (item.type === 'signature' && item.timestamp?.ok && item.timestamp.certs.length) {
    result.tsa = await ask(item.timestamp.certs, item.timestamp.time, true);
  }
  return result;
}

// ---- Reading one signature ----

async function readOne(bytes, { name: field, page, value: v }) {
  const nameOf = (key) => {
    const n = v.lookup(PDFName.of(key));
    return n instanceof PDFName ? n.decodeText() : '';
  };
  const textOf = (key) => {
    const s = v.lookup(PDFName.of(key));
    return s instanceof PDFString || s instanceof PDFHexString ? s.decodeText().trim() : '';
  };
  const item = {
    type: nameOf('Type') === 'DocTimeStamp' || nameOf('SubFilter') === 'ETSI.RFC3161' ? 'timestamp' : 'signature',
    field,
    page,
    name: textOf('Name'),
    reason: textOf('Reason'),
    location: textOf('Location'),
    when: signingDate(v),
    whenSource: 'claimed',
    certified: certificationLevel(v),
    integrity: 'unsupported',
    detail: '',
    cert: null,
    certs: [],
    timestamp: null,
  };

  const range = v.lookup(PDFName.of('ByteRange'));
  const numbers = range instanceof PDFArray ? range.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : [];
  const [a, b, c, d] = numbers;
  const sane =
    numbers.length === 4 && a === 0 && b > 0 && c > b && d >= 0 && c + d <= bytes.length &&
    bytes[b] === 0x3c /* < */ && bytes[c - 1] === 0x3e /* > */;
  if (!sane) {
    return { ...item, integrity: 'invalid', detail: t('Its byte range is damaged, so it doesn’t say which part of the file it signs.') };
  }
  item.range = numbers;
  item.end = c + d;
  const signed = new Uint8Array(b + d);
  signed.set(bytes.subarray(0, b));
  signed.set(bytes.subarray(c, c + d), b);

  const contents = v.lookup(PDFName.of('Contents'));
  const blob = contents instanceof PDFHexString || contents instanceof PDFString ? contents.asBytes() : null;
  if (!blob?.length) return { ...item, integrity: 'invalid', detail: t('It has no signature value.') };
  const subFilter = nameOf('SubFilter');

  if (item.type === 'timestamp') {
    const token = await checkToken(blob, signed);
    Object.assign(item, {
      integrity: token.integrity,
      detail: token.detail,
      cert: token.cert,
      certs: token.certs,
      name: token.cert?.subject.name ?? item.name,
      when: token.time ?? item.when,
      whenSource: token.time ? 'timestamp' : 'claimed',
      timestamp: token,
    });
    return item;
  }
  if (!DETACHED.has(subFilter)) {
    return { ...item, detail: t('PDF Tool can’t check this kind of signature ({kind}). Acrobat Reader can.', { kind: subFilter || '?' }) };
  }

  const cms = parseCms(blob);
  const result = await verifySigner(cms, signed);
  Object.assign(item, result, { certs: orderCertificates(cms.certs, result.cert) });
  if (!item.name) item.name = result.cert?.subject.name ?? '';
  const claimed = cms.signer?.attributes.get(OID.signingTime);
  if (!item.when && claimed) item.when = der.time(claimed);

  // A timestamp of the signature value says when it existed (PAdES B-T).
  const token = cms.signer?.unsigned.get(OID.timestampToken);
  if (token) {
    item.timestamp = await checkToken(der.whole(token), cms.signer.signature);
    if (item.timestamp.ok) {
      item.when = item.timestamp.time;
      item.whenSource = 'timestamp';
    }
  }
  return item;
}

function signingDate(v) {
  const m = v.lookup(PDFName.of('M'));
  try {
    if (m instanceof PDFString) return m.decodeDate();
    if (m instanceof PDFHexString) return PDFString.of(m.decodeText()).decodeDate();
  } catch {
    /* not a date */
  }
  return null;
}

/** For a certification signature, the changes it allows: 1 none, 2 forms and signing, 3 also comments. */
function certificationLevel(v) {
  const references = v.lookup(PDFName.of('Reference'));
  if (!(references instanceof PDFArray)) return null;
  for (let i = 0; i < references.size(); i++) {
    const ref = references.lookup(i);
    if (!(ref instanceof PDFDict) || ref.lookup(PDFName.of('TransformMethod')) !== PDFName.of('DocMDP')) continue;
    const p = ref.lookupMaybe(PDFName.of('TransformParams'), PDFDict)?.lookupMaybe(PDFName.of('P'), PDFNumber);
    return p ? p.asNumber() : 2;
  }
  return null;
}

/** The signed fields of the PDF's form: [{ name, page, value }]. */
function signedFields(doc) {
  const found = [];
  const pageOf = new Map();
  let pages = [];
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
    /* pages that can't be read: no page numbers */
  }
  const T = PDFName.of('T');
  const visit = (list, prefix, depth) => {
    if (!(list instanceof PDFArray) || depth > 16) return;
    for (let i = 0; i < list.size(); i++) {
      try {
        const ref = list.get(i);
        const field = list.lookup(i);
        if (!(field instanceof PDFDict)) continue;
        const partial = field.lookup(T);
        const name = [prefix, partial instanceof PDFString || partial instanceof PDFHexString ? partial.decodeText() : ''].filter(Boolean).join('.');
        const kids = field.lookup(PDFName.of('Kids'));
        if (kids instanceof PDFArray && kids.asArray().some((_, k) => kids.lookup(k) instanceof PDFDict && kids.lookup(k).has(T))) {
          visit(kids, name, depth + 1);
          continue;
        }
        const value = field.lookup(PDFName.of('V'));
        if (!(value instanceof PDFDict) || !isSignature(field)) continue;
        const widget = kids instanceof PDFArray && kids.size() ? kids.get(0) : ref;
        let page = pageOf.get(widget);
        if (page === undefined) {
          const p = (kids instanceof PDFArray && kids.size() ? kids.lookup(0) : field)?.get?.(PDFName.of('P'));
          page = pages.findIndex((pg) => pg.ref === p);
        }
        found.push({ name: name || 'Signature', page: page >= 0 ? page : null, value });
      } catch {
        /* a field that can't be read */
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

function isSignature(dict) {
  for (let d = dict, depth = 0; d instanceof PDFDict && depth < 16; d = d.lookup(PDFName.of('Parent')), depth++) {
    const type = d.lookup(PDFName.of('FT'));
    if (type) return type === PDFName.of('Sig');
  }
  return false;
}

// ---- What happened after each signature ----

/**
 * For each item: whole, whether it covers the whole file; and later, what the
 * updates after the part it covers added: { signatures, timestamps, validation, other }.
 */
function describeLaterChanges(bytes, items) {
  let fileEnd = bytes.length;
  while (fileEnd > 0 && [0x00, 0x09, 0x0a, 0x0d, 0x20].includes(bytes[fileEnd - 1])) fileEnd--;
  const ends = [];
  for (let i = find(bytes, '%%EOF', 0); i >= 0; i = find(bytes, '%%EOF', i + 5)) {
    let end = i + 5;
    if (bytes[end] === 0x0d) end++;
    if (bytes[end] === 0x0a) end++;
    ends.push(end);
  }
  const near = (x, y) => Math.abs(x - y) <= 2;
  for (const item of items) {
    if (!item.end) continue;
    item.whole = item.end >= fileEnd;
    const later = { signatures: 0, timestamps: 0, validation: 0, other: 0 };
    let previous = item.end;
    for (const end of ends) {
      if (end <= item.end + 2) continue;
      const other = items.find((o) => o !== item && o.end && near(o.end, end));
      if (other) later[other.type === 'timestamp' ? 'timestamps' : 'signatures']++;
      else if (/\/DSS\b|\/DocTimeStamp\b/.test(new TextDecoder('latin1').decode(bytes.subarray(previous, end)))) later.validation++;
      else later.other++;
      previous = end;
    }
    if (!item.whole && !ends.some((end) => end > item.end + 2)) later.other++; // bytes after it that aren't a complete update
    item.later = later;
  }
}

function find(bytes, text, from) {
  const first = text.charCodeAt(0);
  outer: for (let i = bytes.indexOf(first, from); i >= 0 && i <= bytes.length - text.length; i = bytes.indexOf(first, i + 1)) {
    for (let k = 1; k < text.length; k++) if (bytes[i + k] !== text.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

// ---- CMS ----

/** A CMS SignedData: { certs, signer, contentType, content }. */
function parseCms(bytes) {
  const info = der.read(bytes, 0);
  const [type, wrapped] = der.kids(info);
  if (der.oid(type) !== OID.signedData) throw new Error('not a CMS signature');
  const parts = der.kids(der.kids(wrapped)[0]);
  const encapsulated = der.kids(parts[2]);
  const contentType = der.oid(encapsulated[0]);
  const content = encapsulated[1] ? der.octets(der.kids(encapsulated[1])[0]) : null;
  const certs = [];
  let i = 3;
  for (; parts[i] && (parts[i].tag === 0xa0 || parts[i].tag === 0xa1); i++) {
    if (parts[i].tag !== 0xa0) continue;
    for (const node of der.kids(parts[i])) {
      if (node.tag !== 0x30) continue; // other kinds of certificate
      try {
        certs.push(parseCertificate(der.whole(node)));
      } catch {
        /* an unreadable certificate */
      }
    }
  }
  const signers = parts[i] ? der.kids(parts[i]) : [];
  return { certs, contentType, content, signer: signers[0] ? parseSignerInfo(signers[0]) : null };
}

function parseSignerInfo(node) {
  const f = der.kids(node);
  let i = 1;
  const sid = f[i++];
  const digestAlgorithm = der.oid(der.kids(f[i++])[0]);
  const signedAttributes = f[i]?.tag === 0xa0 ? f[i++] : null;
  const algorithm = der.kids(f[i++]);
  const signature = der.content(f[i++]);
  const unsignedAttributes = f[i]?.tag === 0xa1 ? f[i] : null;
  return {
    sid,
    digestAlgorithm,
    signedAttributes,
    attributes: attributeMap(signedAttributes),
    signatureAlgorithm: der.oid(algorithm[0]),
    signatureParameters: algorithm[1] ?? null,
    signature,
    unsigned: attributeMap(unsignedAttributes),
  };
}

/** oid -> the first value of each attribute. */
function attributeMap(node) {
  const map = new Map();
  if (!node) return map;
  for (const attribute of der.kids(node)) {
    const [type, values] = der.kids(attribute);
    const first = der.kids(values)[0];
    if (first) map.set(der.oid(type), first);
  }
  return map;
}

/**
 * Check a signer's signature over content: the digest it signed must be the
 * content's, and the signature valid for its certificate.
 * Returns { integrity, detail, cert }.
 */
async function verifySigner(cms, content) {
  const signer = cms.signer;
  if (!signer) return { integrity: 'invalid', detail: t('The signature has no signer.'), cert: null };
  const cert = cms.certs.find((c) => isSigner(c, signer.sid)) ?? null;
  if (!cert) return { integrity: 'unsupported', detail: t('The signer’s certificate isn’t in the signature, so it can’t be checked.'), cert };
  const hash = HASHES[signer.digestAlgorithm];
  if (!hash) return { integrity: 'unsupported', detail: t('The signature uses a hash PDF Tool doesn’t know.'), cert };

  let data = content;
  if (signer.signedAttributes) {
    const expected = signer.attributes.get(OID.messageDigest);
    const actual = new Uint8Array(await crypto.subtle.digest(hash, content));
    if (!expected || !der.sameBytes(der.content(expected), actual)) {
      return { integrity: 'changed', detail: t('The signed part of the document has been changed since it was signed.'), cert };
    }
    // The signature is over the attributes, encoded as a SET.
    data = der.whole(signer.signedAttributes).slice();
    data[0] = 0x31;
  }
  const valid = await verifyWithKey(cert, signer, hash, data);
  if (valid === null) return { integrity: 'unsupported', detail: t('The signature uses a kind of key PDF Tool can’t check.'), cert };
  if (!valid) return { integrity: 'invalid', detail: t('The signature doesn’t match the signer’s certificate.'), cert };
  return { integrity: 'valid', detail: '', cert };
}

function isSigner(cert, sid) {
  if (sid.tag === 0x30) {
    const [issuer, serial] = der.kids(sid);
    return der.sameBytes(der.whole(issuer), cert.issuerRaw) && der.sameBytes(der.unsigned(serial), cert.serial);
  }
  if (sid.tag === 0x80) return der.sameBytes(der.content(sid), cert.keyId);
  return false;
}

async function verifyWithKey(cert, signer, hash, data) {
  const signature = signer.signature;
  try {
    if (cert.keyAlgorithm === OID.rsa) {
      if (signer.signatureAlgorithm === OID.rsaPss) {
        const pss = pssParameters(signer.signatureParameters);
        const key = await crypto.subtle.importKey('spki', cert.spki, { name: 'RSA-PSS', hash: pss.hash }, false, ['verify']);
        return await crypto.subtle.verify({ name: 'RSA-PSS', saltLength: pss.saltLength }, key, signature, data);
      }
      const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: SIGNATURE_HASHES[signer.signatureAlgorithm] ?? hash };
      const key = await crypto.subtle.importKey('spki', cert.spki, algorithm, false, ['verify']);
      return await crypto.subtle.verify(algorithm, key, signature, data);
    }
    if (cert.keyAlgorithm === OID.ec) {
      const [curve, size] = CURVES[cert.curve] ?? [];
      if (!curve) return null;
      const key = await crypto.subtle.importKey('spki', cert.spki, { name: 'ECDSA', namedCurve: curve }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: SIGNATURE_HASHES[signer.signatureAlgorithm] ?? hash }, key, ecdsaRaw(signature, size), data);
    }
  } catch {
    return null;
  }
  return null;
}

function pssParameters(node) {
  const result = { hash: 'SHA-1', saltLength: 20 };
  if (!node || node.tag !== 0x30) return result;
  for (const part of der.kids(node)) {
    if (part.tag === 0xa0) result.hash = HASHES[der.oid(der.kids(der.kids(part)[0])[0])] ?? result.hash;
    if (part.tag === 0xa2) result.saltLength = Number.parseInt(toHex(der.content(der.kids(part)[0])), 16);
  }
  return result;
}

/** CMS stores ECDSA signatures as SEQUENCE { r, s }; WebCrypto wants r || s. */
function ecdsaRaw(signature, size) {
  const [r, s] = der.kids(der.read(signature, 0)).map(der.unsigned);
  const out = new Uint8Array(size * 2);
  out.set(r.subarray(Math.max(0, r.length - size)), size - Math.min(size, r.length));
  out.set(s.subarray(Math.max(0, s.length - size)), 2 * size - Math.min(size, s.length));
  return out;
}

/**
 * Check an RFC 3161 timestamp token over data: { ok, integrity, detail, time, tsa, cert, certs }.
 */
async function checkToken(bytes, data) {
  const failed = (integrity, detail) => ({ ok: false, integrity, detail, time: null, tsa: '', cert: null, certs: [] });
  let cms;
  try {
    cms = parseCms(bytes);
  } catch {
    return failed('invalid', t('Its timestamp can’t be read.'));
  }
  if (cms.contentType !== OID.tstInfo || !cms.content) return failed('invalid', t('Its timestamp isn’t a timestamp.'));
  const fields = der.kids(der.read(cms.content, 0));
  const [algorithm, hashed] = der.kids(fields[2]);
  const hash = HASHES[der.oid(der.kids(algorithm)[0])];
  const time = der.time(fields[4]);
  const result = await verifySigner(cms, cms.content);
  const certs = orderCertificates(cms.certs, result.cert);
  const base = { time, tsa: result.cert?.subject.name ?? '', cert: result.cert, certs };
  if (!hash) return { ...base, ok: false, integrity: 'unsupported', detail: t('Its timestamp uses a hash PDF Tool doesn’t know.') };
  const imprint = new Uint8Array(await crypto.subtle.digest(hash, data));
  if (!der.sameBytes(imprint, der.content(hashed))) {
    return { ...base, ok: false, integrity: 'changed', detail: t('What was timestamped has been changed since.') };
  }
  if (result.integrity !== 'valid') return { ...base, ok: false, integrity: result.integrity, detail: result.detail };
  return { ...base, ok: true, integrity: 'valid', detail: '' };
}

/** The signer's certificate first, then the others. */
function orderCertificates(certs, first) {
  return [first, ...certs.filter((c) => c !== first)].filter(Boolean).map((c) => c.der);
}

// ---- Certificates ----

function parseCertificate(bytes) {
  const [tbs] = der.kids(der.read(bytes, 0));
  const f = der.kids(tbs);
  let i = f[0].tag === 0xa0 ? 1 : 0;
  const serial = der.unsigned(f[i++]);
  i++; // signature algorithm
  const issuer = f[i++];
  const [notBefore, notAfter] = der.kids(f[i++]);
  const subject = f[i++];
  const spki = f[i++];
  const [algorithm] = der.kids(spki);
  const [keyAlgorithm, parameters] = der.kids(algorithm);
  let keyId = null;
  const extensions = f.find((node) => node.tag === 0xa3);
  if (extensions) {
    for (const ext of der.kids(der.kids(extensions)[0])) {
      const parts = der.kids(ext);
      if (der.oid(parts[0]) === OID.subjectKeyId) keyId = der.content(der.read(der.content(parts.at(-1)), 0));
    }
  }
  return {
    der: bytes,
    serial,
    issuerRaw: der.whole(issuer),
    issuer: nameOf(issuer),
    subject: nameOf(subject),
    notBefore: der.time(notBefore),
    notAfter: der.time(notAfter),
    spki: der.whole(spki),
    keyAlgorithm: der.oid(keyAlgorithm),
    curve: parameters?.tag === 0x06 ? der.oid(parameters) : null,
    keyId,
  };
}

/** A certificate's name: { name, serialNumber }. */
function nameOf(node) {
  const values = new Map();
  for (const rdn of der.kids(node)) {
    for (const attribute of der.kids(rdn)) {
      const [type, value] = der.kids(attribute);
      const oid = der.oid(type);
      if (!values.has(oid)) values.set(oid, der.text(value));
    }
  }
  return {
    name: values.get(OID.commonName) ?? values.get(OID.organization) ?? '',
    serialNumber: values.get(OID.serialNumber) ?? '',
  };
}

// ---- Encoding ----

function toHex(bytes) {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex || '0';
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
