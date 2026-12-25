// Printing, through the system's own print dialog, on Windows, macOS and Linux: Electron
// has Chromium print a page, and Chromium asks the system. The app's page draws each page
// as a picture, as its preview shows it (see app/js/print.js), and sends them here. They're
// put in a hidden window, each on a sheet of its own size and orientation, and that window
// is printed. Nothing is written to disk: the pictures stay in memory until it's done.

'use strict';

const { BrowserWindow, ipcMain } = require('electron');
const { randomUUID } = require('node:crypto');

const MAX_PAGES = 10000;
const MAX_PICTURE = 128 * 1024 * 1024; // bytes
const MAX_SIDE = 14400; // points: 200 inches, PDF's largest page
const TYPES = new Set(['image/jpeg', 'image/png']);

class Printing {
  #origin;
  #jobs = new Map(); // by id: { id, owner (web contents id), pages: [{ bytes, type, width, height }] }

  /** origin: where the app is served from, such as app://pdftool. */
  constructor(origin) {
    this.#origin = origin;
  }

  /** Listen to the pages. isOurs(event): whether a message comes from the app's own page. */
  start(isOurs) {
    ipcMain.handle('print-begin', (event) => (isOurs(event) ? this.#begin(event.sender) : null));
    ipcMain.handle('print-page', (event, id, page) => isOurs(event) && this.#add(event.sender, id, page));
    ipcMain.handle('print-run', (event, id) => (isOurs(event) ? this.#run(event.sender, id) : { printed: false, error: 'not allowed' }));
    ipcMain.on('print-cancel', (event, id) => isOurs(event) && this.#drop(event.sender, id));
  }

  /**
   * What the print window asks for: its page, at /__pdftool_print/<job>/, and the
   * pictures, at /__pdftool_print/<job>/<n>. parts: the path after /__pdftool_print/.
   */
  answer([id, what]) {
    const job = this.#jobs.get(id);
    if (!job?.printing) return new Response(null, { status: 404 });
    if (!what) {
      return new Response(sheets(job.pages), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; img-src app:; style-src 'unsafe-inline'",
        },
      });
    }
    const page = job.pages[Number(what)];
    if (!page || !/^\d+$/.test(what)) return new Response(null, { status: 404 });
    return new Response(page.bytes, { headers: { 'Content-Type': page.type, 'Content-Length': String(page.bytes.length) } });
  }

  #begin(sender) {
    const id = randomUUID();
    this.#jobs.set(id, { id, owner: sender.id, pages: [], printing: false });
    sender.once('destroyed', () => this.#jobs.delete(id));
    return id;
  }

  /** page: { bytes, type, width, height }, width and height in points, as the page is shown. */
  #add(sender, id, page) {
    const job = this.#jobs.get(id);
    const { bytes, type, width, height } = page ?? {};
    const size = (n) => Number.isFinite(n) && n > 0 && n <= MAX_SIDE;
    if (!job || job.owner !== sender.id || job.printing || job.pages.length >= MAX_PAGES) return false;
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_PICTURE || !TYPES.has(type) || !size(width) || !size(height)) return false;
    job.pages.push({ bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), type, width, height });
    return true;
  }

  #drop(sender, id) {
    if (this.#jobs.get(id)?.owner === sender.id) this.#jobs.delete(id);
  }

  /** Print a job's pages. Resolves to { printed, error }: error is null when the person cancelled. */
  async #run(sender, id) {
    const job = this.#jobs.get(id);
    if (!job || job.owner !== sender.id || job.printing || !job.pages.length) return { printed: false, error: 'nothing to print' };
    let win = null;
    try {
      win = await this.prepare(job, BrowserWindow.fromWebContents(sender));
      return await this.deliver(win.webContents);
    } catch (err) {
      console.error(err);
      return { printed: false, error: err.message };
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
      this.#jobs.delete(id);
    }
  }

  /**
   * A hidden window with the job's pages in it, loaded (pictures and all), ready to print.
   * It belongs to the app's window, so it never outlives it nor shows on its own, and it
   * runs nothing: no scripts, no access to anything but its pictures.
   */
  async prepare(job, parent) {
    job.printing = true;
    const win = new BrowserWindow({
      show: false,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      width: 800,
      height: 600,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false },
    });
    const contents = win.webContents;
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await win.loadURL(`${this.#origin}/__pdftool_print/${job.id}/`); // resolves once its pictures are loaded
    return win;
  }

  /**
   * Show the system's print dialog for a prepared window, and print if the person says so.
   * Resolves to { printed, error } (error: null if the person cancelled).
   */
  deliver(contents) {
    return new Promise((resolve) => {
      contents.print({ silent: false, printBackground: true, margins: { marginType: 'none' } }, (printed, reason) => {
        resolve({ printed, error: printed || /cancel/i.test(reason ?? '') ? null : reason || 'Print job failed' });
      });
    });
  }
}

/**
 * The page to print: one sheet for each picture, of its size and orientation. Each size
 * is a named page (CSS @page), as pages can differ. Where the printer's paper is another
 * size, Chromium scales each sheet to fit it; the picture fills its sheet in any case.
 */
function sheets(pages) {
  const sizes = new Map(); // "w h" in points -> name
  const pt = (n) => `${Math.round(n * 1000) / 1000}pt`;
  const body = pages.map((page, n) => {
    const key = `${pt(page.width)} ${pt(page.height)}`;
    if (!sizes.has(key)) sizes.set(key, `s${sizes.size}`);
    return `<div class="sheet ${sizes.get(key)}"><img src="${n}" alt=""></div>`;
  });
  const css = [...sizes].map(([key, name]) => {
    const [width, height] = key.split(' ');
    return `@page ${name} { size: ${key}; margin: 0; }\n.${name} { page: ${name}; width: ${width}; height: ${height}; }`;
  });
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>PDF Tool</title><style>
@page { margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.sheet { position: relative; overflow: hidden; break-inside: avoid; break-after: page; }
.sheet:last-child { break-after: auto; }
.sheet img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
${css.join('\n')}
</style></head><body>
${body.join('\n')}
</body></html>`;
}

module.exports = { Printing };
