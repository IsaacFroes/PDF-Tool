// Turning dropped or picked files into sources and pages.

import { PDFDocument } from '../vendor/pdf-lib.esm.min.js';
import { openPdf } from './pdfjs.js';
import { readProtection, unlock, loadUnlocked } from './crypt.js';
import { DOCUMENT_EXT, documentToPdf } from './documents.js';
import { formInfo } from './forms.js';
import { signatureInfo } from './sign.js';
import { state, addSource, makePdfPage, makeImagePage } from './store.js';
import { fileToken } from './desktop.js';
import { openSignatures } from './signatures.js';
import { decodeHeic, isHeic } from './heic.js';
import { confirmDialog, promptDialog, toast } from './ui.js';
import { t } from './i18n.js';
import { canvasToBlob } from './util.js';

const IMAGE_EXT = /\.(jpe?g|jfif|png|gif|webp|bmp|avif|heic|heif|hif|svg|ico)$/i;

export function fileKind(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type.startsWith('image/') || IMAGE_EXT.test(file.name)) return 'image';
  if (DOCUMENT_EXT.test(file.name)) return 'document';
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
    const kind = fileKind(file);
    // Where it is, to open it again after a crash (see recovery.js): asked now, as it's opened.
    const token = fileToken(file);
    onProgress?.(i / files.length, kind === 'document' ? t('Converting {name} to PDF…', { name: file.name }) : t('Opening {name}…', { name: file.name }));
    try {
      const from = pages.length;
      if (kind === 'pdf') pages.push(...(await loadPdf(file)));
      else if (kind === 'image') pages.push(await loadImage(file, imageLayout));
      else if (kind === 'document') pages.push(...(await loadDocument(file)));
      else throw new Error(t('Unsupported file type. Use PDFs, images (JPG, PNG, HEIC, WEBP, GIF, BMP) or Word documents (DOCX, DOC, ODT, RTF).'));
      const origin = { token: await token, name: file.name, kind };
      for (const page of pages.slice(from)) state.sources.get(page.sourceId).origin ??= origin;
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

  // pdf-lib does the editing. It can't read protected PDFs, so those are
  // decrypted for it once their password is known (see crypt.js).
  let lib = null;
  let libError = null;
  try {
    lib = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    libError = err;
  }
  const encrypted = !lib && /encrypt/i.test(String(libError?.message));
  let protection = encrypted ? await unlockPdf(bytes, file.name) : null;
  if (protection?.crypt) {
    try {
      lib = await loadUnlocked(bytes, protection.crypt);
    } catch (err) {
      console.warn(err);
    }
  }

  // pdf.js shows the pages. It asks for the password itself only for protections crypt.js doesn't know.
  let typed = null;
  const pdf = await openPdf(
    bytes,
    async (retry) => (typed = await promptDialog(passwordPrompt(file.name, retry))),
    protection?.typed || undefined,
  );
  if (!protection && typed !== null) protection = { crypt: null, password: typed };

  // Without pdf-lib the pages can't be copied as they are, but they can be
  // rendered by pdf.js and added as images.
  if (!lib) {
    const restricted = protection && !protection.crypt;
    const ok = await confirmDialog({
      title: encrypted ? t('Protected PDF') : t('PDF needs conversion'),
      message:
        (restricted
          ? t('“{name}” is protected against changes, so its pages can’t be copied as they are.', { name: file.name })
          : encrypted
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
  // protection: { crypt, password } of a protected PDF (see unlockPdf).
  const source = addSource({
    kind: 'pdf', name: file.name, file, pdf, lib, raster: !lib, pageCount: pdf.numPages, signatures,
    form: lib ? formInfo(lib) : null,
    protection: protection && { crypt: protection.crypt, password: protection.password },
  });
  if (protection?.password) {
    toast(t('“{name}” is password-protected. The PDFs you save from it get the same password, unless you change it when saving.', { name: file.name }), { timeout: 10000 });
  }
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

// ---- Word documents ----

/** A Word document's pages, from the PDF it's converted to (see documents.js). */
async function loadDocument(file) {
  const { bytes, exact } = await documentToPdf(file);
  // The PDF stands in for the document, under the document's name.
  const pdf = new File([bytes], file.name, { type: 'application/pdf', lastModified: file.lastModified });
  const pages = await loadPdf(pdf);
  if (!exact) {
    toast(t('“{name}” was converted to PDF by PDF Tool itself. Its layout can differ a little from Word’s: check that its pages look right.', { name: file.name }), { timeout: 12000 });
  }
  return pages;
}

const passwordPrompt = (name, retry) => ({
  title: t('Password required'),
  message: retry ? t('That password didn’t work for “{name}”. Try again.', { name }) : t('“{name}” is protected. Enter its password to open it.', { name }),
  okText: t('Open'),
  input: { type: 'password', placeholder: t('Password') },
});

/**
 * Unlock a protected PDF, asking for its password unless it opens without one.
 * Resolves to { crypt, password, typed }: crypt (see crypt.js) is null when
 * the PDF can't be edited, as its author restricted that and its permissions
 * password wasn't given; password is the one that opens it ('' for none, null
 * when that isn't known: it was opened with its permissions password); typed
 * is what was entered. Resolves to null for protections crypt.js doesn't know.
 */
async function unlockPdf(bytes, name) {
  let p = null;
  try {
    p = await readProtection(bytes);
  } catch {
    /* damaged: pdf.js may still open it */
  }
  if (!p?.supported) return null;
  let typed = '';
  let crypt = await unlock(p, '');
  for (let retry = false; !crypt; retry = true) {
    typed = await promptDialog(passwordPrompt(name, retry));
    if (typed === null) throw new DOMException('Cancelled', 'AbortError');
    crypt = await unlock(p, typed);
  }
  const password = crypt.openPassword;
  for (let retry = false; !crypt.fullAccess; retry = true) {
    const owner = await promptDialog({
      title: t('Protected against changes'),
      message: retry
        ? t('That isn’t the permissions password of “{name}”. Try again.', { name })
        : t('“{name}” can be read, but its author restricted changing or copying it. To edit it, enter its permissions password.', { name }),
      okText: t('Unlock'),
      input: { type: 'password', placeholder: t('Permissions password') },
    });
    if (owner === null) return { crypt: null, password, typed };
    crypt = (await unlock(p, owner)) ?? crypt;
  }
  return { crypt, password, typed };
}

// ---- Images ----

async function loadImage(file, layout) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Chromium can't show HEIC photos: they're decoded here and kept as JPEG.
  if (isHeic(bytes)) return loadHeic(file, bytes, layout);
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

  const source = addSource({ kind: 'image', name: file.name, size: file.size, img, width, height, embed });
  return makeImagePage(source, layout);
}

async function loadHeic(file, bytes, layout) {
  const canvas = await decodeHeic(bytes);
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.92);
  canvas.width = canvas.height = 0;
  const img = await decodeImage(blob);
  const embed = { bytes: new Uint8Array(await blob.arrayBuffer()), format: 'jpg' };
  const source = addSource({ kind: 'image', name: file.name, size: file.size, img, width: img.naturalWidth, height: img.naturalHeight, embed });
  return makeImagePage(source, layout);
}

function decodeImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(t('This image can’t be read. Its format may not be supported.')));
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
