// Password-protected PDFs (the PDF standard security handler).
//
// Opening one: readProtection() reads how a PDF is protected, unlock() checks a
// password and finds the file's key, and loadUnlocked() reads the PDF with
// pdf-lib, decrypting each string and stream as it's read, so its pages can be
// copied as they are. All the PDF encryptions in use are understood: RC4 (40 to
// 128-bit), AES-128 and AES-256.
//
// Protecting one: protectPdf() encrypts a PDF with AES-256 (PDF 2.0, readable by
// Acrobat Reader X and later and by every current PDF viewer). Anything added to
// a protected PDF later, such as a signature, is encrypted with its own key:
// Crypt.encryptObject().
//
// The PDF's text is decrypted only in this browser tab; nothing leaves the computer.

import {
  PDFDocument, PDFParser, PDFObjectStreamParser, PDFXRefStreamParser, PDFHeader, PDFDict, PDFArray, PDFStream, PDFRawStream,
  PDFString, PDFHexString, PDFName, PDFNumber,
} from '../vendor/pdf-lib.esm.min.js';

/**
 * Permission bits that, all set, let anyone with the open password do anything
 * (ISO 32000, table 22): print (3), change (4), copy (5), comment (6) and, from
 * revision 3, print at full quality (12). Filling in forms (9), copying for
 * accessibility (10) and assembling pages (11) are allowed anyway by 6, 5 and 4.
 */
const ALL_PERMISSIONS = { 2: 0x3c, other: 0x83c };

/** The padding the older encryptions (revisions 2 to 4) put after passwords. */
const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const EMPTY = new Uint8Array(0);
const ZERO_IV = new Uint8Array(16);

/**
 * How a PDF is protected, or null when it isn't encrypted. { supported } is
 * false for protections PDF Tool can't open itself (certificate-based ones,
 * for example), which pdf.js may still show.
 */
export async function readProtection(bytes) {
  // The encryption dictionary is never inside an object stream, so the plain parse finds it.
  const context = await PDFParser.forBytesWithOptions(bytes).parseDocument();
  const ref = context.trailerInfo.Encrypt;
  const dict = ref ? context.lookup(ref) : null;
  if (!(dict instanceof PDFDict)) return null;

  const number = (key, fallback) => {
    const v = dict.lookup(PDFName.of(key));
    return v instanceof PDFNumber ? v.asNumber() : fallback;
  };
  const bytesOf = (key) => {
    const v = dict.lookup(PDFName.of(key));
    return v instanceof PDFString || v instanceof PDFHexString ? v.asBytes() : EMPTY;
  };
  const filter = dict.lookup(PDFName.of('Filter'));
  const V = number('V', 0);
  const R = number('R', 0);
  const id = context.trailerInfo.ID ? context.lookup(context.trailerInfo.ID) : null;
  const first = id instanceof PDFArray ? id.lookup(0) : null;
  const encryptMetadata = dict.lookup(PDFName.of('EncryptMetadata'));

  const p = {
    ref: ref instanceof PDFDict ? null : ref,
    V,
    R,
    O: bytesOf('O'),
    U: bytesOf('U'),
    OE: bytesOf('OE'),
    UE: bytesOf('UE'),
    P: number('P', 0) | 0,
    length: V === 1 ? 5 : V === 2 ? Math.max(5, Math.min(16, number('Length', 40) / 8)) : V === 4 ? 16 : 32,
    encryptMetadata: encryptMetadata?.asBoolean ? encryptMetadata.asBoolean() : true,
    id: first instanceof PDFString || first instanceof PDFHexString ? first.asBytes() : EMPTY,
    stream: 'RC4',
    string: 'RC4',
    supported: false,
  };
  if (V === 4 || V === 5) {
    const filters = dict.lookup(PDFName.of('CF'));
    const method = (key) => {
      const name = dict.lookup(PDFName.of(key));
      if (!(name instanceof PDFName) || name.asString() === '/Identity') return 'Identity';
      const cf = filters instanceof PDFDict ? filters.lookup(name) : null;
      const cfm = cf instanceof PDFDict ? cf.lookup(PDFName.of('CFM')) : null;
      return { '/V2': 'RC4', '/AESV2': 'AESV2', '/AESV3': 'AESV3' }[cfm?.asString?.()] ?? 'unknown';
    };
    p.stream = method('StmF');
    p.string = method('StrF');
  }
  p.supported =
    filter instanceof PDFName && filter.asString() === '/Standard' &&
    [1, 2, 4, 5].includes(V) && R >= 2 && R <= 6 &&
    p.stream !== 'unknown' && p.string !== 'unknown' &&
    p.U.length >= (R >= 5 ? 48 : 32) && p.O.length >= (R >= 5 ? 48 : 32);
  return p;
}

