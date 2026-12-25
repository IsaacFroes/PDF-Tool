// Digital signatures with a certificate file (.pfx or .p12) where PDF Tool Helper.exe
// isn't there: on macOS and Linux. It answers the requests that packaging/signing.cs
// answers on Windows (inspect, check, sign, timestamp and validation) with the same
// replies, using only the cryptography built into PDF Tool's engine, so nothing has to
// be installed. Certificates installed in the system and ID cards stay with Windows.
//
// Which authorities count: those of the list built into PDF Tool's engine (Mozilla's)
// and those on the EU's Trusted Lists (packaging/eu-authorities.txt). Every answer
// from the network is checked before it's believed: certificates, revocation answers
// and timestamps must be signed by whom they say.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');

// ---- Messages, in the language of the request ----

/** Messages by their English text: [Spanish (Spain), Portuguese (Brazil)]. Those of signing.cs, and a few of this file. */
const TEXTS = {
  'This certificate expired on {0}.': ['Este certificado caducó el {0}.', 'Este certificado expirou em {0}.'],
  "This certificate isn't valid until {0}.": ['Este certificado no es válido hasta el {0}.', 'Este certificado só é válido a partir de {0}.'],
  "This certificate has been revoked, so it can't be used to sign anymore.": ['Este certificado ha sido revocado, así que ya no se puede usar para firmar.', 'Este certificado foi revogado, então não pode mais ser usado para assinar.'],
  "The authority that issued this certificate ({0}) has been revoked, so the certificate can't be used to sign anymore.": ['La autoridad que emitió este certificado ({0}) ha sido revocada, así que el certificado ya no se puede usar para firmar.', 'A autoridade que emitiu este certificado ({0}) foi revogada, então o certificado não pode mais ser usado para assinar.'],
  "The certificate of the authority that issued it couldn't be found.": ['No se encontró el certificado de la autoridad que lo emitió.', 'O certificado da autoridade que o emitiu não foi encontrado.'],
  "It comes from an authority PDF Tool doesn't trust, so its issuer can't be asked whether it has been revoked.": ['Procede de una autoridad en la que PDF Tool no confía, así que no se puede preguntar a su emisor si ha sido revocado.', 'Ele vem de uma autoridade em que o PDF Tool não confia, então não é possível perguntar ao emissor se ele foi revogado.'],
  "Its issuer's revocation service couldn't be reached. Check your internet connection.": ['No se pudo contactar con el servicio de revocación de su emisor. Comprueba tu conexión a internet.', 'Não foi possível acessar o serviço de revogação do emissor. Verifique sua conexão com a internet.'],
  "Its issuer doesn't say whether it has been revoked, or the answer couldn't be fetched.": ['Su emisor no indica si ha sido revocado, o no se pudo obtener la respuesta.', 'O emissor não informa se ele foi revogado, ou não foi possível obter a resposta.'],
  'No certificate was chosen.': ['No se ha elegido ningún certificado.', 'Nenhum certificado foi escolhido.'],
  'No certificate file was given.': ['No se ha indicado ningún archivo de certificado.', 'Nenhum arquivo de certificado foi informado.'],
  "The certificate file couldn't be read.": ['No se pudo leer el archivo de certificado.', 'Não foi possível ler o arquivo de certificado.'],
  'The password for the certificate file is wrong.': ['La contraseña del archivo de certificado no es correcta.', 'A senha do arquivo de certificado está errada.'],
  "This certificate file couldn't be opened. Check the password, and that it's a .pfx or .p12 file with a private key.": ['No se pudo abrir este archivo de certificado. Comprueba la contraseña y que sea un archivo .pfx o .p12 con clave privada.', 'Não foi possível abrir este arquivo de certificado. Verifique a senha e se é um arquivo .pfx ou .p12 com chave privada.'],
  "This certificate file doesn't contain a private key, so it can't sign.": ['Este archivo de certificado no contiene una clave privada, así que no puede firmar.', 'Este arquivo de certificado não contém uma chave privada, então não pode assinar.'],
  "This certificate's kind of key can't sign PDFs in PDF Tool.": ['El tipo de clave de este certificado no puede firmar PDF en PDF Tool.', 'O tipo de chave deste certificado não pode assinar PDFs no PDF Tool.'],
  'The request is missing data or has invalid data.': ['A la solicitud le faltan datos o tiene datos no válidos.', 'Faltam dados na solicitação ou ela tem dados inválidos.'],
  'The document digest is missing or invalid.': ['Falta el resumen del documento o no es válido.', 'O resumo do documento está ausente ou é inválido.'],
  'Unknown signing request.': ['Solicitud de firma desconocida.', 'Solicitação de assinatura desconhecida.'],
  "The timestamp server's address isn't a web address (http:// or https://).": ['La dirección del servidor de sellado de tiempo no es una dirección web (http:// o https://).', 'O endereço do servidor de carimbo do tempo não é um endereço web (http:// ou https://).'],
  'The timestamp server {0} turned the request down (HTTP error {1}). Check its address.': ['El servidor de sellado de tiempo {0} rechazó la solicitud (error HTTP {1}). Comprueba su dirección.', 'O servidor de carimbo do tempo {0} recusou a solicitação (erro HTTP {1}). Verifique o endereço.'],
  "The timestamp server {0} couldn't be reached: {1}": ['No se pudo contactar con el servidor de sellado de tiempo {0}: {1}', 'Não foi possível acessar o servidor de carimbo do tempo {0}: {1}'],
  "The timestamp server {0} sent an answer that isn't a timestamp.": ['El servidor de sellado de tiempo {0} envió una respuesta que no es un sello de tiempo.', 'O servidor de carimbo do tempo {0} enviou uma resposta que não é um carimbo do tempo.'],
  "The timestamp server {0} sent a timestamp that isn't validly signed.": ['El servidor de sellado de tiempo {0} envió un sello de tiempo sin una firma válida.', 'O servidor de carimbo do tempo {0} enviou um carimbo do tempo sem uma assinatura válida.'],
  'The timestamp server {0} refused to timestamp the signature (status {1}).': ['El servidor de sellado de tiempo {0} se negó a sellar la firma (estado {1}).', 'O servidor de carimbo do tempo {0} se recusou a carimbar a assinatura (status {1}).'],
  'The timestamp server {0} timestamped something other than this signature.': ['El servidor de sellado de tiempo {0} selló algo distinto de esta firma.', 'O servidor de carimbo do tempo {0} carimbou algo diferente desta assinatura.'],
  'The timestamp server {0} answered a different request.': ['El servidor de sellado de tiempo {0} respondió a otra solicitud.', 'O servidor de carimbo do tempo {0} respondeu a outra solicitação.'],
  'Certificates installed on the computer and ID cards can only be used in PDF Tool for Windows. Use a certificate file (.pfx or .p12).': ['Los certificados instalados en el ordenador y las tarjetas de identidad solo se pueden usar en PDF Tool para Windows. Usa un archivo de certificado (.pfx o .p12).', 'Certificados instalados no computador e cartões de identidade só podem ser usados no PDF Tool para Windows. Use um arquivo de certificado (.pfx ou .p12).'],
};

/** A function that gives a message in the language asked for ("es", "pt-BR", or English), with {0}, {1}... filled in. */
function translator(lang) {
  const column = lang === 'es' ? 0 : lang === 'pt-BR' ? 1 : -1;
  const t = (english, ...args) => {
    const text = (column >= 0 && TEXTS[english]?.[column]) || english;
    return text.replace(/\{(\d)\}/g, (_, n) => String(args[Number(n)] ?? ''));
  };
  t.locale = column === 0 ? 'es-ES' : column === 1 ? 'pt-BR' : undefined;
  return t;
}

/** What the app is told when something can't be done: { error, code }, with an HTTP status. */
class SigningError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class FormatError extends Error {}

// ---- DER (ASN.1), and the BER that some certificate files are written in ----

