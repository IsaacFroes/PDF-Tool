// Photos of documents: where the page is in the photo, the page straightened out of it, and
// a clean black-and-white "scan" of it that also makes a much smaller PDF.
//
// Points are in pixels of the image as it's shown (an <img> with its EXIF rotation applied),
// measured from its top-left corner, x to the right and y down. (0, 0) is the outer corner of
// the first pixel and (width, height) the outer corner of the last, so the corners
//   [[0, 0], [width, 0], [width, height], [0, height]]
// are the whole image. Corners go clockwise from the top-left one: top-left, top-right,
// bottom-right, bottom-left. The corner that comes first becomes the top-left of the page.
//
// Sources can be an <img>, an ImageBitmap, a canvas (or OffscreenCanvas) or an ImageData.
// What's transparent in them counts as white, as on a page.

import { PDFImage, PDFRawStream } from '../vendor/pdf-lib.esm.min.js';

// ---- Where the page is ----

const GUESS_SIDE = 512; // pixels: the photo is looked at this small

/**
 * A guess of the page's four corners in a photo, for where the corners start: [[x, y] ×4],
 * clockwise from the top-left, or null when it's unsure (then use the whole image). It
 * looks for the largest bright, colourless area, as paper is, and the quadrilateral that
 * fits it. Never throws.
 */
export function findCorners(source) {
  try {
    return source ? guessCorners(source) : null;
  } catch (err) {
    console.warn(err);
    return null;
  }
}

function guessCorners(source) {
  const [width, height] = sizeOf(source);
  if (!(Math.min(width, height) >= 32)) return null;
  const k = Math.min(1, GUESS_SIDE / Math.max(width, height));
  const { data, width: w, height: h } = pixelsOf(source, k);

  // How much like paper each pixel is: without colour, and bright. Colour counts most, as
  // a shadow doesn't change it: paper in the shadow of the phone is still paper.
  let v = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < v.length; i += 4, j++) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const colourless = (Math.min(r, g, b) + 8) / (Math.max(r, g, b) + 8);
    v[j] = 255 * colourless * Math.sqrt((r * 77 + g * 150 + b * 29) / 65280);
  }
  v = boxBlur(v, w, h, 2); // less noise, and less of the text

  // Paper or not, by the value that best splits the two (Otsu's method).
  const cut = otsu(v);
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < v.length; i++) mask[i] = v[i] > cut ? 1 : 0;
  // Shrunk a little, so what's bright next to the page doesn't join it.
  const shrink = 2;
  for (let i = 0; i < shrink; i++) mask = erode(mask, w, h);

  const region = largestRegion(mask, w, h);
  if (!region || region.area < 0.05 * w * h) return null;
  const hull = convexHull(region.edges);
  if (hull.length < 4) return null;
  const inner = largestQuad(simplify(hull, 16));
  // Sure enough? The region has to be a quadrilateral (not a round or ragged blob) that it fills.
  if (!inner || polygonArea(inner) < 0.9 * polygonArea(hull) || region.area < 0.85 * polygonArea(inner)) return null;
  // Back out by what it was shrunk.
  const quad = offsetQuad(inner, shrink);
  if (!quad || !isConvex(quad) || !anglesBetween(quad, 30, 150)) return null;
  const area = polygonArea(quad);
  if (area < 0.08 * w * h || area > 0.97 * w * h) return null; // too small to be it, or the whole photo anyway
  return orderCorners(quad.map(([x, y]) => [clamp(x / k, 0, width), clamp(y / k, 0, height)]));
}

/** The corners clockwise, starting from the one nearest the top-left. */
export function orderCorners(points) {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  // With y downward, a growing angle goes clockwise.
  const sorted = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let first = 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i][0] + sorted[i][1] < sorted[first][0] + sorted[first][1]) first = i;
  return [...sorted.slice(first), ...sorted.slice(0, first)].map(([x, y]) => [x, y]);
}