/**
 * The key to a protected PDF for a password, as a Crypt, or null when the
 * password is wrong. Try '' first: many PDFs open without one, but restrict
 * what can be done with them unless their permissions password is given.
 */
export async function unlock(p, password) {
  return p.R >= 5 ? unlockAes256(p, password) : unlockLegacy(p, password);
}

async function unlockAes256(p, password) {
  const hash = p.R === 5 ? hashR5 : hashR6;
  const U = p.U.subarray(0, 48);
  const isUser = async (pw) => equal(await hash(pw, U.subarray(32, 40), EMPTY), U.subarray(0, 32));
  for (const pw of new Set([utf8(password.normalize('NFKC')), utf8(password)].map((b) => b.subarray(0, 127)))) {
    if (equal(await hash(pw, p.O.subarray(32, 40), U), p.O.subarray(0, 32))) {
      const key = await aesDecryptRaw(await hash(pw, p.O.subarray(40, 48), U), ZERO_IV, p.OE.subarray(0, 32));
      const open = (await isUser(pw)) ? password : (await isUser(EMPTY)) ? '' : null;
      return new Crypt(p, key, { owner: true, openPassword: open });
    }
    if (await isUser(pw)) {
      const key = await aesDecryptRaw(await hash(pw, U.subarray(40, 48), EMPTY), ZERO_IV, p.UE.subarray(0, 32));
      return new Crypt(p, key, { owner: false, openPassword: password });
    }
  }
  return null;
}

async function unlockLegacy(p, password) {
  const candidates = [latin1(password), utf8(password)].filter((b, i, all) => i === 0 || !equal(b, all[0]));
  for (const pw of candidates) {
    // The owner password decrypts the user password, which gives the key (algorithm 7).
    const user = userFromOwner(p, pw);
    const ownerKey = fileKey(p, user);
    if (userMatches(p, ownerKey)) return new Crypt(p, ownerKey, { owner: true, openPassword: fromLatin1(unpad(user)) });
    const key = fileKey(p, pw);
    if (userMatches(p, key)) return new Crypt(p, key, { owner: false, openPassword: password });
  }
  return null;
}