/** One element of ASN.1 data: its tag, and where its header, content and end are in buf. */
class El {
  constructor(buf, pos = 0, depth = 0) {
    if (pos + 2 > buf.length) throw new FormatError('Truncated ASN.1 data.');
    const tag = buf[pos];
    if ((tag & 0x1f) === 0x1f) throw new FormatError('Unsupported ASN.1 tag.');
    let p = pos + 2;
    let length = buf[pos + 1];
    this.buf = buf;
    this.tag = tag;
    this.start = pos;
    if (length === 0x80) {
      // BER's indefinite length: the content runs until two zero bytes.
      if (!(tag & 0x20) || depth > 40) throw new FormatError('Unsupported ASN.1 length.');
      let q = p;
      for (;;) {
        if (q + 2 > buf.length) throw new FormatError('Truncated ASN.1 data.');
        if (buf[q] === 0 && buf[q + 1] === 0) break;
        q = new El(buf, q, depth + 1).end;
      }
      this.from = p;
      this.to = q;
      this.end = q + 2;
      return;
    }
    if (length > 0x80) {
      const count = length & 0x7f;
      if (count > 4 || p + count > buf.length) throw new FormatError('Unsupported ASN.1 length.');
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + buf[p++];
    }
    if (p + length > buf.length) throw new FormatError('Truncated ASN.1 data.');
    this.from = p;
    this.to = p + length;
    this.end = p + length;
  }

  /** The whole element, header included. */
  get bytes() {
    return this.buf.subarray(this.start, this.end);
  }

  get content() {
    return this.buf.subarray(this.from, this.to);
  }

  get constructed() {
    return (this.tag & 0x20) !== 0;
  }

  children() {
    if (!this.constructed) throw new FormatError('Not a constructed ASN.1 element.');
    const list = [];
    for (let p = this.from; p < this.to; ) {
      const child = new El(this.buf, p);
      list.push(child);
      p = child.end;
    }
    return list;
  }

  /** An OCTET STRING's bytes, also when BER splits it into pieces. */
  octets(depth = 0) {
    if (!this.constructed) return this.content;
    if (depth > 8) throw new FormatError('Unsupported ASN.1 data.');
    return Buffer.concat(this.children().map((piece) => piece.octets(depth + 1)));
  }

  oid() {
    if (this.tag !== 0x06) throw new FormatError('Not an object identifier.');
    const parts = [];
    let value = 0;
    for (const byte of this.content) {
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) {
        parts.push(value);
        value = 0;
      }
    }
    const first = parts.shift() ?? 0;
    return [first < 80 ? Math.floor(first / 40) : 2, first < 80 ? first % 40 : first - 80, ...parts].join('.');
  }

  /** A small INTEGER as a number. */
  int() {
    if (this.tag !== 0x02 || this.to - this.from > 6) throw new FormatError('Not a small integer.');
    let value = 0;
    for (const byte of this.content) value = value * 256 + byte;
    return value;
  }

  /** UTCTime or GeneralizedTime. */
  time() {
    const text = this.content.toString('latin1');
    const found = /^(\d{2,4}?)(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(text);
    if (!found || (this.tag === 0x17) !== (found[1].length === 2)) throw new FormatError('Unsupported time.');
    let year = Number(found[1]);
    if (this.tag === 0x17) year += year < 50 ? 2000 : 1900;
    return new Date(Date.UTC(year, found[2] - 1, found[3], found[4], found[5], found[6] ?? 0));
  }

  /** The text of a string in a name. */
  text() {
    const content = this.content;
    if (this.tag === 0x1e) return Buffer.from(content).swap16().toString('utf16le'); // BMPString
    if (this.tag === 0x1c) {
      let out = ''; // UniversalString
      for (let i = 0; i + 3 < content.length; i += 4) out += String.fromCodePoint(content.readUInt32BE(i));
      return out;
    }
    return content.toString(this.tag === 0x14 ? 'latin1' : 'utf8');
  }

  /** The same data in DER, for what BER turned into something the engine won't read. */
  toDer(depth = 0) {
    if (depth > 40) throw new FormatError('Unsupported ASN.1 data.');
    if (this.tag === 0x24) return tlv(0x04, this.octets());
    if (!this.constructed) return tlv(this.tag, this.content);
    return tlv(this.tag, ...this.children().map((child) => child.toDer(depth + 1)));
  }
}

function lengthBytes(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, ...parts) {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthBytes(content.length), content]);
}

const der = {
  NULL: Buffer.from([0x05, 0x00]),
  seq: (...parts) => tlv(0x30, ...parts),
  /** A SET OF: its items in ascending byte order, as DER wants. */
  set: (...items) => tlv(0x31, der.setContents(...items)),
  setContents: (...items) => Buffer.concat(items.slice().sort(Buffer.compare)),
  octets: (data) => tlv(0x04, data),
  bool: (value) => Buffer.from([0x01, 0x01, value ? 0xff : 0x00]),
  int: (value) => der.uint(Buffer.from([value])),
  uint(bigEndian) {
    let skip = 0;
    while (skip < bigEndian.length - 1 && bigEndian[skip] === 0) skip++;
    const value = bigEndian.subarray(skip);
    return tlv(0x02, value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value);
  },
  oid(dotted) {
    const parts = dotted.split('.').map(Number);
    const out = [];
    for (const value of [parts[0] * 40 + parts[1], ...parts.slice(2)]) {
      const bytes = [value & 0x7f];
      for (let v = Math.floor(value / 128); v > 0; v = Math.floor(v / 128)) bytes.unshift(0x80 | (v & 0x7f));
      out.push(...bytes);
    }
    return tlv(0x06, Buffer.from(out));
  },
};

// ---- Algorithms ----

const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  encryptedData: '1.2.840.113549.1.7.6',
  tstInfo: '1.2.840.113549.1.9.16.1.4',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingCertificateV2: '1.2.840.113549.1.9.16.2.47',
  timestampToken: '1.2.840.113549.1.9.16.2.14',
  localKeyId: '1.2.840.113549.1.9.21',
  x509Certificate: '1.2.840.113549.1.9.22.1',
  keyBag: '1.2.840.113549.1.12.10.1.1',
  shroudedKeyBag: '1.2.840.113549.1.12.10.1.2',
  certBag: '1.2.840.113549.1.12.10.1.3',
  safeContentsBag: '1.2.840.113549.1.12.10.1.6',
  pbes2: '1.2.840.113549.1.5.13',
  pbkdf2: '1.2.840.113549.1.5.12',
  pbmac1: '1.2.840.113549.1.5.14',
  sha256: '2.16.840.1.101.3.4.2.1',
  sha1: '1.3.14.3.2.26',
  rsa: '1.2.840.113549.1.1.1',
  rsaPss: '1.2.840.113549.1.1.10',
  sha256WithRsa: '1.2.840.113549.1.1.11',
  ec: '1.2.840.10045.2.1',
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  keyUsage: '2.5.29.15',
  extendedKeyUsage: '2.5.29.37',
  subjectKeyId: '2.5.29.14',
  authorityKeyId: '2.5.29.35',
  crlPoints: '2.5.29.31',
  authorityInfo: '1.3.6.1.5.5.7.1.1',
  ocspMethod: '1.3.6.1.5.5.7.48.1',
  caIssuersMethod: '1.3.6.1.5.5.7.48.2',
  basicOcsp: '1.3.6.1.5.5.7.48.1.1',
  ocspSigning: '1.3.6.1.5.5.7.3.9',
  timeStamping: '1.3.6.1.5.5.7.3.8',
  serialNumber: '2.5.4.5',
};

const HASHES = {
  [OID.sha1]: 'sha1',
  '2.16.840.1.101.3.4.2.4': 'sha224',
  [OID.sha256]: 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
};

/** Each hash's output and block sizes, for the PKCS #12 key derivation. */
const HASH_SIZES = { sha1: [20, 64], sha224: [28, 64], sha256: [32, 64], sha384: [48, 128], sha512: [64, 128] };

/** HMACs as PBKDF2 names them. */
const PRFS = {
  '1.2.840.113549.2.7': 'sha1',
  '1.2.840.113549.2.8': 'sha224',
  '1.2.840.113549.2.9': 'sha256',
  '1.2.840.113549.2.10': 'sha384',
  '1.2.840.113549.2.11': 'sha512',
};