/** Whether four corners, in their order, make a convex quadrilateral that isn't flat. */
export function isConvex(corners) {
  if (corners?.length !== 4 || !corners.every((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-9) return false;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return true;
}

function anglesBetween(quad, low, high) {
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [quad[(i + 3) % 4], quad[i], quad[(i + 1) % 4]];
    const angle = (Math.acos(clamp(((a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1])) / (Math.hypot(a[0] - b[0], a[1] - b[1]) * Math.hypot(c[0] - b[0], c[1] - b[1])), -1, 1)) * 180) / Math.PI;
    if (!(angle >= low && angle <= high)) return false;
  }
  return true;
}

function otsu(values) {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[values[i]]++;
  let total = 0;
  for (let i = 0; i < 256; i++) total += i * hist[i];
  let [best, cut, below, sumBelow] = [-1, 128, 0, 0];
  for (let t = 0; t < 255; t++) {
    below += hist[t];
    sumBelow += t * hist[t];
    const above = values.length - below;
    if (!below || !above) continue;
    const between = below * above * (sumBelow / below - (total - sumBelow) / above) ** 2;
    if (between > best) [best, cut] = [between, t];
  }
  return cut;
}

function erode(mask, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
      out[i] = mask[i] & mask[i - 1] & mask[i + 1] & mask[i - w] & mask[i + w];
    }
  }
  return out;
}

/** The largest 4-connected area of the mask: its size, and the outer corners of its leftmost and rightmost pixel on each row. */
function largestRegion(mask, w, h) {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let [best, bestArea] = [0, 0];
  for (let start = 0, id = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    id++;
    let [top, area] = [0, 0];
    stack[top++] = start;
    label[start] = id;
    while (top) {
      const i = stack[--top];
      area++;
      const x = i % w;
      if (x > 0 && mask[i - 1] && !label[i - 1]) (label[i - 1] = id), (stack[top++] = i - 1);
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) (label[i + 1] = id), (stack[top++] = i + 1);
      if (i >= w && mask[i - w] && !label[i - w]) (label[i - w] = id), (stack[top++] = i - w);
      if (i < mask.length - w && mask[i + w] && !label[i + w]) (label[i + w] = id), (stack[top++] = i + w);
    }
    if (area > bestArea) [best, bestArea] = [id, area];
  }
  if (!best) return null;
  const edges = [];
  for (let y = 0; y < h; y++) {
    let [left, right] = [-1, -1];
    for (let x = 0, i = y * w; x < w; x++, i++) {
      if (label[i] !== best) continue;
      if (left < 0) left = x;
      right = x;
    }
    if (left >= 0) edges.push([left, y], [left, y + 1], [right + 1, y], [right + 1, y + 1]);
  }
  return { area: bestArea, edges };
}

/** Andrew's monotone chain: the convex hull, clockwise on screen (y down). */
function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half(p.reverse())];
}

function polygonArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [a, b] = [points[i], points[(i + 1) % points.length]];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

/** Drop the corners whose loss changes the polygon least until n are left. */
function simplify(points, n) {
  const p = [...points];
  while (p.length > n) {
    let [worst, least] = [0, Infinity];
    for (let i = 0; i < p.length; i++) {
      const loss = polygonArea([p[(i + p.length - 1) % p.length], p[i], p[(i + 1) % p.length]]);
      if (loss < least) [worst, least] = [i, loss];
    }
    p.splice(worst, 1);
  }
  return p;
}

/** Of a convex polygon's corners, the four that make the largest quadrilateral. */
function largestQuad(p) {
  if (p.length < 4) return null;
  let [best, bestArea] = [null, 0];
  for (let a = 0; a < p.length; a++)
    for (let b = a + 1; b < p.length; b++)
      for (let c = b + 1; c < p.length; c++)
        for (let d = c + 1; d < p.length; d++) {
          const area = polygonArea([p[a], p[b], p[c], p[d]]);
          if (area > bestArea) [best, bestArea] = [[p[a], p[b], p[c], p[d]], area];
        }
  return best;
}