/** The file key for a user password (algorithm 2). */
function fileKey(p, pw) {
  const extra = p.R >= 4 && !p.encryptMetadata ? Uint8Array.of(0xff, 0xff, 0xff, 0xff) : EMPTY;
  let h = md5(concat(padded(pw), p.O.subarray(0, 32), int32le(p.P), p.id, extra));
  const n = p.R === 2 ? 5 : p.length;
  if (p.R >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.slice(0, n);
}

/** Whether a file key matches the PDF's /U (algorithms 4 to 6). */
function userMatches(p, key) {
  if (p.R === 2) return equal(rc4(key, PAD), p.U.subarray(0, 32));
  let x = rc4(key, md5(concat(PAD, p.id)));
  for (let i = 1; i <= 19; i++) x = rc4(key.map((b) => b ^ i), x);
  return equal(x, p.U.subarray(0, 16));
}

/** The padded user password the owner password decrypts from /O (algorithm 7). */
function userFromOwner(p, ownerPw) {
  let h = md5(padded(ownerPw));
  if (p.R >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  const key = h.subarray(0, p.R === 2 ? 5 : p.length);
  if (p.R === 2) return rc4(key, p.O.subarray(0, 32));
  let x = p.O.subarray(0, 32);
  for (let i = 19; i >= 0; i--) x = rc4(key.map((b) => b ^ i), x);
  return x;
}

const padded = (pw) => concat(pw.subarray(0, 32), PAD).subarray(0, 32);

/** A padded password without its padding. */
function unpad(pw) {
  for (let n = 0; n <= 32; n++) if (equal(pw.subarray(n), PAD.subarray(0, 32 - n))) return pw.subarray(0, n);
  return pw;
}

/** The AES-256 hash of revision 6 (ISO 32000-2, algorithm 2.B). */
async function hashR6(pw, salt, udata) {
  let k = await sha(256, concat(pw, salt, udata));
  let e = Uint8Array.of(0);
  for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
    const block = concat(pw, k, udata);
    const k1 = new Uint8Array(block.length * 64);
    for (let j = 0; j < 64; j++) k1.set(block, j * block.length);
    e = await aesEncrypt(k.subarray(0, 16), k.subarray(16, 32), k1, false);
    let sum = 0;
    for (let j = 0; j < 16; j++) sum += e[j];
    k = await sha([256, 384, 512][sum % 3], e);
  }
  return k.subarray(0, 32);
}

/** The AES-256 hash of revision 5 (Acrobat 9's, since replaced by revision 6). */
const hashR5 = (pw, salt, udata) => sha(256, concat(pw, salt, udata));

/**
 * The key to a protected PDF, which decrypts and encrypts its strings and
 * streams. owner: unlocked with the permissions (owner) password.
 * openPassword: the password that opens the PDF, when known ('' if none does).
 */
export class Crypt {
  constructor(p, key, { owner, openPassword }) {
    this.protection = p;
    this.key = key;
    this.owner = owner;
    this.openPassword = openPassword;
    const mask = p.R === 2 ? ALL_PERMISSIONS[2] : ALL_PERMISSIONS.other;
    /** Whether whoever has the open password may do anything with the PDF. */
    this.unrestricted = ((p.P >>> 0) & mask) === mask;
  }

  /** Whether the PDF may be edited: unlocked by its owner, or with nothing restricted. */
  get fullAccess() {
    return this.owner || this.unrestricted;
  }

  /** A short name of the encryption, such as "AES-256". */
  get method() {
    const m = this.protection.stream;
    return m === 'AESV3' ? 'AES-256' : m === 'AESV2' ? 'AES-128' : `RC4 ${this.protection.length * 8}-bit`;
  }

  /** The key for one object's strings and streams (algorithm 1; AES-256 uses the file key). */
  objectKey(ref, method) {
    if (method === 'AESV3') return this.key;
    const n = ref.objectNumber;
    const g = ref.generationNumber;
    const salt = method === 'AESV2' ? Uint8Array.of(0x73, 0x41, 0x6c, 0x54) : EMPTY; // "sAlT"
    const h = md5(concat(this.key, Uint8Array.of(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, g & 0xff, (g >> 8) & 0xff), salt));
    return h.subarray(0, Math.min(this.key.length + 5, 16));
  }

  async decryptBytes(method, ref, bytes) {
    if (method === 'Identity') return bytes;
    if (method === 'RC4') return rc4(this.objectKey(ref, method), bytes);
    return aesOpen(this.objectKey(ref, method), bytes);
  }

  async encryptBytes(method, ref, bytes) {
    if (method === 'Identity') return bytes;
    if (method === 'RC4') return rc4(this.objectKey(ref, method), bytes);
    const iv = randomBytes(16);
    return concat(iv, await aesEncrypt(this.objectKey(ref, method), iv, bytes, true));
  }

  /** The object (an indirect object numbered ref) with its strings and stream decrypted. */
  decryptObject(ref, obj) {
    return transform(obj, this, (kind, bytes) => this.decryptBytes(kind === 'stream' ? this.protection.stream : this.protection.string, ref, bytes), true);
  }

  /** The object (an indirect object numbered ref) with its strings and stream encrypted. */
  encryptObject(ref, obj) {
    if (this.protection.ref && ref === this.protection.ref) return obj;
    return transform(obj, this, (kind, bytes) => this.encryptBytes(kind === 'stream' ? this.protection.stream : this.protection.string, ref, bytes), false);
  }
}

/**
 * Apply fn to every string and stream in an object, which is returned (with
 * strings replaced, as hex strings). Left alone, as the standard says: a
 * signature's /Contents and, when so marked, the XMP metadata.
 */
async function transform(obj, crypt, fn, decrypting) {
  if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(toHex(await fn('string', obj.asBytes())));
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const value = obj.get(i);
      const changed = await transform(value, crypt, fn, decrypting);
      if (changed !== value) obj.set(i, changed);
    }
    return obj;
  }
  if (obj instanceof PDFDict) {
    const signature = obj.has(PDFName.of('ByteRange')) && obj.has(PDFName.of('Contents'));
    for (const [key, value] of obj.entries()) {
      if (signature && key === PDFName.of('Contents')) continue;
      const changed = await transform(value, crypt, fn, decrypting);
      if (changed !== value) obj.set(key, changed);
    }
    return obj;
  }
  if (obj instanceof PDFStream) {
    await transform(obj.dict, crypt, fn, decrypting);
    const type = obj.dict.lookup(PDFName.of('Type'));
    if (type === PDFName.of('XRef')) return obj;
    if (type === PDFName.of('Metadata') && !crypt.protection.encryptMetadata) return obj;
    if (decrypting && takeIdentityFilter(obj.dict)) return obj;
    if (!(obj instanceof PDFRawStream)) obj.updateDict?.();
    return PDFRawStream.of(obj.dict, await fn('stream', obj.getContents()));
  }
  return obj;
}

