// Documents (.docx, .doc, .odt, .rtf) made into PDFs, to add them as pages.
//
// PDF Tool converts .docx documents itself (see docx-pdf.js), on any computer.
// When it runs as PDF Tool.exe on a Windows computer with Microsoft Word or
// LibreOffice, it has them make the PDF instead, so it looks exactly as the
// document does there; they also convert the older kinds (.doc, .odt, .rtf).

import { callHelper } from './sign.js';
import { docxToPdf } from './docx-pdf.js';
import { t } from './i18n.js';

export const DOCUMENT_EXT = /\.(docx|docm|dotx|doc|dot|odt|rtf)$/i;
const OPEN_XML = /\.(docx|docm|dotx)$/i;

/**
 * The document in file as a PDF: { bytes, exact }, where exact is false when
 * PDF Tool laid it out itself, rather than Word or LibreOffice.
 */
export async function documentToPdf(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  try {
    const { pdf } = await callHelper('convert', { name: file.name, data: toBase64(data) });
    return { bytes: fromBase64(pdf), exact: true };
  } catch (err) {
    // No helper (not PDF Tool.exe, or not Windows), neither Word nor LibreOffice, or a
    // window the helper doesn't know.
    if (!['no-converter', 'unsupported', 'unavailable', 'window'].includes(err.code)) throw err;
  }
  if (!OPEN_XML.test(file.name)) {
    throw new Error(t('PDF Tool can convert .docx documents. Save “{name}” as .docx (in Word or LibreOffice: File › Save As) and add it again.', { name: file.name }));
  }
  return { bytes: await docxToPdf(data), exact: false };
}

// ---- Base64, in pieces (documents can be large) ----

function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(text) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