/** A convex quadrilateral with each side moved outward by d. */
function offsetQuad(quad, d) {
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  const lines = quad.map((a, i) => {
    const b = quad[(i + 1) % 4];
    let [nx, ny] = [b[1] - a[1], a[0] - b[0]];
    const len = Math.hypot(nx, ny);
    [nx, ny] = [nx / len, ny / len];
    if (nx * (a[0] - cx) + ny * (a[1] - cy) < 0) [nx, ny] = [-nx, -ny]; // outward
    return { nx, ny, c: nx * a[0] + ny * a[1] + d };
  });
  const out = [];
  for (let i = 0; i < 4; i++) {
    const [l1, l2] = [lines[(i + 3) % 4], lines[i]];
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 1e-9) return null;
    out.push([(l1.c * l2.ny - l1.ny * l2.c) / det, (l1.nx * l2.c - l1.c * l2.nx) / det]);
  }
  return out;
}

// ---- Straightening ----

/**
 * The page inside four corners (see the top of this file), straightened into a rectangle:
 * a new canvas. Its shape is the page's (pageAspect), unless aspect (width / height) gives
 * it one, such as 1 / Math.SQRT2 for A4. It keeps the detail the photo has (no side shorter
 * than in the photo), up to maxSide pixels on its longer side. Corners have to make a convex
 * quadrilateral (isConvex); a RangeError says when they don't. A 12-megapixel photo takes
 * a fraction of a second.
 */
export function warp(source, corners, { maxSide = 6000, aspect } = {}) {
  if (!isConvex(corners)) throw new RangeError('The corners don’t make a quadrilateral.');
  const [sw, sh] = sizeOf(source);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [p0, p1, p2, p3] = corners;
  const across = Math.max(dist(p0, p1), dist(p3, p2));
  const down = Math.max(dist(p0, p3), dist(p1, p2));
  const shape = aspect > 0 ? aspect : pageAspect(corners, sw, sh);
  let width = Math.max(across, down * shape);
  let height = width / shape;
  const fit = Math.min(1, maxSide / Math.max(width, height));
  width = Math.max(1, Math.round(width * fit));
  height = Math.max(1, Math.round(height * fit));

  // Sampling only one point per pixel misses detail when shrinking a lot: shrink the
  // photo first, smoothly, to about the page's new size.
  const shrink = Math.min(1, Math.sqrt((1.5 * width * height) / polygonArea(corners)));
  const scale = shrink < 0.75 ? shrink : 1;
  const src = pixelsOf(source, scale);
  const kx = src.width / sw;
  const ky = src.height / sh;
  const q = corners.map(([x, y]) => [x * kx, y * ky]);

  const out = new ImageData(width, height);
  straighten(src, q, out);
  const canvas = makeCanvas(width, height);
  canvas.getContext('2d').putImageData(out, 0, 0);
  return canvas;
}

/**
 * The page's shape (width / height) before it was photographed at an angle, from where
 * its corners are in a photo of width × height pixels as taken (not cropped: its middle
 * is taken to be where the camera pointed), and the camera's focal length (Zhang and He,
 * "Whiteboard scanning and image enhancement", 2007). Null for corners that aren't a
 * convex quadrilateral.
 */