/**
 * A stream that names the Identity crypt filter isn't encrypted. Take the
 * filter out (the stream is written unencrypted) and say so.
 */
function takeIdentityFilter(dict) {
  const filter = dict.lookup(PDFName.of('Filter'));
  const crypt = PDFName.of('Crypt');
  const first = filter instanceof PDFArray ? filter.lookup(0) : filter;
  if (first !== crypt) return false;
  const parms = dict.lookup(PDFName.of('DecodeParms'));
  const own = parms instanceof PDFArray ? parms.lookup(0) : parms;
  const name = own instanceof PDFDict ? own.lookup(PDFName.of('Name')) : null;
  if (name && name !== PDFName.of('Identity')) return false;
  if (filter instanceof PDFArray && filter.size() > 1) {
    filter.remove(0);
    if (parms instanceof PDFArray) parms.remove(0);
    else dict.delete(PDFName.of('DecodeParms'));
  } else {
    dict.delete(PDFName.of('Filter'));
    dict.delete(PDFName.of('DecodeParms'));
  }
  return true;
}

const ENDOBJ = Array.from('endobj', (c) => c.charCodeAt(0));

/** pdf-lib's parser, decrypting each object as it reads it (object streams included). */
class UnlockingParser extends PDFParser {
  constructor(bytes, crypt) {
    super(bytes, Infinity, false, false);
    this.crypt = crypt;
  }

  async parseIndirectObject() {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    let object = this.parseObject();
    this.skipWhitespaceAndComments();
    this.matchKeyword(ENDOBJ);
    const type = object instanceof PDFRawStream ? object.dict.lookup(PDFName.of('Type')) : null;
    if (type === PDFName.of('XRef')) {
      // Cross-reference streams aren't encrypted.
      PDFXRefStreamParser.forStream(object).parseIntoContext();
      return ref;
    }
    const encryption = this.crypt.protection.ref;
    if (!(encryption && ref.objectNumber === encryption.objectNumber && ref.generationNumber === encryption.generationNumber)) {
      object = await this.crypt.decryptObject(ref, object);
    }
    if (type === PDFName.of('ObjStm')) {
      // The objects inside are plain once their stream is decrypted.
      await PDFObjectStreamParser.forStream(object, this.shouldWaitForTick).parseIntoContext();
      return ref;
    }
    this.context.assign(ref, object);
    return ref;
  }
}

