// Printing, through the system's own print dialog (see desktop/print.js). Each page is drawn
// as a picture, as the preview shows it (what's filled in, what's erased, turned as it is),
// and sent to the program around the page, which prints each on a sheet of its own size.
// Run in a browser (server.py), there's none of this.

import { renderPage } from './render.js';
import { visualSize } from './geometry.js';
import { t } from './i18n.js';
import { canvasToBlob } from './util.js';

const bridge = window.pdftoolDesktop?.print;
const DPI = 300; // a printer's own resolution, for most
const QUALITY = 0.92; // JPEG

/** Whether pages can be printed: in PDF Tool's own window, not in a browser. */
export const canPrint = Boolean(bridge);

/**
 * Print pages (from store.js), in order: draw them, then show the system's print dialog.
 * Resolves to true once they're sent to the printer, or false if the person cancelled;
 * rejects if printing failed. onProgress(fraction) while they're drawn.
 */
export async function printPages(pages, onProgress = () => {}) {
  return sendToPrinter(await preparePrinting(pages, onProgress));
}

/** Draw pages and hand them over, in order, for sendToPrinter: resolves to the job. onProgress(fraction). */
export async function preparePrinting(pages, onProgress = () => {}) {
  const job = await bridge.begin();
  if (!job) throw new Error(t('PDF Tool can’t print from here.'));
  try {
    for (let i = 0; i < pages.length; i++) {
      onProgress(i / pages.length);
      const page = pages[i];
      const canvas = await renderPage(page, { scale: DPI / 72, rotation: page.rotation });
      const blob = await canvasToBlob(canvas, 'image/jpeg', QUALITY);
      canvas.width = canvas.height = 0;
      const [width, height] = visualSize(page); // points, as it's shown
      const added = await bridge.addPage(job, { bytes: new Uint8Array(await blob.arrayBuffer()), type: 'image/jpeg', width, height });
      if (!added) throw new Error(t('Page {n} can’t be printed.', { n: i + 1 }));
    }
    onProgress(1);
  } catch (err) {
    bridge.cancel(job);
    throw err;
  }
  return job;
}

/** Show the system's print dialog for a job: true once it's sent to the printer, false if the person cancelled. */
export async function sendToPrinter(job) {
  const { printed, error } = await bridge.run(job);
  if (error) throw new Error(reasonText(error));
  return printed;
}

/** Why printing failed, in the person's language when it's one of Chromium's own reasons (in English). */
function reasonText(error) {
  if (/invalid printer settings/i.test(error)) return t('the printer’s settings can’t be used');
  if (/^print job failed$/i.test(error)) return t('the printer didn’t take the job');
  return error;
}