export function pageAspect(corners, width, height) {
  if (!isConvex(corners) || !(width > 0 && height > 0)) return null;
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // As in the paper: m1 top-left, m2 top-right, m3 bottom-left, m4 bottom-right.
  const [m1, m2, m4, m3] = corners.map(([x, y]) => [x, y, 1]);
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1];
  const n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];
  const [u0, v0] = [width / 2, height / 2];
  // The focal length, from the corners when they tell it well, which is when the page leans
  // both ways. Otherwise, or when it comes out unlikely, a phone's usual lens's (26 mm in
  // 35 mm terms: 0.6 times the diagonal). Pages photographed square on come out the shape
  // of their sides whatever it is.
  const diagonal = Math.hypot(width, height);
  let f = 0.6 * diagonal;
  if (Math.min(Math.abs(k2 - 1), Math.abs(k3 - 1)) > 0.1) {
    const ff = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0) +
      (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / (n2[2] * n3[2]);
    if (ff > (0.4 * diagonal) ** 2 && ff < (2.5 * diagonal) ** 2) f = Math.sqrt(ff);
  }
  const length = (n) => ((n[0] - u0 * n[2]) / f) ** 2 + ((n[1] - v0 * n[2]) / f) ** 2 + n[2] ** 2;
  const aspect = Math.sqrt(length(n2) / length(n3));
  return aspect > 0 && Number.isFinite(aspect) ? aspect : null;
}

/**
 * Fill out with the quadrilateral q of src: each pixel of out, by its centre, is
 * mapped into src by a homography and read there between its four nearest pixels.
 */