/**
 * A protected PDF, read with pdf-lib and decrypted. Without keepEncryption it
 * no longer says it's encrypted, so it saves as an unprotected PDF; with it, it
 * can take an update that is then encrypted (see Crypt.encryptObject).
 */
export async function loadUnlocked(bytes, crypt, { keepEncryption = false } = {}) {
  const context = await new UnlockingParser(bytes, crypt).parseDocument();
  if (!keepEncryption) {
    if (crypt.protection.ref) context.delete(crypt.protection.ref);
    context.trailerInfo.Encrypt = undefined;
  }
  return new PDFDocument(context, true, false);
}

/** A protected PDF's bytes as an unprotected PDF with the same content. */
export async function decryptPdf(bytes, crypt) {
  const doc = await loadUnlocked(bytes, crypt);
  return doc.save({ updateFieldAppearances: false, addDefaultPage: false });
}

/**
 * Protect a PDF with a password, which is needed to open it: AES-256, PDF 2.0's
 * standard security handler (revision 6). Whoever has the password may do
 * anything with the PDF (no restrictions; the same password is its owner's).
 */
export async function protectPdf(bytes, password) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context } = doc;
  const { crypt, dictionary } = await newAes256(password);

  // AES-256 is PDF 2.0's, also known as Adobe's extension level 8 to PDF 1.7.
  if (/^%PDF-1\.[0-6]/.test(context.header.toString())) context.header = PDFHeader.forVersion(1, 7);
  const catalog = context.lookup(context.trailerInfo.Root, PDFDict);
  let extensions = catalog.lookup(PDFName.of('Extensions'));
  if (!(extensions instanceof PDFDict)) {
    extensions = context.obj({});
    catalog.set(PDFName.of('Extensions'), extensions);
  }
  extensions.set(PDFName.of('ADBE'), context.obj({ BaseVersion: PDFName.of('1.7'), ExtensionLevel: 8 }));

  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    const encrypted = await crypt.encryptObject(ref, obj);
    if (encrypted !== obj) context.assign(ref, encrypted);
  }
  context.trailerInfo.Encrypt = context.register(context.obj(dictionary));
  if (!context.trailerInfo.ID) {
    const id = PDFHexString.of(toHex(randomBytes(16)));
    context.trailerInfo.ID = context.obj([id, id]);
  }
  // Objects in an object stream must not be encrypted one by one, so none are used.
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
}

/** A new AES-256 key for a password: the Crypt and the encryption dictionary (algorithms 8 to 10). */
async function newAes256(password) {
  const pw = utf8(password.normalize('NFKC')).subarray(0, 127);
  const key = randomBytes(32);
  const P = -4; // everything allowed
  const [userCheck, userSalt, ownerCheck, ownerSalt] = [randomBytes(8), randomBytes(8), randomBytes(8), randomBytes(8)];
  const U = concat(await hashR6(pw, userCheck, EMPTY), userCheck, userSalt);
  const UE = await aesEncrypt(await hashR6(pw, userSalt, EMPTY), ZERO_IV, key, false);
  const O = concat(await hashR6(pw, ownerCheck, U), ownerCheck, ownerSalt);
  const OE = await aesEncrypt(await hashR6(pw, ownerSalt, U), ZERO_IV, key, false);
  const perms = concat(int32le(P), Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62), randomBytes(4)); // "Tadb"
  const Perms = await aesEncrypt(key, ZERO_IV, perms, false); // one block: CBC from a zero IV is ECB

  const p = { ref: null, V: 5, R: 6, O, U, OE, UE, P, length: 32, encryptMetadata: true, id: EMPTY, stream: 'AESV3', string: 'AESV3', supported: true };
  const hex = (b) => PDFHexString.of(toHex(b));
  const dictionary = {
    Filter: 'Standard',
    V: 5,
    R: 6,
    Length: 256,
    CF: { StdCF: { Type: 'CryptFilter', CFM: 'AESV3', AuthEvent: 'DocOpen', Length: 32 } },
    StmF: 'StdCF',
    StrF: 'StdCF',
    O: hex(O),
    U: hex(U),
    OE: hex(OE),
    UE: hex(UE),
    Perms: hex(Perms),
    P,
    EncryptMetadata: true,
  };
  return { crypt: new Crypt(p, key, { owner: true, openPassword: password }), dictionary };
}

