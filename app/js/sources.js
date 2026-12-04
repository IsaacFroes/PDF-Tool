// Turning dropped or picked files into sources and pages.

import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import { openPdf } from './pdfjs.js';
import { signatureInfo } from './sign.js';
import { addSource, makePdfPage, makeImagePage } from './store.js';
import { openSignatures } from './signatures.js';
import { confirmDialog, promptDialog, toast } from './ui.js';
import { t } from './i18n.js';
import { canvasToBlob } from './util.js';

const IMAGE_EXT = /\.(jpe?g|jfif|png|gif|webp|bmp|avif|svg|ico)$/i;

export function fileKind(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  return null;
}

/**
 * Load files in the given order and return their new pages. Problems with one
 * file are reported through onError and don't stop the others.
 */
export async function loadFiles(files, { imageLayout, onProgress, onError }) {
  const pages = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress?.(i / files.length, t('Opening {name}…', { name: file.name }));
    try {
      const kind = fileKind(file);
      if (kind === 'pdf') pages.push(...(await loadPdf(file)));
      else if (kind === 'image') pages.push(await loadImage(file, imageLayout));
      else throw new Error(t('Unsupported file type. Use PDF, JPG, PNG, WEBP, GIF or BMP files.'));
    } catch (err) {
      if (err?.name !== 'AbortError') onError?.(file, err);
    }
  }
  onProgress?.(1);
  return pages;
}

// ---- PDFs ----

async function loadPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());

  // pdf-lib does the editing; it can't read encrypted files, which pdf.js can.
  let lib = null;
  let libError = null;
  try {
    lib = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    libError = err;
  }

  const pdf = await openPdf(bytes, (retry) =>
    promptDialog({
      title: t('Password required'),
      message: retry
        ? t('That password didn’t work for “{name}”. Try again.', { name: file.name })
        : t('“{name}” is protected. Enter its password to open it.', { name: file.name }),
      okText: t('Open'),
      input: { type: 'password', placeholder: t('Password') },
    }),
  );

  // Without pdf-lib the pages can't be copied as they are, but they can be
  // rendered by pdf.js and added as images.
  if (!lib) {
    const encrypted = /encrypt/i.test(String(libError?.message));
    const ok = await confirmDialog({
      title: encrypted ? t('Protected PDF') : t('PDF needs conversion'),
      message:
        (encrypted
          ? t('“{name}” is encrypted, so its pages can’t be copied as they are.', { name: file.name })
          : t('“{name}” uses a structure this tool can’t edit directly.', { name: file.name })) +
        '\n\n' +
        t('You can still add it: each page will be converted to a high-resolution image. It will look the same, but its text won’t be selectable or searchable.'),
      okText: t('Add as images'),
    });
    if (!ok) {
      pdf.destroy();
      throw new DOMException('Cancelled', 'AbortError');
    }
  }

  const signatures = lib ? signatureInfo(lib) : { count: 0, timestamps: 0, locked: false, certified: 0 };

  // The file itself is kept to sign it or save it as it is, which keeps its signatures.
  const source = addSource({ kind: 'pdf', name: file.name, file, pdf, lib, raster: !lib, pageCount: pdf.numPages, signatures });
  const check = { label: t('Check'), run: () => openSignatures(source) };
  if (signatures.count === 1) {
    toast(t('“{name}” is digitally signed. To keep its signature, sign or save it with all its pages unchanged.', { name: file.name }), { timeout: 12000, action: check });
  } else if (signatures.count > 1) {
    toast(
      t('“{name}” has {n} digital signatures. To keep them, sign or save it with all its pages unchanged.', { name: file.name, n: signatures.count }),
      { timeout: 12000, action: check },
    );
  }
  const pages = [];
  for (let i = 0; i < pdf.numPages; i++) {
    const page = await pdf.getPage(i + 1);
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push(makePdfPage(source, i, width, height));
  }
  return pages;
}

// ---- Images ----

async function loadImage(file, layout) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const img = await decodeImage(file);
  const mime = sniffImageType(bytes);
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height) throw new Error(t('This image has no size, so it can’t be added.'));

  // JPEGs and PNGs go into the PDF untouched. JPEGs with an EXIF rotation and
  // other formats are redrawn first so they look the way the browser shows them.
  let embed;
  if (mime === 'jpg' && jpegOrientation(bytes) <= 1) embed = { bytes, format: 'jpg' };
  else if (mime === 'png') embed = { bytes, format: 'png' };
  else embed = await reencode(img, /\.svg$/i.test(file.name) || file.type === 'image/svg+xml');

  const source = addSource({ kind: 'image', name: file.name, img, width, height, embed });
  return makeImagePage(source, layout);
}

function decodeImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(t('This image can’t be read. Its format may not be supported by your browser.')));
    };
    img.src = url;
  });
}

function sniffImageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  return 'other';
}

/** EXIF orientation of a JPEG (1 = upright), or 0 when there is none. */
function jpegOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return 0;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) return 0; // image data starts; no more metadata
    const length = view.getUint16(offset + 2);
    const isExif = marker === 0xe1 && offset + 10 <= view.byteLength && view.getUint32(offset + 4) === 0x45786966; // "Exif"
    if (isExif) {
      const tiff = offset + 10;
      if (tiff + 8 > view.byteLength) return 0;
      const little = view.getUint16(tiff) === 0x4949;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > view.byteLength) return 0;
      const count = view.getUint16(ifd, little);
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > view.byteLength) return 0;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 0;
    }
    offset += 2 + length;
  }
  return 0;
}

/** Redraw an image to JPEG (opaque) or PNG (has transparency) for embedding. */
async function reencode(img, isVector) {
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (isVector) {
    // Vector images have no fixed resolution; rasterise them sharply.
    const k = Math.max(1, 2400 / Math.max(w, h));
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const opaque = isOpaque(canvas);
  const blob = await canvasToBlob(canvas, opaque ? 'image/jpeg' : 'image/png', 0.92);
  canvas.width = canvas.height = 0;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), format: opaque ? 'jpg' : 'png' };
}

function isOpaque(canvas) {
  // Checking a downscaled copy keeps this fast for large photos.
  const k = Math.min(1, 256 / Math.max(canvas.width, canvas.height));
  const probe = document.createElement('canvas');
  probe.width = Math.max(1, Math.round(canvas.width * k));
  probe.height = Math.max(1, Math.round(canvas.height * k));
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
  const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return false;
  return true;
}