function straighten(src, q, out) {
  const { width: W, height: H } = out;
  const { width: sw, height: sh } = src;
  const from = new Uint32Array(src.data.buffer, src.data.byteOffset, sw * sh);
  const to = new Uint32Array(out.data.buffer);
  // The unit square onto q (Heckbert's closed form): x = (a u + b v + c) / (g u + h v + 1), y likewise with d, e, f.
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const [sx, sy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  const [dx1, dx2, dy1, dy2] = [x1 - x2, x3 - x2, y1 - y2, y3 - y2];
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  const [a, b, c] = [x1 - x0 + g * x1, x3 - x0 + h * x3, x0];
  const [d, e, f] = [y1 - y0 + g * y1, y3 - y0 + h * y3, y0];
  const WHITE = 0xffffffff;
  const [maxX, maxY] = [sw - 1, sh - 1];

  for (let j = 0, o = 0; j < H; j++) {
    const v = (j + 0.5) / H;
    // Along a row everything changes by the same step: no division but the one per pixel.
    let nx = a * (0.5 / W) + b * v + c;
    let ny = d * (0.5 / W) + e * v + f;
    let nw = g * (0.5 / W) + h * v + 1;
    const [ax, ay, aw] = [a / W, d / W, g / W];
    for (let i = 0; i < W; i++, o++, nx += ax, ny += ay, nw += aw) {
      // Pixel centres are at +0.5; reading between them works from their indexes.
      const x = nx / nw - 0.5;
      const y = ny / nw - 0.5;
      if (!(x > -1 && y > -1 && x < sw && y < sh)) {
        to[o] = WHITE; // outside the photo (or NaN)
        continue;
      }
      const xf = x < 0 ? 0 : x > maxX ? maxX : x;
      const yf = y < 0 ? 0 : y > maxY ? maxY : y;
      const xi = xf | 0;
      const yi = yf | 0;
      const tx = xf - xi;
      const ty = yf - yi;
      const i00 = yi * sw + xi;
      const i10 = xi < maxX ? i00 + 1 : i00;
      const i01 = yi < maxY ? i00 + sw : i00;
      const i11 = xi < maxX ? i01 + 1 : i01;
      const p00 = from[i00], p10 = from[i10], p01 = from[i01], p11 = from[i11];
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const r = (p00 & 255) * w00 + (p10 & 255) * w10 + (p01 & 255) * w01 + (p11 & 255) * w11;
      const gg = ((p00 >> 8) & 255) * w00 + ((p10 >> 8) & 255) * w10 + ((p01 >> 8) & 255) * w01 + ((p11 >> 8) & 255) * w11;
      const bb = ((p00 >> 16) & 255) * w00 + ((p10 >> 16) & 255) * w10 + ((p01 >> 16) & 255) * w01 + ((p11 >> 16) & 255) * w11;
      // ImageData is RGBA in memory, which a Uint32 reads backwards on little-endian machines (all of them here).
      to[o] = (0xff000000 | ((bb + 0.5) << 16) | ((gg + 0.5) << 8) | (r + 0.5)) >>> 0;
    }
  }
}

// ---- The scan look ----

/**
 * A clean black-and-white document, as a scanner makes it: a new canvas whose pixels are
 * black or white. Shadows and uneven light are evened out first, then each pixel is
 * compared with those around it (Sauvola's method), so faint and small text stays. Large
 * dark areas stay black, and so do coloured ones clearly darker than the paper around them
 * (a coloured heading bar, a stamp, a signature in blue), but not a highlighter's colour,
 * in the light or in a shadow. gray: true gives the evened-out gray picture instead, for
 * pages with photos.
 */
export function scanLook(source, { gray = false } = {}) {
  const { data, width: w, height: h } = pixelsOf(source, 1);
  const lum = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
  const coloured = colouredMask(data, lum);

  const { even, paper } = evenOut(lum, w, h, coloured);
  const out = new ImageData(w, h);
  const px = new Uint32Array(out.data.buffer);
  if (gray) {
    for (let i = 0; i < even.length; i++) px[i] = (0xff000000 | (even[i] * 0x010101)) >>> 0;
  } else {
    const black = sauvola(even, w, h);
    // What's dark in itself stays black, though it's too large for the comparison to see (a
    // grey heading bar, a logo): the evening out may take it for shadow. And what's coloured
    // and clearly darker than the paper around it is ink: a coloured heading bar, which the
    // comparison would make white with its white letters, but not a highlighter's colour.
    const dark = paper * 0.35;
    for (let i = 0; i < lum.length; i++) if (lum[i] < dark || (coloured[i] && even[i] < INK)) black[i] = 1;
    despeckle(black, w, h, Math.max(2, Math.round(3 * ((w * h) / 8.7e6))));
    clearEdges(black, w, h, Math.max(3, Math.round(Math.min(w, h) / 100)));
    for (let i = 0; i < black.length; i++) px[i] = black[i] ? 0xff000000 : 0xffffffff;
  }
  const canvas = makeCanvas(w, h);
  canvas.getContext('2d').putImageData(out, 0, 0);
  return canvas;
}

const INK = 0.6 * 255; // evened out, coloured and darker than this: ink

/**
 * Which pixels are coloured (1) and which aren't (0), against the paper's own colour, that
 * of the brightest tenth of the picture: under warm light, white paper is orange in a photo.
 * Paper is without colour, in the light and in a shadow; ink and fills may have one.
 */
function colouredMask(data, lum) {
  const hist = new Float64Array(256);
  for (let j = 0; j < lum.length; j++) hist[lum[j]]++;
  let bright = 255;
  for (let n = 0; bright > 0 && n + hist[bright] < 0.1 * lum.length; bright--) n += hist[bright];
  let [r, g, b, count] = [0, 0, 0, 0];
  for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
    if (lum[j] < bright) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    count++;
  }
  const tint = [r, g, b].map((s) => Math.max(16, s / Math.max(1, count)));
  const top = Math.max(...tint);
  const [kr, kg, kb] = tint.map((v) => top / v);
  const coloured = new Uint8Array(lum.length);
  for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
    const rr = data[i] * kr;
    const gg = data[i + 1] * kg;
    const bb = data[i + 2] * kb;
    const hi = rr > gg ? (rr > bb ? rr : bb) : gg > bb ? gg : bb;
    const lo = rr < gg ? (rr < bb ? rr : bb) : gg < bb ? gg : bb;
    if (hi - lo > (hi * 0.3 > 40 ? hi * 0.3 : 40)) coloured[j] = 1;
  }
  return coloured;
}

/**
 * Brightness evened out: the paper becomes white wherever it is, in light or in shadow.
 * Gives { even, paper }, paper being how bright the paper is at its brightest. How bright
 * it is everywhere is measured on blocks: the average of what has no colour in them (as
 * paper has none: a coloured heading bar is not paper in a shadow), from the blocks around
 * where there's too little of that or it's too dark to be paper, then the brightest around
 * each (that leaves out the text), smoothed. The edges aren't measured: what's there may
 * be the table, where the corners were a little off. coloured: colouredMask's.
 */
