// Just enough ASN.1 (DER, and the BER that some signing tools write) to read the
// CMS signatures, certificates and timestamps inside signed PDFs.
//
// A node is { b, tag, start, cstart, cend, end }: the bytes it was read from,
// its tag, where it starts, where its content starts and ends, and where it ends.

export function read(b, pos = 0) {
  if (pos + 2 > b.length) throw new Error('Truncated ASN.1 data.');
  const tag = b[pos];
  if ((tag & 0x1f) === 0x1f) throw new Error('Unsupported ASN.1 tag.');
  let p = pos + 1;
  let length = b[p++];
  if (length === 0x80) {
    // Indefinite length (BER): the content runs to an end-of-contents marker.
    let q = p;
    while (!(b[q] === 0 && b[q + 1] === 0)) {
      if (q >= b.length) throw new Error('Truncated ASN.1 data.');
      q = read(b, q).end;
    }
    return { b, tag, start: pos, cstart: p, cend: q, end: q + 2 };
  }
  if (length & 0x80) {
    const n = length & 0x7f;
    if (n === 0 || n > 4 || p + n > b.length) throw new Error('Unsupported ASN.1 length.');
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + b[p++];
  }
  if (p + length > b.length) throw new Error('Truncated ASN.1 data.');
  return { b, tag, start: pos, cstart: p, cend: p + length, end: p + length };
}

/** The elements inside a constructed node. */
export function kids(node) {
  const out = [];
  for (let p = node.cstart; p < node.cend; ) {
    const kid = read(node.b, p);
    out.push(kid);
    p = kid.end;
  }
  return out;
}

export const content = (node) => node.b.subarray(node.cstart, node.cend);

/** The node as encoded, tag and length included. */
export const whole = (node) => node.b.subarray(node.start, node.end);

/** An OCTET STRING's bytes, also when BER splits it into pieces. */
export function octets(node) {
  if (node.tag !== 0x24) return content(node);
  const parts = kids(node).map(octets);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** An OBJECT IDENTIFIER in dotted form. */
export function oid(node) {
  const c = content(node);
  const parts = [];
  let value = 0;
  for (const byte of c) {
    value = value * 128 + (byte & 0x7f);
    if (byte & 0x80) continue;
    if (!parts.length) {
      const first = value < 80 ? Math.floor(value / 40) : 2;
      parts.push(first, value - first * 40);
    } else {
      parts.push(value);
    }
    value = 0;
  }
  return parts.join('.');
}

const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes);

/** A UTCTime or GeneralizedTime as a Date, or null. */
export function time(node) {
  const text = latin1(content(node));
  const m =
    node.tag === 0x17
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})?$/.exec(text)
      : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:[.,](\d+))?(Z|[+-]\d{4})?$/.exec(text);
  if (!m) return null;
  let year = Number(m[1]);
  if (node.tag === 0x17) year += year < 50 ? 2000 : 1900;
  const fraction = node.tag === 0x17 ? 0 : Number(`0.${m[7] ?? 0}`);
  const zone = node.tag === 0x17 ? m[7] : m[8];
  let ms = Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)) + Math.round(fraction * 1000);
  if (zone && zone !== 'Z') ms -= (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3))) * 60000;
  return new Date(ms);
}

/** A text value of a certificate's name. */
export function text(node) {
  const c = content(node);
  if (node.tag === 0x0c) return new TextDecoder('utf-8').decode(c);
  if (node.tag === 0x1e) return new TextDecoder('utf-16be').decode(c);
  return latin1(c);
}

/** An INTEGER's bytes without its sign padding. */
export function unsigned(node) {
  const c = content(node);
  let i = 0;
  while (i < c.length - 1 && c[i] === 0) i++;
  return c.subarray(i);
}

export function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