// ---- AES (WebCrypto) ----

async function aesEncrypt(raw, iv, data, pad) {
  const key = await crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt']);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, data));
  return pad ? out : out.subarray(0, data.length);
}

/**
 * AES-CBC decryption of whole blocks, keeping any padding. WebCrypto only
 * decrypts padded data, so a block that decrypts to a full block of padding is
 * added at the end, and WebCrypto takes it off.
 */
async function aesDecryptRaw(raw, iv, data) {
  const usable = data.subarray(0, data.length - (data.length % 16));
  if (!usable.length) return EMPTY;
  const key = await crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt', 'decrypt']);
  const last = usable.subarray(usable.length - 16);
  const extra = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: last }, key, new Uint8Array(16).fill(16))).subarray(0, 16);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, concat(usable, extra)));
}

/** A PDF string or stream encrypted with AES: a 16-byte IV, then the data with PKCS#5 padding. */
async function aesOpen(key, bytes) {
  if (bytes.length <= 16) return EMPTY;
  const plain = await aesDecryptRaw(key, bytes.subarray(0, 16), bytes.subarray(16));
  const n = plain[plain.length - 1];
  if (n >= 1 && n <= 16 && n <= plain.length && plain.subarray(plain.length - n).every((b) => b === n)) return plain.subarray(0, plain.length - n);
  return plain;
}

const sha = async (bits, data) => new Uint8Array(await crypto.subtle.digest(`SHA-${bits}`, data));

// ---- RC4 and MD5, which WebCrypto doesn't offer (only for older PDFs) ----

function rc4(key, data) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const MD5_K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

export function md5(data) {
  const n = data.length;
  const blocks = ((n + 8) >>> 6) + 1;
  const words = new Int32Array(blocks * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= data[i] << ((i % 4) * 8);
  words[n >> 2] |= 0x80 << ((n % 4) * 8);
  words[blocks * 16 - 2] = n * 8;
  words[blocks * 16 - 1] = Math.floor(n / 0x20000000);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476;
  for (let b = 0; b < blocks; b++) {
    let a = a0;
    let bb = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) [f, g] = [(bb & c) | (~bb & d), i];
      else if (i < 32) [f, g] = [(d & bb) | (~d & c), (5 * i + 1) % 16];
      else if (i < 48) [f, g] = [bb ^ c ^ d, (3 * i + 5) % 16];
      else [f, g] = [c ^ (bb | ~d), (7 * i) % 16];
      const x = (a + f + MD5_K[i] + words[b * 16 + g]) | 0;
      const s = MD5_S[(i >> 4) * 4 + (i % 4)];
      a = d;
      d = c;
      c = bb;
      bb = (bb + ((x << s) | (x >>> (32 - s)))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + bb) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((w, k) => {
    for (let j = 0; j < 4; j++) out[k * 4 + j] = (w >>> (8 * j)) & 0xff;
  });
  return out;
}

// ---- Bytes ----

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const int32le = (n) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const utf8 = (text) => new TextEncoder().encode(text);
/** Older encryptions take passwords in PDFDocEncoding, which matches Latin-1 for letters. */
const latin1 = (text) => Uint8Array.from(text, (c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 0x3f));
const fromLatin1 = (bytes) => String.fromCharCode(...bytes);
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