function evenOut(lum, w, h, coloured) {
  const size = Math.max(4, Math.round(Math.min(w, h) / 150));
  const band = Math.max(3, Math.round(Math.min(w, h) / 100));
  const bw = Math.ceil(w / size);
  const bh = Math.ceil(h / size);
  const sum = new Float64Array(bw * bh);
  const count = new Float64Array(bw * bh);
  const area = new Float64Array(bw * bh);
  for (let y = band; y < h - band; y++) {
    const row = ((y / size) | 0) * bw;
    for (let x = band, i = y * w + band; x < w - band; x++, i++) {
      const b = row + ((x / size) | 0);
      area[b]++;
      if (coloured[i]) continue;
      sum[b] += lum[i];
      count[b]++;
    }
  }
  let blocks = new Uint8Array(bw * bh);
  const measured = [];
  for (let b = 0; b < blocks.length; b++) {
    if (!area[b] || count[b] < 0.2 * area[b]) continue;
    blocks[b] = sum[b] / count[b];
    measured.push(blocks[b]);
  }
  measured.sort((a, b) => a - b);
  const paper = Math.max(1, measured.length ? measured[Math.floor(0.95 * (measured.length - 1))] : 255);
  const known = new Uint8Array(bw * bh);
  for (let b = 0; b < blocks.length; b++) known[b] = area[b] && count[b] >= 0.2 * area[b] && blocks[b] >= 0.4 * paper ? 1 : 0;
  fillBlocks(blocks, known, bw, bh, paper);
  blocks = boxBlur(maxFilter(blocks, bw, bh, 2), bw, bh, 2);
  // Never darker than this: below it, it's something dark on the page, not a shadow.
  const floor = Math.max(1, 0.4 * paper);
  const level = new Float32Array(bw * bh);
  for (let b = 0; b < level.length; b++) level[b] = Math.max(floor, blocks[b]);

  // Each pixel's paper level is between the centres of the four nearest blocks.
  const near = (n, count) => {
    const f = clamp((n + 0.5) / size - 0.5, 0, count - 1);
    const lo = Math.floor(f);
    return [lo, Math.min(lo + 1, count - 1), f - lo];
  };
  const [left, right, across] = [new Int32Array(w), new Int32Array(w), new Float32Array(w)];
  for (let x = 0; x < w; x++) [left[x], right[x], across[x]] = near(x, bw);
  const row = new Float32Array(bw);
  const even = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    const [top, bottom, down] = near(y, bh);
    for (let b = 0; b < bw; b++) row[b] = level[top * bw + b] * (1 - down) + level[bottom * bw + b] * down;
    for (let x = 0; x < w; x++, i++) {
      const at = row[left[x]] * (1 - across[x]) + row[right[x]] * across[x];
      even[i] = Math.min(255, (lum[i] * 255) / at + 0.5);
    }
  }
  return { even, paper };
}

/** Give the blocks not known the brightest of the known ones next to them, outward until all are; paper if none is. */
function fillBlocks(blocks, known, bw, bh, paper) {
  let left = known.length - known.reduce((n, k) => n + k, 0);
  if (left === known.length) {
    blocks.fill(paper);
    return;
  }
  while (left) {
    const next = known.slice();
    for (let y = 0, b = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++, b++) {
        if (known[b]) continue;
        let m = -1;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const [nx, ny] = [x + dx, y + dy];
            if (nx >= 0 && ny >= 0 && nx < bw && ny < bh && known[ny * bw + nx]) m = Math.max(m, blocks[ny * bw + nx]);
          }
        }
        if (m >= 0) {
          blocks[b] = m;
          next[b] = 1;
          left--;
        }
      }
    }
    known.set(next);
  }
}

/**
 * Black where a pixel is darker than its surroundings suggest (Sauvola: the local mean,
 * lowered where there's little contrast). The window grows with the picture: about a
 * line of text.
 */
