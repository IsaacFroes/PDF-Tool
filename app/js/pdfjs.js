// pdf.js setup, shared by loading and rendering.

import { t } from './i18n.js';
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

/** To draw pages with the values set for their form fields (see forms.js), and not only those in the PDF. */
export const WITH_VALUES = pdfjsLib.AnnotationMode.ENABLE_STORAGE;

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const OPTIONS = {
  cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
  isEvalSupported: false,
};

/**
 * Open a PDF for rendering. A protected file opens with password, when it's
 * known; otherwise askPassword(retry) is called, and should resolve to the
 * password, or null to give up (which rejects with AbortError).
 */
export async function openPdf(bytes, askPassword, password = undefined) {
  // pdf.js transfers the buffer to its worker, so give it a copy.
  const task = pdfjsLib.getDocument({ ...OPTIONS, data: bytes.slice(), ...(password ? { password } : {}) });
  let cancelled = false;
  task.onPassword = async (update, reason) => {
    const typed = await askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    if (typed === null) {
      cancelled = true;
      task.destroy();
    } else {
      update(typed);
    }
  };
  try {
    return await task.promise;
  } catch (err) {
    if (cancelled) throw new DOMException('Cancelled', 'AbortError');
    if (err?.name === 'InvalidPDFException') throw new Error(t('This file isn’t a valid PDF, or it is damaged.'));
    throw err;
  }
}
