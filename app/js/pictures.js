// The picture of an image page: its image file's, or, once the photo is straightened and
// cleaned up (photo-dialog.js), what's made of it. That's kept on the page as plain data,
//   page.photo = { corners, look, shape, width, height }
// corners: where the page's corners are in the image, as photo.js has them; look: 'color',
// 'gray' or 'bw' (black and white, as a scanner makes it); shape: a key of SHAPES; width,
// height: the size of the picture made, in pixels. The picture is made again from the image
// whenever it's needed (and kept for a while), so the image file stays as it was.

import { state } from './store.js';
import { scanLook, warp } from './photo.js';
import { canvasToBlob } from './util.js';

/** Pixels, at most, on the longer side of the picture: an A4 page at 300 dots per inch. */
export const PHOTO_SIDE = 3508;
/** The shapes a page can be straightened to (width / height); auto: the one it seems to have. */
export const SHAPES = { auto: null, a4: 1 / Math.SQRT2, letter: 8.5 / 11, card: 85.6 / 53.98 };

/** The shape (width / height) a photo is straightened to: its shape's, the way the page lies in the photo; undefined: the one it seems to have. */
function aspectOf(photo) {
  const shape = SHAPES[photo.shape];
  if (!shape) return undefined;
  const [p0, p1, p2, p3] = photo.corners;
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const wide = Math.max(d(p0, p1), d(p3, p2)) >= Math.max(d(p0, p3), d(p1, p2));
  return wide === shape >= 1 ? shape : 1 / shape;
}

/** The size of an image page's picture: { width, height }, in pixels. */
export function pictureSize(page) {
  if (page.photo) return { width: page.photo.width, height: page.photo.height };
  const { width, height } = state.sources.get(page.sourceId);
  return { width, height };
}

/** A name for what's made of an image page's photo, or null if it's the image's own. */
export const photoKey = (page) => (page.photo ? `${page.sourceId}:${JSON.stringify(page.photo)}` : null);

const made = new Map(); // photoKey -> Promise of a picture, the last ones used
const KEPT = 4;

/**
 * The picture of an image page: { img, width, height, embed: { bytes, format } }, format
 * being 'jpg', 'png' or 'bilevel' (a PNG of black and white, put in a PDF at 1 bit a pixel).
 */
export function pictureOf(page) {
  const source = state.sources.get(page.sourceId);
  if (!page.photo) return Promise.resolve(source);
  const key = photoKey(page);
  const promise = made.get(key) ?? makePicture(source, page.photo);
  keep(key, promise);
  return promise;
}

/** Keep a picture made for a page with this photo, so it isn't made again. */
export function keepPicture(page, picture) {
  keep(photoKey(page), Promise.resolve(picture));
}

function keep(key, promise) {
  made.delete(key);
  made.set(key, promise);
  promise.catch(() => made.get(key) === promise && made.delete(key));
  while (made.size > KEPT) made.delete(made.keys().next().value);
}

/** A photo straightened to its shape, in its look, on a new canvas. maxSide: smaller, for a quick look at it. */
export function photoCanvas(source, photo, maxSide = PHOTO_SIDE) {
  const canvas = warp(source.img, photo.corners, { aspect: aspectOf(photo), maxSide });
  if (photo.look !== 'gray' && photo.look !== 'bw') return canvas;
  const looked = scanLook(canvas, { gray: photo.look === 'gray' });
  canvas.width = canvas.height = 0;
  return looked;
}

/** Make the picture of a photo (see pictureOf). */
export async function makePicture(source, photo) {
  const canvas = photoCanvas(source, photo);
  const bw = photo.look === 'bw';
  const blob = await canvasToBlob(canvas, bw ? 'image/png' : 'image/jpeg', 0.9);
  const { width, height } = canvas;
  canvas.width = canvas.height = 0;
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  try {
    await img.decode();
  } finally {
    URL.revokeObjectURL(img.src);
  }
  return { img, width, height, embed: { bytes: new Uint8Array(await blob.arrayBuffer()), format: bw ? 'bilevel' : 'jpg' } };
}