function sauvola(v, w, h, k = 0.3) {
  const r = clamp(Math.round(Math.min(w, h) / 80), 7, 50);
  const black = new Uint8Array(w * h);
  // Sums over the window, kept per column for the rows in it, then slid along each row.
  const colSum = new Float64Array(w);
  const colSq = new Float64Array(w);
  const addRow = (y, sign) => {
    for (let x = 0, i = y * w; x < w; x++, i++) {
      colSum[x] += sign * v[i];
      colSq[x] += sign * v[i] * v[i];
    }
  };
  for (let y = 0; y < Math.min(r, h); y++) addRow(y, 1);
  for (let y = 0; y < h; y++) {
    if (y + r < h) addRow(y + r, 1);
    if (y - r - 1 >= 0) addRow(y - r - 1, -1);
    const rows = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
    let [s, sq] = [0, 0];
    for (let x = 0; x < Math.min(r, w); x++) (s += colSum[x]), (sq += colSq[x]);
    for (let x = 0, i = y * w; x < w; x++, i++) {
      if (x + r < w) (s += colSum[x + r]), (sq += colSq[x + r]);
      if (x - r - 1 >= 0) (s -= colSum[x - r - 1]), (sq -= colSq[x - r - 1]);
      const n = (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1) * rows;
      const mean = s / n;
      const sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
      if (v[i] < mean * (1 + k * (sd / 128 - 1))) black[i] = 1;
    }
  }
  return black;
}

/** Make white the specks of black of at most most pixels, which are noise, not print. */
function despeckle(black, w, h, most) {
  const big = new Uint8Array(w * h); // known to belong to something larger
  const seen = [];
  for (let start = 0; start < black.length; start++) {
    if (!black[start] || big[start]) continue;
    seen.length = 0;
    seen.push(start);
    for (let n = 0; n < seen.length && seen.length <= most; n++) {
      const i = seen[n];
      const x = i % w;
      for (let dy = -w; dy <= w; dy += w) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy + dx;
          if ((dx < 0 && x === 0) || (dx > 0 && x === w - 1) || j < 0 || j >= black.length) continue;
          if (black[j] && !seen.includes(j)) seen.push(j);
        }
      }
    }
    if (seen.length <= most) for (const i of seen) black[i] = 0;
    else for (const i of seen) big[i] = 1;
  }
}

/**
 * Make white what's black only along the edges, no further in than band: the table, or
 * the page's own edge, where the corners were a little off.
 */
function clearEdges(black, w, h, band) {
  const seen = new Uint8Array(w * h);
  const clear = (start) => {
    if (!black[start] || seen[start]) return;
    const region = [start];
    seen[start] = 1;
    let inside = false;
    for (let n = 0; n < region.length; n++) {
      const i = region[n];
      const x = i % w;
      const y = (i - x) / w;
      if (Math.min(x, y, w - 1 - x, h - 1 - y) > band) inside = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < black.length && black[j] && !seen[j]) {
          seen[j] = 1;
          region.push(j);
        }
      }
    }
    if (!inside) for (const i of region) black[i] = 0;
  };
  for (let y = 0; y < h; y++) {
    const all = y <= band || y >= h - 1 - band;
    for (let x = 0; x < w; x++) {
      if (!all && x > band && x < w - 1 - band) x = w - 1 - band; // past the middle of the row
      clear(y * w + x);
    }
  }
}

// ---- Into a PDF ----

/**
 * Put a black-and-white picture (see scanLook) in a PDF as an image of 1 bit a pixel, which
 * pdf-lib can't make: a PDFImage to draw with page.drawImage, like those of embedJpg and
 * embedPng. Pixels lighter than middle gray are white. The picture can be any source (a
 * canvas, or an <img> or ImageBitmap of the scan kept as a PNG).
 */
