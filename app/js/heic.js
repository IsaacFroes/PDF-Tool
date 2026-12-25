// HEIC and HEIF images: the photos of iPhones and of many other phones and cameras, which
// Chromium can't show. They're told by their bytes, not by their name, and decoded by
// libheif (vendor/libheif, under the LGPL: see vendor/licenses/libheif-LICENSE.txt) in a
// worker (heic-worker.js).

import { t } from './i18n.js';

// Brands of HEIF files whose pictures are HEVC, which is what this libheif decodes. mif1 and
// msf1 are any HEIF, AVIF too, but an AVIF says avif or avis as well (and Chromium shows it).
const BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1', 'mif2']);

/** Whether a file's bytes (at least its first few hundred) are a HEIC or HEIF image, by the brands in its 'ftyp' box. */
export function isHeic(bytes) {
  if (bytes.length < 16) return false;
  const text = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (text(4) !== 'ftyp') return false;
  const size = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  if (size < 16) return false;
  // The main brand, then the compatible ones (after the minor version).
  const brands = [text(8)];
  for (let at = 16; at + 4 <= Math.min(size, bytes.length); at += 4) brands.push(text(at));
  if (brands.includes('avif') || brands.includes('avis')) return false;
  return brands.some((brand) => BRANDS.has(brand));
}

/**
 * Decode a HEIC or HEIF image: a canvas with its pixels, turned the way the file says to
 * show it. Its colours are taken to be sRGB: an iPhone's, which are Display P3, come out a
 * little duller than on the phone. Rejects with a message to show when it can't.
 */
export function decodeHeic(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./heic-worker.js', import.meta.url));
    const fail = (reason) => {
      worker.terminate();
      console.warn('HEIC:', reason);
      reject(new Error(t('This image can’t be read. Its format may not be supported.')));
    };
    worker.onerror = (event) => fail(event.message);
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) return fail(data.error);
      const canvas = document.createElement('canvas');
      canvas.width = data.width;
      canvas.height = data.height;
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.data), data.width, data.height), 0, 0);
      resolve(canvas);
    };
    // A copy goes to the worker, so the bytes given stay usable.
    const copy = Uint8Array.from(bytes);
    worker.postMessage(copy.buffer, [copy.buffer]);
  });
}