/** Signature algorithms: the hash each uses (null: the one the context gives, or none). */
const SIGNATURES = {
  '1.2.840.113549.1.1.5': 'sha1',
  '1.2.840.113549.1.1.14': 'sha224',
  [OID.sha256WithRsa]: 'sha256',
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  [OID.rsa]: null,
  '1.2.840.10045.4.1': 'sha1',
  '1.2.840.10045.4.3.1': 'sha224',
  [OID.ecdsaWithSha256]: 'sha256',
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512',
  '1.3.101.112': null, // Ed25519
};

/** Encryption in PBES2: the engine's name for it and its key length. */
const CIPHERS = {
  '2.16.840.1.101.3.4.1.2': ['aes-128-cbc', 16],
  '2.16.840.1.101.3.4.1.22': ['aes-192-cbc', 24],
  '2.16.840.1.101.3.4.1.42': ['aes-256-cbc', 32],
  '1.2.840.113549.3.7': ['des-ede3-cbc', 24],
  '1.3.14.3.2.7': ['des-cbc', 8],
};

/** The older PKCS #12 encryptions: cipher, key length, IV length. */
const PKCS12_CIPHERS = {
  '1.2.840.113549.1.12.1.1': ['rc4', 16, 0],
  '1.2.840.113549.1.12.1.2': ['rc4', 5, 0],
  '1.2.840.113549.1.12.1.3': ['des-ede3-cbc', 24, 8],
  '1.2.840.113549.1.12.1.4': ['des-ede-cbc', 16, 8],
  '1.2.840.113549.1.12.1.5': ['rc2-cbc', 16, 8],
  '1.2.840.113549.1.12.1.6': ['rc2-40-cbc', 5, 8],
};

const sha = (name, data) => crypto.createHash(name).update(data).digest();

/** Whether signature, made with algorithm (an AlgorithmIdentifier element), is the signer's over data. */
function verifies(data, algorithm, signature, cert, contextHash = null) {
  try {
    const parts = algorithm.children();
    const id = parts[0].oid();
    const key = cert.key;
    if (!key) return false;
    if (id === OID.rsaPss) {
      const params = parts[1]?.tag === 0x30 ? parts[1].children() : [];
      const field = (n) => params.find((p) => p.tag === (0xa0 | n))?.children()[0];
      const hash = field(0) ? HASHES[field(0).children()[0].oid()] : 'sha1';
      const saltLength = field(2) ? field(2).int() : 20;
      if (!hash) return false;
      return crypto.verify(hash, data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength }, signature);
    }
    if (!(id in SIGNATURES)) return false;
    const hash = SIGNATURES[id] ?? (id === OID.rsa ? contextHash : null);
    if (id === OID.rsa && !hash) return false;
    return crypto.verify(hash, data, { key, dsaEncoding: 'der' }, signature);
  } catch {
    return false;
  }
}

/** A BIT STRING's bytes, without the count of unused bits. */
const bits = (el) => el.content.subarray(1);

// ---- Certificates ----

const SHORT_NAMES = {
  '2.5.4.3': 'CN', '2.5.4.4': 'SN', '2.5.4.5': 'SERIALNUMBER', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'S',
  '2.5.4.9': 'STREET', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.12': 'T', '2.5.4.42': 'G', '2.5.4.43': 'I',
  '1.2.840.113549.1.9.1': 'E', '0.9.2342.19200300.100.1.25': 'DC', '2.5.4.17': 'PostalCode',
};

class Cert {
  constructor(bytes) {
    this.der = Buffer.from(bytes);
    this.x509 = new crypto.X509Certificate(this.der);
    const [tbs, algorithm, signature] = new El(this.der).children();
    this.tbs = tbs.bytes;
    this.signatureAlgorithm = algorithm;
    this.signature = bits(signature);
    this.keyObject = undefined;
    const fields = tbs.children();
    const i = fields[0].tag === 0xa0 ? 1 : 0;
    this.serial = fields[i].bytes; // the INTEGER as encoded
    this.issuer = fields[i + 2].bytes; // names as encoded, to compare
    const validity = fields[i + 3].children();
    this.notBefore = validity[0].time();
    this.notAfter = validity[1].time();
    this.subject = fields[i + 4].bytes;
    const spki = fields[i + 5].children();
    this.keyAlgorithm = spki[0].children()[0].oid();
    this.publicKey = bits(spki[1]);
    this.extensions = new Map();
    for (const field of fields.slice(i + 6)) {
      if (field.tag !== 0xa3) continue;
      for (const ext of field.children()[0].children()) {
        const parts = ext.children();
        this.extensions.set(parts[0].oid(), parts.at(-1).content);
      }
    }
    this.thumbprint = sha('sha1', this.der).toString('hex').toUpperCase();
  }

  get selfIssued() {
    return this.subject.equals(this.issuer);
  }

  /** The public key, or null where the engine can't use it (brainpool curves). An RSA-PSS key is read as the RSA key it is. */
  get key() {
    if (this.keyObject !== undefined) return this.keyObject;
    this.keyObject = null;
    try {
      this.keyObject = this.x509.publicKey;
    } catch {
      if (this.keyAlgorithm === OID.rsaPss) {
        try {
          const spki = der.seq(der.seq(der.oid(OID.rsa), der.NULL), tlv(0x03, Buffer.from([0]), this.publicKey));
          this.keyObject = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
        } catch {
          /* not one the engine can use */
        }
      }
    }
    return this.keyObject;
  }

  extension(oid) {
    const value = this.extensions.get(oid);
    return value ? new El(value) : null;
  }

  get keyId() {
    try {
      return this.extension(OID.subjectKeyId)?.content.toString('hex') ?? null;
    } catch {
      return null;
    }
  }

  get authorityKeyId() {
    try {
      const first = this.extension(OID.authorityKeyId)?.children()[0];
      return first?.tag === 0x80 ? first.content.toString('hex') : null;
    } catch {
      return null;
    }
  }

  /** The key usage bits, or null when the certificate doesn't limit them. */
  get keyUsage() {
    try {
      const value = this.extension(OID.keyUsage)?.content;
      return value ? { nonRepudiation: value.length > 1 && (value[1] & 0x40) !== 0 } : null;
    } catch {
      return null;
    }
  }

  usages() {
    try {
      return this.extension(OID.extendedKeyUsage)?.children().map((u) => u.oid()) ?? [];
    } catch {
      return [];
    }
  }

  /** Whether issuer's key signed this certificate: true, false, or null when that key can't be used here. */
  signedBy(issuer) {
    if (!this.issuer.equals(issuer.subject)) return false;
    if (!issuer.key) return null;
    return verifies(this.tbs, this.signatureAlgorithm, this.signature, issuer);
  }
}

/** A name's attributes, in order: [{ oid, value }]. */
function nameParts(name) {
  const parts = [];
  try {
    for (const rdn of new El(name).children()) {
      for (const atv of rdn.children()) {
        const [type, value] = atv.children();
        parts.push({ oid: type.oid(), value: value.text() });
      }
    }
  } catch {
    /* a name PDF Tool can't read is shown empty */
  }
  return parts;
}

/** A name written as Windows writes it: "CN=…, O=…, C=…". */
function nameText(name) {
  return nameParts(name)
    .reverse()
    .map(({ oid, value }) => `${SHORT_NAMES[oid] ?? `OID.${oid}`}=${/[,+="\n<>#;]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value}`)
    .join(', ');
}

/** The name people know it by: its common name, or else its unit, organization or e-mail address. */
function simpleName(name) {
  const parts = nameParts(name);
  for (const oid of ['2.5.4.3', '2.5.4.11', '2.5.4.10', '1.2.840.113549.1.9.1']) {
    const found = parts.find((p) => p.oid === oid);
    if (found) return found.value;
  }
  return parts[0]?.value ?? '';
}