export async function bilevelImageStream(doc, source) {
  const { data, width, height } = pixelsOf(source, 1);
  // Each row from its first pixel in the highest bit, ending on a whole byte; 1 is white.
  const stride = Math.ceil(width / 8);
  const bits = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++, i += 4) if (data[i] >= 128) bits[row + (x >> 3)] |= 0x80 >> (x & 7);
    if (width & 7) bits[row + stride - 1] |= 0xff >> (width & 7); // the padding, white
  }
  // Rows as they are, or each as what changes from the one above (PNG's "Up"): whichever is smaller.
  const up = new Uint8Array((stride + 1) * height);
  for (let y = 0, at = 0; y < height; y++) {
    up[at++] = 2;
    for (let x = 0, i = y * stride; x < stride; x++, i++) up[at++] = bits[i] - (y ? bits[i - stride] : 0);
  }
  const [plain, rows] = await Promise.all([deflate(bits), deflate(up)]);
  const image = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'FlateDecode' };
  if (rows.length < plain.length) image.DecodeParms = { Predictor: 15, Colors: 1, BitsPerComponent: 1, Columns: width };
  const ref = doc.context.register(PDFRawStream.of(doc.context.obj(image), rows.length < plain.length ? rows : plain));
  // pdf-lib makes PDFImages only of its own JPEG and PNG embedders, and page.drawImage
  // takes nothing else. This one is in the PDF already: there's nothing left to embed.
  return Object.assign(Object.create(PDFImage.prototype), { ref, doc, width, height, embedder: undefined });
}

const deflate = async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

// ---- Pixels ----

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function makeCanvas(w, h) {
  if (typeof document === 'undefined') return new OffscreenCanvas(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function sizeOf(source) {
  return [source.naturalWidth || source.width || 0, source.naturalHeight || source.height || 0];
}

/** A source's pixels on white, at scale times its size: an ImageData. */
function pixelsOf(source, scale) {
  const [w, h] = sizeOf(source);
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  if (source instanceof ImageData) {
    const copy = makeCanvas(w, h);
    copy.getContext('2d').putImageData(source, 0, 0);
    source = copy;
  }
  const canvas = makeCanvas(cw, ch);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch);
  canvas.width = canvas.height = 0;
  return data;
}

/** A box blur of radius r, as many times as passes: from 8-bit values to new ones. */
function boxBlur(v, w, h, r, passes = 1) {
  let a = v;
  for (let p = 0; p < passes; p++) a = slide(slide(a, w, h, r, 1, (s, n) => s / n), w, h, r, w, (s, n) => s / n);
  return a;
}

/** The brightest within r in both directions (a square window). */
function maxFilter(v, w, h, r) {
  const pass = (src, step) => {
    const out = new Uint8Array(w * h);
    const [len, lines, across] = step === 1 ? [w, h, w] : [h, w, 1];
    for (let l = 0; l < lines; l++) {
      const base = l * across;
      for (let k = 0; k < len; k++) {
        let m = 0;
        for (let t = Math.max(0, k - r); t <= Math.min(len - 1, k + r); t++) m = Math.max(m, src[base + t * step]);
        out[base + k * step] = m;
      }
    }
    return out;
  };
  return pass(pass(v, 1), w);
}

/** A running window of radius r along rows (step 1) or columns (step w), reduced by f(sum, count). */
function slide(v, w, h, r, step, f) {
  const out = new Uint8Array(w * h);
  const [len, lines, across] = step === 1 ? [w, h, w] : [h, w, 1];
  for (let l = 0; l < lines; l++) {
    const base = l * across;
    let s = 0;
    for (let t = 0; t < Math.min(r, len); t++) s += v[base + t * step];
    for (let k = 0; k < len; k++) {
      if (k + r < len) s += v[base + (k + r) * step];
      if (k - r - 1 >= 0) s -= v[base + (k - r - 1) * step];
      out[base + k * step] = f(s, Math.min(len - 1, k + r) - Math.max(0, k - r) + 1);
    }
  }
  return out;
}
