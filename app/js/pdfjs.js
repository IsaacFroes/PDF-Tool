// pdf.js setup, shared by loading and rendering.

import { t } from './i18n.js';
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

/** To draw pages with the values set for their form fields (see forms.js), and not only those in the PDF. */
export const WITH_VALUES = pdfjsLib.AnnotationMode.ENABLE_STORAGE;

/**
 * Draw only some annotations of a page, by their names, over what's already on a canvas.
 * pdf.js can't, so it's given just their part of the list of what it does to draw the
 * page. It keeps those lists in page._intentStates, which isn't in its documentation:
 * see that it's still so when updating it. render(options) is to start page.render().
 */
export async function drawAnnotations(page, names, render) {
  const canvas = document.createElement('canvas');
  const viewport = page.getViewport({ scale: 0.1 });
  [canvas.width, canvas.height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)];
  for (let tries = 0; tries < 5; tries++) {
    // Drawn whole, in small, to have the list, and the fonts and images it needs.
    await render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const states = page._intentStates;
    const lists = new Map([...states.values()].map((state) => [state, state.operatorList]));
    for (const [state, list] of lists) if (list?.lastChunk) state.operatorList = onlyAnnotations(list, names);
    const count = states.size;
    let task;
    try {
      task = render({ background: 'rgba(0, 0, 0, 0)' });
    } finally {
      for (const [state, list] of lists) state.operatorList = list;
    }
    if (states.size === count) return task.promise;
    // The list was dropped meanwhile, so this one would draw the whole page: again.
    task.promise.catch(() => {});
    task.cancel();
  }
  throw new Error('pdf.js has no list of what it draws');
}

function onlyAnnotations({ fnArray, argsArray }, names) {
  const { OPS } = pdfjsLib;
  const only = { fnArray: [], argsArray: [], lastChunk: true, separateAnnots: null };
  fnArray.forEach((fn, i) => {
    if (fn !== OPS.beginAnnotation || !names.includes(argsArray[i][0])) return;
    const end = fnArray.indexOf(OPS.endAnnotation, i);
    // Between the marks of the layer it's on, if any, as it can be a hidden one.
    const layer = fnArray[i - 1] === OPS.beginMarkedContentProps && fnArray[end + 1] === OPS.endMarkedContent ? 1 : 0;
    only.fnArray.push(...fnArray.slice(i - layer, end + 1 + layer));
    only.argsArray.push(...argsArray.slice(i - layer, end + 1 + layer));
  });
  return only;
}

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