/** The certificate as the app knows certificates (signing.cs's Describe). */
function describe(cert, kind) {
  const issuer = simpleName(cert.issuer);
  if (/^AC DNIE/i.test(issuer)) kind = 'dnie';
  const usage = cert.keyUsage;
  const name = (simpleName(cert.subject) || nameText(cert.subject))
    .replace(/\s*\((FIRMA|AUTENTICACI[OÓ]N|SIGNATURE|AUTHENTICATION)\)\s*$/i, '')
    .trim();
  const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    id: cert.thumbprint,
    name,
    subject: nameText(cert.subject),
    serialNumber: (nameParts(cert.subject).find((p) => p.oid === OID.serialNumber)?.value ?? '').trim(),
    issuer,
    notBefore: iso(cert.notBefore),
    notAfter: iso(cert.notAfter),
    kind,
    purpose: !usage ? 'any' : usage.nonRepudiation ? 'signing' : 'authentication',
  };
}

/** The certificates in a download: one in DER or PEM, or a PKCS #7 bundle of them. */
function certificatesIn(data) {
  const text = data.subarray(0, 64).toString('latin1');
  if (text.includes('-----BEGIN')) {
    const found = [];
    for (const block of data.toString('latin1').matchAll(/-----BEGIN ([A-Z0-9 ]+)-----([^-]+)-----END \1-----/g)) {
      found.push(...certificatesIn(Buffer.from(block[2].replace(/\s+/g, ''), 'base64')));
    }
    return found;
  }
  try {
    return [new Cert(data)];
  } catch {
    try {
      return readSignedData(data).certs;
    } catch {
      return [];
    }
  }
}

// ---- The authorities PDF Tool knows ----

let known = null;

/**
 * The roots built into the engine (Mozilla's list), the authorities on the EU's Trusted
 * Lists and, by subject, where to find them. Read once, the first time they're needed.
 */
function authorities() {
  if (known) return known;
  known = { roots: new Set(), eu: new Map(), bySubject: new Map() };
  const add = (cert) => {
    const key = cert.subject.toString('hex');
    if (!known.bySubject.has(key)) known.bySubject.set(key, []);
    known.bySubject.get(key).push(cert);
  };
  for (const pem of tls.rootCertificates) {
    for (const cert of certificatesIn(Buffer.from(pem, 'latin1'))) {
      known.roots.add(cert.thumbprint);
      add(cert);
    }
  }
  const file = [path.join(__dirname, 'eu-authorities.txt'), path.join(__dirname, '..', 'packaging', 'eu-authorities.txt')].find((f) => fs.existsSync(f));
  for (const line of file ? fs.readFileSync(file, 'latin1').split(/\r?\n/) : []) {
    const parts = line.split(' '); // COUNTRY KIND CERTIFICATE
    if (line.startsWith('#') || parts.length !== 3) continue;
    try {
      const cert = new Cert(Buffer.from(parts[2], 'base64'));
      if (!known.eu.has(cert.thumbprint)) add(cert);
      known.eu.set(cert.thumbprint, parts[1] === 'TSA/QTST');
    } catch {
      /* one the engine can't read */
    }
  }
  return known;
}

/** Whether the EU's lists approve this authority for what cert does: one for timestamps doesn't vouch for people's signatures. */
function euApproves(authority, cert) {
  const onlyTimestamps = authorities().eu.get(authority.thumbprint);
  return onlyTimestamps !== undefined && (!onlyTimestamps || cert.usages().includes(OID.timeStamping));
}

/** The authority that issued cert, among extra, PDF Tool's and those downloaded before: the one its key identifier names first. */
function findIssuer(cert, extra) {
  const key = cert.issuer.toString('hex');
  const candidates = [...extra.filter((c) => c.subject.equals(cert.issuer)), ...(authorities().bySubject.get(key) ?? []), ...(downloaded.get(key) ?? [])];
  const keyId = cert.authorityKeyId;
  const ordered = keyId ? [...candidates.filter((c) => c.keyId === keyId), ...candidates.filter((c) => c.keyId !== keyId)] : candidates;
  return ordered.find((candidate) => cert.signedBy(candidate) === true) ?? ordered.find((candidate) => looselyIssued(cert, candidate)) ?? null;
}

/**
 * For an authority whose key the engine can't use (brainpool curves): whether its name and
 * key identifier are those cert names, as signing.cs goes by. Never enough to believe an
 * answer about revocation, which must be signed with a key that can be checked.
 */
const looselyIssued = (cert, candidate) => cert.signedBy(candidate) === null && (!cert.authorityKeyId || candidate.keyId === cert.authorityKeyId);

/** The authorities above the signer, for the signature (signing.cs's Chain): without the root, which validators trust or don't. */
function signingChain(cert, extra) {
  const chain = [];
  let current = cert;
  for (let depth = 0; depth < 6 && !current.selfIssued; depth++) {
    const issuer = findIssuer(current, extra);
    if (!issuer || issuer.selfIssued) break;
    chain.push(issuer);
    current = issuer;
  }
  return chain;
}

/** The certificate and the authorities above it, downloading those that are missing, up to its root when found. */
async function fullChain(cert, extra, net) {
  const chain = [cert];
  for (let depth = 0; depth < 8 && !chain.at(-1).selfIssued; depth++) {
    const issuer = findIssuer(chain.at(-1), extra) ?? (await downloadIssuer(chain.at(-1), net));
    if (!issuer || chain.some((c) => c.thumbprint === issuer.thumbprint)) break;
    chain.push(issuer);
  }
  return chain;
}

// ---- Where certificates say their issuers publish things ----

/** Web addresses in a certificate's authority information access, for a method. */
function accessUrls(cert, method) {
  const urls = [];
  try {
    for (const item of cert.extension(OID.authorityInfo)?.children() ?? []) {
      const [kind, where] = item.children();
      if (kind.oid() === method && where.tag === 0x86) addUrl(urls, where.content.toString('latin1'));
    }
  } catch {
    /* none that PDF Tool can read */
  }
  return urls;
}

function crlUrls(cert) {
  const urls = [];
  const collect = (el, depth) => {
    for (const child of el.children()) {
      if (child.tag === 0x86) addUrl(urls, child.content.toString('latin1'));
      else if (child.constructed && depth < 8) collect(child, depth + 1);
    }
  };
  try {
    const points = cert.extension(OID.crlPoints);
    if (points) collect(points, 0);
  } catch {
    /* none that PDF Tool can read */
  }
  return urls;
}

function addUrl(urls, url) {
  // Only web addresses: LDAP directories aren't reachable from most places.
  if (/^https?:\/\//i.test(url) && !urls.includes(url)) urls.push(url);
}

// ---- The network ----

class HttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** Small requests to authorities and timestamp servers, through the engine's network (net.fetch: its proxy settings apply). */
async function download(net, url, { body = null, type = null, accept = null, limit = 1 << 20 } = {}) {
  const headers = {};
  if (type) headers['Content-Type'] = type;
  if (accept) headers.Accept = accept;
  const response = await net(url, {
    method: body ? 'POST' : 'GET',
    headers,
    body,
    redirect: 'follow',
    credentials: 'omit',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(response.status);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Error('Its answer is too large.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** Authority certificates downloaded through their certificates' addresses, by subject: kept while PDF Tool runs. */
const downloaded = new Map();

async function downloadIssuer(cert, net) {
  for (const url of accessUrls(cert, OID.caIssuersMethod)) {
    try {
      for (const candidate of certificatesIn(await download(net, url))) {
        if (cert.signedBy(candidate) !== true && !looselyIssued(cert, candidate)) continue;
        const key = candidate.subject.toString('hex');
        if (!downloaded.has(key)) downloaded.set(key, []);
        downloaded.get(key).push(candidate);
        return candidate;
      }
    } catch {
      /* the next address */
    }
  }
  return null;
}

// ---- Revocation: OCSP (RFC 6960) and CRLs ----

const SLACK = 5 * 60 * 1000; // for computers whose clocks are a little off

/**
 * Ask the issuer's OCSP services about cert. Resolves to { status, revokedAt, reply, reached }:
 * status 0 good, 1 revoked, 2 unknown, -1 no answer; reply is the whole answer (an
 * OCSPResponse, as a PDF's DSS keeps it) when it says good or revoked.
 */
async function askOcsp(cert, issuer, net) {
  const certId = der.seq(
    der.seq(der.oid(OID.sha1), der.NULL),
    der.octets(sha('sha1', cert.issuer)),
    der.octets(sha('sha1', issuer.publicKey)),
    cert.serial,
  );
  const request = der.seq(der.seq(der.seq(der.seq(certId)))); // OCSPRequest { TBSRequest { requestList { Request { CertID } } } }
  let status = -1;
  let reached = false;
  for (const url of accessUrls(cert, OID.ocspMethod)) {
    let reply;
    try {
      reply = await download(net, url, { body: request, type: 'application/ocsp-request', accept: 'application/ocsp-response' });
    } catch (err) {
      if (err instanceof HttpError) reached = true;
      continue;
    }
    reached = true;
    const answer = ocspAnswer(reply, cert, issuer);
    if (answer.status === 0 || answer.status === 1) return { ...answer, reply, reached };
    if (answer.status === 2) status = 2;
  }
  return { status, revokedAt: null, reply: null, reached };
}

/** What an OCSPResponse says about cert, once checked: signed by its issuer or a responder the issuer named, and current. */
function ocspAnswer(reply, cert, issuer, now = Date.now()) {
  const none = { status: -1, revokedAt: null };
  try {
    const [status, bytes] = new El(reply).children();
    if (status.tag !== 0x0a || status.content.length !== 1 || status.content[0] !== 0 || !bytes) return none;
    const [type, response] = bytes.children()[0].children();
    if (type.oid() !== OID.basicOcsp) return none;
    const basic = new El(response.octets()).children(); // tbsResponseData, signatureAlgorithm, signature, [0] certs
    const included = basic[3]?.tag === 0xa0 ? basic[3].children()[0].children().map((c) => new Cert(c.bytes)) : [];
    const responders = [issuer, ...included.filter((c) => c.signedBy(issuer) === true && c.usages().includes(OID.ocspSigning))];
    if (!responders.some((responder) => verifies(basic[0].bytes, basic[1], bits(basic[2]), responder))) return none;

    const data = basic[0].children();
    let i = data[0].tag === 0xa0 ? 1 : 0; // version
    i += 2; // responderID, producedAt
    for (const single of data[i].children()) {
      const parts = single.children(); // certID, certStatus, thisUpdate, [0] nextUpdate
      const [algorithm, nameHash, keyHash, serial] = parts[0].children();
      const hash = HASHES[algorithm.children()[0].oid()];
      if (!hash || !serial.bytes.equals(cert.serial)) continue;
      if (!nameHash.content.equals(sha(hash, cert.issuer)) || !keyHash.content.equals(sha(hash, issuer.publicKey))) continue;
      const thisUpdate = parts[2].time();
      const nextUpdate = parts[3]?.tag === 0xa0 ? parts[3].children()[0].time() : null;
      if (thisUpdate.getTime() > now + SLACK || (nextUpdate && nextUpdate.getTime() < now - SLACK)) return none;
      if (parts[1].tag === 0x80) return { status: 0, revokedAt: null };
      if (parts[1].tag === 0xa1) return { status: 1, revokedAt: parts[1].children()[0].time() };
      return { status: 2, revokedAt: null };
    }
  } catch {
    /* not an answer PDF Tool can read */
  }
  return none;
}

/** Downloaded CRLs by address, for a few minutes: signing asks first whether a certificate was revoked, then for the CRL to keep. */
const crlCache = new Map();

/** The certificate's CRL from the first of its distribution points that answers. Resolves to { crl, reached }. */
async function fetchCrl(cert, net) {
  let reached = false;
  for (const url of crlUrls(cert)) {
    const cached = crlCache.get(url);
    if (cached && Date.now() - cached.when < 10 * 60 * 1000) return { crl: cached.crl, reached: true };
    let data;
    try {
      data = await download(net, url, { limit: 16 << 20 });
    } catch (err) {
      if (err instanceof HttpError) reached = true;
      continue;
    }
    reached = true;
    if (data.subarray(0, 10).toString('latin1').startsWith('-----BEGIN')) {
      const body = /-----BEGIN [^-]+-----([^-]+)-----END/.exec(data.toString('latin1'));
      data = body ? Buffer.from(body[1].replace(/\s+/g, ''), 'base64') : Buffer.alloc(0);
    }
    if (data[0] !== 0x30) continue;
    crlCache.set(url, { crl: data, when: Date.now() });
    return { crl: data, reached };
  }
  return { crl: null, reached };
}

/** What a CRL says about cert, once checked as signed by its issuer and current: 0 good, 1 revoked, -1 it can't say. */
function crlAnswer(crl, cert, issuer, now = Date.now()) {
  const none = { status: -1, revokedAt: null };
  try {
    const [tbs, algorithm, signature] = new El(crl).children();
    if (!verifies(tbs.bytes, algorithm, bits(signature), issuer)) return none;
    const fields = tbs.children();
    let i = fields[0].tag === 0x02 ? 1 : 0; // version
    i++; // signature
    if (!fields[i++].bytes.equals(cert.issuer)) return none;
    i++; // thisUpdate
    if (fields[i] && (fields[i].tag === 0x17 || fields[i].tag === 0x18)) {
      if (fields[i].time().getTime() < now - SLACK) return none; // out of date
      i++;
    }
    if (fields[i]?.tag === 0x30) {
      for (const entry of fields[i].children()) {
        const [serial, date] = entry.children();
        if (serial.bytes.equals(cert.serial)) return { status: 1, revokedAt: date.time() };
      }
    }
    return { status: 0, revokedAt: null };
  } catch {
    return none;
  }
}

/** Whether cert has been revoked, asking its issuer: 'good', 'revoked', 'offline' (no service answered) or 'unknown'. */
async function revocationOf(cert, issuer, net) {
  const ocsp = await askOcsp(cert, issuer, net);
  if (ocsp.status === 0) return 'good';
  if (ocsp.status === 1) return 'revoked';
  const { crl, reached } = await fetchCrl(cert, net);
  const answer = crl ? crlAnswer(crl, cert, issuer) : { status: -1 };
  if (answer.status === 0) return 'good';
  if (answer.status === 1) return 'revoked';
  const asked = accessUrls(cert, OID.ocspMethod).length + crlUrls(cert).length > 0;
  return asked && !ocsp.reached && !reached ? 'offline' : 'unknown';
}

/**
 * Ask the issuers, online, whether the certificate or an authority above it has been
 * revoked (signing.cs's Revocation). The chain must reach an authority PDF Tool trusts:
 * a root on the engine's list, or an authority on the EU's lists.
 */
async function revocation(cert, extra, t, net) {
  const chain = await fullChain(cert, extra, net);
  const top = chain.at(-1);
  let anchor = -1;
  if (top.selfIssued && authorities().roots.has(top.thumbprint)) anchor = chain.length - 1;
  else anchor = chain.findIndex((c) => euApproves(c, cert));
  const complete = top.selfIssued || anchor >= 0;
  if (anchor < 0) {
    return {
      revocation: 'unknown',
      detail: complete
        ? t("It comes from an authority PDF Tool doesn't trust, so its issuer can't be asked whether it has been revoked.")
        : t("The certificate of the authority that issued it couldn't be found."),
    };
  }
  // The authority at the top is trusted or it isn't: it isn't asked about. A certificate on the EU's list itself is.
  const last = anchor === 0 ? 0 : anchor - 1;
  const seen = new Set();
  for (let i = 0; i <= last && i + 1 < chain.length; i++) {
    const status = await revocationOf(chain[i], chain[i + 1], net);
    if (status === 'revoked') {
      return {
        revocation: 'revoked',
        detail: i === 0
          ? t("This certificate has been revoked, so it can't be used to sign anymore.")
          : t("The authority that issued this certificate ({0}) has been revoked, so the certificate can't be used to sign anymore.", simpleName(chain[i].subject)),
      };
    }
    seen.add(status);
  }
  if (seen.has('offline')) return { revocation: 'unknown', detail: t("Its issuer's revocation service couldn't be reached. Check your internet connection.") };
  if (seen.has('unknown')) return { revocation: 'unknown', detail: t("Its issuer doesn't say whether it has been revoked, or the answer couldn't be fetched.") };
  return { revocation: 'good' };
}

// ---- CMS (RFC 5652) ----

/** The parts of a CMS SignedData: its content, certificates and first signer. */
function readSignedData(bytes) {
  const info = new El(bytes).children();
  if (info[0].oid() !== OID.signedData) throw new FormatError('Not CMS signed data.');
  const fields = info[1].children()[0].children(); // version, digestAlgorithms, encapContentInfo, [0] certificates, [1] crls, signerInfos
  const encap = fields[2].children();
  const certsField = fields.slice(3).find((f) => f.tag === 0xa0);
  const certs = [];
  for (const c of certsField?.children() ?? []) {
    if (c.tag !== 0x30) continue;
    try {
      certs.push(new Cert(c.bytes));
    } catch {
      /* one the engine can't read */
    }
  }
  const signerInfo = fields.at(-1).children()[0]?.children();
  if (!signerInfo) return { contentType: encap[0].oid(), content: null, certs, signer: null };
  const [, sid, digestAlgorithm] = signerInfo;
  let n = 3;
  const attributes = signerInfo[n].tag === 0xa0 ? signerInfo[n++] : null;
  const signatureAlgorithm = signerInfo[n++];
  const signature = signerInfo[n++].octets();
  const unsigned = signerInfo[n]?.tag === 0xa1 ? signerInfo[n] : null;
  let signer = null;
  if (sid.tag === 0x30) {
    const [issuer, serial] = sid.children();
    signer = certs.find((c) => c.issuer.equals(issuer.bytes) && c.serial.equals(serial.bytes)) ?? null;
  } else if (sid.tag === 0x80) {
    signer = certs.find((c) => c.keyId === sid.content.toString('hex')) ?? null;
  }
  return {
    contentType: encap[0].oid(),
    content: encap[1] ? encap[1].children()[0].octets() : null,
    certs,
    signer,
    digest: HASHES[digestAlgorithm.children()[0].oid()] ?? null,
    attributes,
    signatureAlgorithm,
    signature,
    unsigned: unsigned ? attributesOf(unsigned) : [],
  };
}

/** Attributes as [{ oid, values: [El] }]. */
const attributesOf = (el) => el.children().map((a) => {
  const [type, values] = a.children();
  return { oid: type.oid(), values: values.children() };
});

/** Whether a SignedData's first signer signed its content (its signature only: who the signer is gets checked elsewhere). */
function signedDataVerifies(signed) {
  if (!signed.signer || !signed.digest || !signed.content) return false;
  let data = signed.content;
  if (signed.attributes) {
    const digest = attributesOf(signed.attributes).find((a) => a.oid === OID.messageDigest)?.values[0];
    if (!digest || !digest.content.equals(sha(signed.digest, signed.content))) return false;
    data = Buffer.concat([Buffer.from([0x31]), signed.attributes.toDer().subarray(1)]); // signed as a SET
  }
  return verifies(data, signed.signatureAlgorithm, signed.signature, signed.signer, signed.digest);
}

/** contentType, messageDigest and signingCertificateV2, the attributes PAdES requires (as signing.cs's Cms.SignedAttributes). */
function signedAttributes(digest, cert) {
  return der.setContents(
    der.seq(der.oid(OID.contentType), der.set(der.oid(OID.data))),
    der.seq(der.oid(OID.messageDigest), der.set(der.octets(digest))),
    // SigningCertificateV2 { certs { ESSCertIDv2 { certHash } } }; SHA-256 is the default hash.
    der.seq(der.oid(OID.signingCertificateV2), der.set(der.seq(der.seq(der.seq(der.octets(sha('sha256', cert.der))))))),
  );
}

function signedData(cert, chain, attributes, signature, ec, unsigned) {
  const parts = [
    der.int(1),
    der.seq(cert.issuer, cert.serial),
    der.seq(der.oid(OID.sha256)),
    tlv(0xa0, attributes),
    ec ? der.seq(der.oid(OID.ecdsaWithSha256)) : der.seq(der.oid(OID.sha256WithRsa), der.NULL),
    der.octets(signature),
  ];
  if (unsigned) parts.push(tlv(0xa1, unsigned));
  const content = der.seq(
    der.int(1),
    der.set(der.seq(der.oid(OID.sha256))),
    der.seq(der.oid(OID.data)), // detached: the content is the PDF itself
    tlv(0xa0, der.setContents(cert.der, ...chain.map((c) => c.der))),
    der.set(der.seq(...parts)),
  );
  return der.seq(der.oid(OID.signedData), tlv(0xa0, content));
}

// ---- Timestamps (RFC 3161) ----

/** Ask the authority at url to timestamp a SHA-256 hash. Resolves to its TimeStampToken, once checked. */
async function requestTimestamp(url, hash, t, net) {
  let address;
  try {
    address = new URL(String(url ?? '').trim());
  } catch {
    address = null;
  }
  if (!address || (address.protocol !== 'http:' && address.protocol !== 'https:')) {
    throw new SigningError('timestamp', t("The timestamp server's address isn't a web address (http:// or https://)."));
  }
  const nonce = crypto.randomBytes(8);
  nonce[0] = (nonce[0] & 0x7f) | 0x01;
  const request = der.seq(
    der.int(1),
    der.seq(der.seq(der.oid(OID.sha256)), der.octets(hash)),
    der.uint(nonce),
    der.bool(true), // certReq: the authority's certificate in the token
  );
  const server = address.hostname;
  let reply;
  try {
    reply = await download(net, address.href, { body: request, type: 'application/timestamp-query', accept: 'application/timestamp-reply' });
  } catch (err) {
    if (err instanceof HttpError) throw new SigningError('timestamp', t('The timestamp server {0} turned the request down (HTTP error {1}). Check its address.', server, err.status));
    throw new SigningError('timestamp', t("The timestamp server {0} couldn't be reached: {1}", server, err.cause?.message ?? err.message));
  }
  return timestampToken(reply, hash, nonce, server, t);
}

function timestampToken(reply, hash, nonce, server, t) {
  let token;
  let signed;
  try {
    const [status, tokenEl] = new El(reply).children();
    const [value] = status.children();
    const code = value.tag === 0x02 ? value.int() : -1;
    if (code !== 0 && code !== 1) throw new SigningError('timestamp', t('The timestamp server {0} refused to timestamp the signature (status {1}).', server, code));
    if (!tokenEl) throw new FormatError('No token.');
    token = Buffer.from(tokenEl.bytes);
    signed = readSignedData(token);
    if (signed.contentType !== OID.tstInfo || !signed.content) throw new FormatError('Not a timestamp.');
  } catch (err) {
    if (err instanceof SigningError) throw err;
    throw new SigningError('timestamp', t("The timestamp server {0} sent an answer that isn't a timestamp.", server));
  }
  if (!signedDataVerifies(signed)) throw new SigningError('timestamp', t("The timestamp server {0} sent a timestamp that isn't validly signed.", server));

  let sameRequest = false;
  try {
    // TSTInfo: version, policy, messageImprint, serialNumber, genTime, then optionally accuracy, ordering, nonce...
    const info = new El(signed.content).children();
    const hashed = info[2].children()[1].content;
    if (!hashed.equals(hash)) throw new SigningError('timestamp', t('The timestamp server {0} timestamped something other than this signature.', server));
    const found = info.slice(5).find((f) => f.tag === 0x02); // the nonce: the first INTEGER after genTime
    const strip = (b) => b.subarray(Math.min(b.findIndex((x) => x !== 0) >>> 0, b.length - 1));
    sameRequest = Boolean(found) && strip(found.content).equals(strip(nonce));
  } catch (err) {
    if (err instanceof SigningError) throw err;
    throw new SigningError('timestamp', t("The timestamp server {0} sent an answer that isn't a timestamp.", server));
  }
  if (!sameRequest) throw new SigningError('timestamp', t('The timestamp server {0} answered a different request.', server));
  return token;
}

// ---- Certificate files (PKCS #12) ----

class WrongPassword extends Error {}

/** The password as PKCS #12's older algorithms take it (UTF-16 with a closing zero) and as PBES2 does (UTF-8). For no password, both ways it's written. */
function passwordForms(password) {
  const bmp = (text) => Buffer.concat([Buffer.from(text, 'utf16le').swap16(), Buffer.alloc(2)]);
  if (!password) return [{ bmp: bmp(''), utf8: Buffer.alloc(0) }, { bmp: Buffer.alloc(0), utf8: Buffer.alloc(0) }];
  return [{ bmp: bmp(password), utf8: Buffer.from(password, 'utf8') }];
}

const MAX_ITERATIONS = 10_000_000;

/** PKCS #12's own key derivation (RFC 7292, appendix B.2). id: 1 key, 2 IV, 3 MAC key. */
function pkcs12Key(hash, password, salt, id, iterations, size) {
  if (iterations < 1 || iterations > MAX_ITERATIONS) throw new FormatError('Unsupported iteration count.');
  const [u, v] = HASH_SIZES[hash];
  const fill = (bytes) => {
    const out = Buffer.alloc(bytes.length ? v * Math.ceil(bytes.length / v) : 0);
    for (let i = 0; i < out.length; i++) out[i] = bytes[i % bytes.length];
    return out;
  };
  const block = Buffer.concat([fill(salt), fill(password)]);
  const out = [];
  for (let made = 0; made < size; made += u) {
    let a = crypto.createHash(hash).update(Buffer.alloc(v, id)).update(block).digest();
    for (let r = 1; r < iterations; r++) a = sha(hash, a);
    out.push(a);
    if (made + u >= size) break;
    const b = Buffer.alloc(v);
    for (let i = 0; i < v; i++) b[i] = a[i % u];
    for (let j = 0; j < block.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) {
        const sum = block[j + k] + b[k] + carry;
        block[j + k] = sum & 0xff;
        carry = sum >> 8;
      }
    }
  }
  return Buffer.concat(out).subarray(0, size);
}

/** PBKDF2's parameters: salt, iterations, key length (or null) and the HMAC's hash. */
function pbkdf2Params(el) {
  const [id, params] = el.children();
  if (id.oid() !== OID.pbkdf2) throw new FormatError('Unsupported key derivation.');
  const p = params.children();
  if (p[0].tag !== 0x04) throw new FormatError('Unsupported salt.');
  let i = 2;
  const length = p[i]?.tag === 0x02 ? p[i++].int() : null;
  const hash = p[i] ? PRFS[p[i].children()[0].oid()] : 'sha1';
  const iterations = p[1].int();
  if (!hash || iterations < 1 || iterations > MAX_ITERATIONS) throw new FormatError('Unsupported key derivation.');
  return { salt: p[0].content, iterations, length, hash };
}

/** Decrypt data encrypted with a password, as algorithm (an AlgorithmIdentifier element) says. Throws when the password doesn't fit. */
function decrypt(algorithm, data, password) {
  const [idEl, params] = algorithm.children();
  const id = idEl.oid();
  let cipher;
  let key;
  let iv;
  if (id === OID.pbes2) {
    const [kdf, scheme] = params.children();
    const { salt, iterations, length, hash } = pbkdf2Params(kdf);
    const [schemeId, ivEl] = scheme.children();
    const known = CIPHERS[schemeId.oid()];
    if (!known || ivEl?.tag !== 0x04) throw new FormatError('Unsupported encryption.');
    cipher = known[0];
    key = crypto.pbkdf2Sync(password.utf8, salt, iterations, length ?? known[1], hash);
    iv = ivEl.content;
  } else if (PKCS12_CIPHERS[id]) {
    const [name, keySize, ivSize] = PKCS12_CIPHERS[id];
    const [salt, iterations] = params.children();
    cipher = name;
    key = pkcs12Key('sha1', password.bmp, salt.content, 1, iterations.int(), keySize);
    iv = ivSize ? pkcs12Key('sha1', password.bmp, salt.content, 2, iterations.int(), ivSize) : null;
  } else {
    throw new FormatError('Unsupported encryption.');
  }
  const decipher = crypto.createDecipheriv(cipher, key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** Decrypt with the first form of the password that fits, checking that what comes out is ASN.1. */
function decryptWithAny(algorithm, data, passwords) {
  let unsupported = null;
  for (const password of passwords) {
    try {
      const plain = decrypt(algorithm, data, password);
      if (new El(plain).end === plain.length) return plain;
    } catch (err) {
      if (err instanceof FormatError && /Unsupported/.test(err.message)) unsupported = err;
    }
  }
  throw unsupported ?? new WrongPassword();
}

/** Whether the file's MAC matches with this form of the password. */
function macMatches(macData, authSafe, password) {
  const parts = macData.children(); // mac DigestInfo, macSalt, iterations
  const [algorithm, expected] = parts[0].children();
  const [idEl, params] = algorithm.children();
  let mac;
  if (idEl.oid() === OID.pbmac1) {
    // RFC 9579: the key from PBKDF2, the MAC an HMAC; the outer salt and count aren't used.
    const [kdf, scheme] = params.children();
    const { salt, iterations, length, hash: kdfHash } = pbkdf2Params(kdf);
    const hash = PRFS[scheme.children()[0].oid()];
    if (!hash || !length) throw new FormatError('Unsupported MAC.');
    mac = crypto.createHmac(hash, crypto.pbkdf2Sync(password.utf8, salt, iterations, length, kdfHash)).update(authSafe).digest();
  } else {
    const hash = HASHES[idEl.oid()];
    if (!hash) throw new FormatError('Unsupported MAC.');
    const iterations = parts[2] ? parts[2].int() : 1;
    const key = pkcs12Key(hash, password.bmp, parts[1].content, 3, iterations, HASH_SIZES[hash][0]);
    mac = crypto.createHmac(hash, key).update(authSafe).digest();
  }
  return mac.length === expected.content.length && crypto.timingSafeEqual(mac, expected.content);
}

/** The private keys (PKCS #8, DER) and certificates in a PKCS #12 file. */
function readPkcs12(bytes, password) {
  const pfx = new El(bytes).children(); // version, authSafe, macData
  if (pfx[0].int() !== 3) throw new FormatError('Not a PKCS #12 file.');
  const [type, wrapped] = pfx[1].children();
  if (type.oid() !== OID.data) throw new FormatError('Unsupported PKCS #12 file.'); // public-key integrity mode
  const authSafe = wrapped.children()[0].octets();
  let passwords = passwordForms(password);
  if (pfx[2]) {
    const fitting = passwords.filter((p) => macMatches(pfx[2], authSafe, p));
    if (!fitting.length) throw new WrongPassword();
    passwords = [...fitting, ...passwords.filter((p) => !fitting.includes(p))];
  }
  const found = { keys: [], certs: [] };
  const bags = (buf, depth) => {
    if (depth > 4) throw new FormatError('Unsupported PKCS #12 file.');
    for (const bag of new El(buf).children()) {
      const [idEl, valueEl, attributesEl] = bag.children();
      const value = valueEl.children()[0];
      const keyId = attributesEl ? attributesOf(attributesEl).find((a) => a.oid === OID.localKeyId)?.values[0]?.content : null;
      const id = idEl.oid();
      if (id === OID.keyBag) found.keys.push({ der: value.toDer(), keyId });
      else if (id === OID.shroudedKeyBag) {
        const [algorithm, data] = value.children();
        found.keys.push({ der: new El(decryptWithAny(algorithm, data.octets(), passwords)).toDer(), keyId });
      } else if (id === OID.certBag) {
        const [certType, certValue] = value.children();
        if (certType.oid() === OID.x509Certificate) found.certs.push({ der: certValue.children()[0].octets(), keyId });
      } else if (id === OID.safeContentsBag) bags(value.bytes, depth + 1);
    }
  };
  for (const info of new El(authSafe).children()) {
    const [kind, content] = info.children();
    const contentType = kind.oid();
    if (contentType === OID.data) bags(content.children()[0].octets(), 0);
    else if (contentType === OID.encryptedData) {
      const [, encrypted] = content.children()[0].children(); // version, EncryptedContentInfo
      const [, algorithm, data] = encrypted.children();
      if (data) bags(decryptWithAny(algorithm, data.octets(), passwords), 0);
    } else throw new FormatError('Unsupported PKCS #12 file.'); // encrypted for a certificate
  }
  return found;
}

/** Open a .pfx/.p12 file sent as base64: { certificate, key, others }. */
function openFile(base64, password, t) {
  if (!base64) throw new SigningError('request', t('No certificate file was given.'));
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) throw new SigningError('request', t("The certificate file couldn't be read."));
  let found;
  try {
    found = readPkcs12(bytes, password ?? '');
  } catch (err) {
    if (err instanceof WrongPassword) throw new SigningError('password', t('The password for the certificate file is wrong.'));
    throw new SigningError('file', t("This certificate file couldn't be opened. Check the password, and that it's a .pfx or .p12 file with a private key."));
  }
  const certs = [];
  for (const item of found.certs) {
    try {
      certs.push({ cert: new Cert(item.der), keyId: item.keyId });
    } catch {
      /* one the engine can't read */
    }
  }
  // The certificate is the one whose key is in the file: the one with the same local key id first.
  let unusable = false; // a key the engine can't use, such as one on a brainpool curve
  for (const item of found.keys) {
    let key;
    try {
      key = crypto.createPrivateKey({ key: item.der, format: 'der', type: 'pkcs8' });
    } catch {
      unusable = true;
      continue;
    }
    const sameId = (c) => item.keyId && c.keyId && c.keyId.equals(item.keyId);
    const match = [...certs.filter(sameId), ...certs.filter((c) => !sameId(c))].find((c) => {
      try {
        return c.cert.x509.checkPrivateKey(key);
      } catch {
        return false;
      }
    });
    if (!match) continue;
    if (match.cert.keyAlgorithm !== OID.rsa && match.cert.keyAlgorithm !== OID.ec) {
      throw new SigningError('file', t("This certificate's kind of key can't sign PDFs in PDF Tool."));
    }
    return { certificate: match.cert, key, others: certs.filter((c) => c !== match).map((c) => c.cert) };
  }
  if (unusable) throw new SigningError('file', t("This certificate's kind of key can't sign PDFs in PDF Tool."));
  throw new SigningError('file', t("This certificate file doesn't contain a private key, so it can't sign."));
}

// ---- The requests ----

function digestOf(form, t) {
  const hex = form.digest ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new SigningError('request', t('The document digest is missing or invalid.'));
  return Buffer.from(hex, 'hex');
}

/** A file, or else the certificates installed in the system, which only PDF Tool for Windows can use. */
function fileOf(form, t) {
  if (form.pfx == null && form.cert) {
    throw new SigningError('unsupported', t('Certificates installed on the computer and ID cards can only be used in PDF Tool for Windows. Use a certificate file (.pfx or .p12).'), 501);
  }
  if (form.pfx == null) throw new SigningError('request', t('No certificate was chosen.'));
  return openFile(form.pfx, form.password, t);
}

async function sign(form, t, net) {
  const digest = digestOf(form, t);
  const { certificate: cert, key, others } = fileOf(form, t);
  const now = Date.now();
  const day = (date) => date.toLocaleDateString(t.locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  if (now > cert.notAfter.getTime()) throw new SigningError('expired', t('This certificate expired on {0}.', day(cert.notAfter)));
  if (now < cert.notBefore.getTime()) throw new SigningError('expired', t("This certificate isn't valid until {0}.", day(cert.notBefore)));

  const ec = cert.keyAlgorithm === OID.ec;
  const attributes = signedAttributes(digest, cert);
  const signature = crypto.sign('sha256', tlv(0x31, attributes), ec ? { key, dsaEncoding: 'der' } : { key, padding: crypto.constants.RSA_PKCS1_PADDING });

  // The timestamp covers the signature value, proving the signature existed at that time.
  let unsigned = null;
  let timestampError = null;
  if (form.tsa) {
    try {
      unsigned = der.seq(der.oid(OID.timestampToken), der.set(await requestTimestamp(form.tsa, sha('sha256', signature), t, net)));
    } catch (err) {
      if (!(err instanceof SigningError)) throw err;
      timestampError = err.message;
    }
  }
  const cms = signedData(cert, signingChain(cert, others), attributes, signature, ec, unsigned);
  return { cms: cms.toString('base64'), ...(timestampError ? { timestampError } : {}) };
}

/**
 * For a CMS signature: its signer's certificates up to the root, and those of the
 * timestamp authority that timestamped it, each with an OCSP answer or a CRL (PAdES
 * baseline B-LT). Replies { certs, ocsps, crls, missing } (base64 DER).
 */
async function validation(form, t, net) {
  let signed;
  try {
    signed = readSignedData(Buffer.from(form.cms ?? '', 'base64'));
  } catch {
    throw new SigningError('request', t('The request is missing data or has invalid data.'));
  }
  const found = { certs: [], ocsps: [], crls: [], missing: [], seen: new Set() };
  await gather(found, signed.signer, signed.certs, net);
  for (const attribute of signed.unsigned.filter((a) => a.oid === OID.timestampToken)) {
    for (const value of attribute.values) {
      try {
        const token = readSignedData(value.bytes);
        await gather(found, token.signer, token.certs, net);
      } catch {
        /* a token PDF Tool can't read */
      }
    }
  }
  const base64 = (list) => list.map((b) => b.toString('base64'));
  return { certs: base64(found.certs), ocsps: base64(found.ocsps), crls: base64(found.crls), missing: found.missing };
}

async function gather(found, cert, extra, net) {
  if (!cert) return;
  const chain = await fullChain(cert, extra, net);
  for (let i = 0; i < chain.length; i++) {
    const current = chain[i];
    if (found.seen.has(current.thumbprint)) continue;
    found.seen.add(current.thumbprint);
    found.certs.push(current.der);
    if (current.selfIssued) continue; // a root: trusted or not, never revoked
    const issuer = chain[i + 1];
    if (issuer) {
      const ocsp = await askOcsp(current, issuer, net);
      if (ocsp.reply) {
        found.ocsps.push(ocsp.reply);
        continue;
      }
      const { crl } = await fetchCrl(current, net);
      if (crl && crlAnswer(crl, current, issuer).status >= 0) {
        if (!found.crls.some((other) => other.equals(crl))) found.crls.push(crl);
        continue;
      }
    }
    found.missing.push(simpleName(current.subject));
  }
}

/**
 * Answer a request from the page, as PDF Tool Helper.exe does: action is "certs",
 * "inspect", "check", "sign", "timestamp" or "validation"; body holds form-encoded
 * fields. net is the fetch to reach authorities with. Resolves to { status, json }.
 */
async function handle(action, body, net) {
  const form = Object.fromEntries(new URLSearchParams(body));
  const t = translator(form.lang);
  const reply = (json, status = 200) => ({ status, json: JSON.stringify(json) });
  try {
    if (action === 'certs') return reply({ certificates: [], store: false });
    if (action === 'inspect') return reply({ certificate: describe(openFile(form.pfx, form.password, t).certificate, 'file') });
    if (action === 'check') {
      const { certificate, others } = fileOf(form, t);
      return reply(await revocation(certificate, others, t, net));
    }
    if (action === 'sign') return reply(await sign(form, t, net));
    if (action === 'timestamp') {
      const token = await requestTimestamp(form.tsa, digestOf(form, t), t, net);
      return reply({ token: token.toString('base64') });
    }
    if (action === 'validation') return reply(await validation(form, t, net));
    return reply({ error: t('Unknown signing request.'), code: 'request' }, 404);
  } catch (err) {
    if (err instanceof SigningError) return reply({ error: err.message, code: err.code }, err.status);
    return reply({ error: err.message, code: 'failed' }, 500);
  }
}

module.exports = { handle, ACTIONS: ['certs', 'inspect', 'check', 'sign', 'timestamp', 'validation'] };
