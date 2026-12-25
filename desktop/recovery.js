// Unsaved work, kept to be offered again when PDF Tool closed without warning: it crashed,
// was ended from the Task Manager, or the computer shut down or lost power.
//
// Soon after each change, a window's page sends its page list (see app/js/recovery.js),
// which is written to a file of that window's own, in Recovery in PDF Tool's folder of
// settings. What's in it: where each file is on disk, its name, size and when it was last
// changed, and the edits made to its pages (their order, turns, what was erased, what was
// filled in, what was written on them, pictures such as signatures included). Never the
// files themselves, nor any password. The file is deleted when the
// window closes normally (saved or not: closing was the person's choice) and when nothing in
// it is left unsaved. A file left over, when PDF Tool starts, is offered to the first window.
//
// The page never gets to name a file to read: it gets tokens for the files picked, dropped
// or opened with PDF Tool, and this file keeps where they are.

'use strict';

const { app, ipcMain } = require('electron');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const MAX_SIZE = 32 * 1024 * 1024; // a page list longer than this, as text, isn't kept
const KINDS = new Set(['pdf', 'image', 'document']);
const FILE = /^([0-9a-f-]{36})\.json$/;
const RELOAD_AFTER = 20 * 1000; // a page that stops sooner than this after loading isn't loaded again by itself
// The kinds of file PDF Tool opens (see fileKind in app/js/sources.js): no token is given for
// any other, so not even a page that misbehaves can have another file read back to it.
const OPENS = /\.(pdf|jpe?g|jfif|png|apng|gif|webp|bmp|avif|heic|heif|hif|svg|ico|tiff?|docx|docm|dotx|doc|dot|odt|rtf)$/i;

class Recovery {
  #folder;
  #openWindow;
  #tokens = new Map(); // token -> { path, size, lastModified } of a file a window opened
  #windows = new Map(); // by web contents id: { id, file, loadedAt, served: Set }
  #orphans = new Map(); // by id: { id, file, owner (web contents id, or null), ask }
  #served = new Map(); // token in a URL -> the path to send, for a page getting its work back
  #ending = false;

  /** openWindow(): opens a window and returns it, to get the work of another window back in. */
  constructor({ openWindow }) {
    this.#folder = path.join(app.getPath('userData'), 'Recovery');
    this.#openWindow = openWindow;
  }

  /** Find what was left by windows that didn't close normally, and listen to the pages. Once, at start. */
  start(isOurs) {
    let names = [];
    try {
      names = fs.readdirSync(this.#folder);
    } catch {
      /* none yet */
    }
    for (const name of names) {
      const file = path.join(this.#folder, name);
      const id = FILE.exec(name)?.[1];
      if (id) this.#orphans.set(id, { id, file, owner: null, ask: true });
      else if (name.endsWith('.tmp')) remove(file); // a write that didn't finish
    }

    const on = (channel, run) => ipcMain.on(channel, (event, ...args) => isOurs(event) && run(event.sender, ...args));
    const handle = (channel, run, none) => ipcMain.handle(channel, (event, ...args) => (isOurs(event) ? run(event.sender, ...args) : none));
    handle('file-token', (sender, file) => (typeof file === 'string' && file ? this.token(file) : null), null);
    on('recovery-save', (sender, snapshot) => this.#save(sender, snapshot));
    on('recovery-clear', (sender) => this.#clear(sender));
    handle('recovery-pending', (sender) => this.#pending(sender), []);
    handle('recovery-take', (sender, id) => this.#take(sender, id), null);
    on('recovery-discard', (sender, id) => this.#discard(sender, id));
    on('recovery-window', (sender, id) => this.#elsewhere(sender, id));
  }

  /**
   * A token for a file a window opened, to find it again (or null if it isn't one): its
   * size and when it was changed are noted now, as they are when it's opened.
   */
  token(file) {
    if (typeof file !== 'string' || !OPENS.test(file)) return null;
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    const token = randomUUID();
    this.#tokens.set(token, { path: path.resolve(file), size: stat.size, lastModified: stat.mtimeMs });
    return token;
  }

  /** The file to send for a URL made by take(), or undefined. */
  served(token) {
    return this.#served.get(token);
  }

  /** Follow a new window: its file, and what happens to it when the window closes or its page stops. */
  attach(win) {
    const contents = win.webContents;
    const { id } = contents;
    const own = this.#newFile();
    this.#windows.set(id, { ...own, loadedAt: 0, served: new Set() });
    contents.on('did-finish-load', () => (this.#windows.get(id).loadedAt = Date.now()));
    contents.on('render-process-gone', (event, { reason }) => {
      if (reason !== 'clean-exit') this.#stopped(contents);
    });
    win.on('session-end', () => (this.#ending = true)); // Windows is shutting down: what's unsaved stays
    win.on('closed', () => this.#closed(id));
  }

  /** The window's page stopped (it crashed, or ran out of memory): what it had is offered again when it's loaded again. */
  #stopped(contents) {
    const w = this.#windows.get(contents.id);
    if (!w) return;
    if (fs.existsSync(w.file)) this.#orphans.set(w.id, { id: w.id, file: w.file, owner: contents.id, ask: true });
    Object.assign(w, this.#newFile());
    // Not again and again, if it stops as soon as it starts.
    if (Date.now() - w.loadedAt > RELOAD_AFTER && !contents.isDestroyed()) contents.reload();
  }

  #closed(contentsId) {
    const w = this.#windows.get(contentsId);
    this.#windows.delete(contentsId);
    if (!w) return;
    for (const token of w.served) this.#served.delete(token);
    // At once: PDF Tool may be about to end.
    if (!this.#ending) remove(w.file);
    for (const orphan of this.#orphans.values()) if (orphan.owner === contentsId) orphan.owner = null;
  }

  #newFile() {
    const id = randomUUID();
    return { id, file: path.join(this.#folder, `${id}.json`) };
  }

  // ---- What the page asks ----

  /** Keep a window's page list: { sources: [{ token, name, kind }], pages: [...] } (see app/js/recovery.js). */
  #save(sender, snapshot) {
    const w = this.#windows.get(sender.id);
    if (!w || !Array.isArray(snapshot?.sources) || !Array.isArray(snapshot?.pages)) return;
    const sources = snapshot.sources.map((s) => {
      const known = typeof s?.token === 'string' ? this.#tokens.get(s.token) : null;
      return {
        name: String(s?.name ?? ''),
        kind: KINDS.has(s?.kind) ? s.kind : null,
        path: known?.path ?? null, // null: not a file on this computer (dropped from a browser…)
        size: known?.size ?? null,
        lastModified: known?.lastModified ?? null,
      };
    });
    const text = JSON.stringify({ version: VERSION, savedAt: Date.now(), sources, pages: snapshot.pages });
    if (text.length > MAX_SIZE) return console.error('Too much to keep for recovery:', text.length);
    try {
      fs.mkdirSync(this.#folder, { recursive: true });
      writeWhole(w.file, text);
    } catch (err) {
      console.error(err); // the next change tries again
    }
  }

  /** Nothing in the window is left unsaved, or the page is being left (closed, or loaded again). */
  #clear(sender) {
    const w = this.#windows.get(sender.id);
    if (w && !this.#ending) remove(w.file);
  }

  /**
   * What's there to get back, for the page that asks first: the work of windows that didn't
   * close normally, newest first: [{ id, savedAt, ask, names, pages }]. ask is false for one
   * the person already chose to get back, to open in this window.
   */
  #pending(sender) {
    let mine = [...this.#orphans.values()].filter((o) => o.owner === sender.id);
    if (!mine.length) {
      mine = [...this.#orphans.values()].filter((o) => o.owner === null);
      for (const orphan of mine) orphan.owner = sender.id;
    }
    const found = [];
    for (const orphan of mine) {
      const data = this.#read(orphan);
      if (!data) continue;
      const names = [...new Set(data.sources.map((s) => s.name))];
      found.push({ id: orphan.id, savedAt: data.savedAt, ask: orphan.ask, names, pages: data.pages.length });
    }
    return found.sort((a, b) => b.savedAt - a.savedAt);
  }

  /**
   * What's needed to get a window's work back: its page list, with, for each file, whether
   * it's still where it was ('same'), was changed since ('changed'), is gone ('missing') or
   * never had a place ('unknown'), and for those there, a URL to read it at and a new token.
   */
  #take(sender, id) {
    const orphan = this.#orphans.get(id);
    const w = this.#windows.get(sender.id);
    if (!orphan || orphan.owner !== sender.id || !w) return null;
    const data = this.#read(orphan);
    if (!data) return null;
    const sources = data.sources.map((s) => {
      const now = s.path ? fs.statSync(s.path, { throwIfNoEntry: false }) : null;
      const out = { name: s.name, kind: s.kind, folder: s.path ? path.dirname(s.path) : null };
      if (!s.path) return { ...out, status: 'unknown' };
      if (!now?.isFile()) return { ...out, status: 'missing' };
      const served = randomUUID();
      this.#served.set(served, s.path);
      w.served.add(served);
      const same = now.size === s.size && Math.abs(now.mtimeMs - s.lastModified) < 1;
      return { ...out, status: same ? 'same' : 'changed', url: `/__pdftool_recovered/${served}`, modified: now.mtimeMs, token: this.token(s.path) };
    });
    return { id, savedAt: data.savedAt, sources, pages: data.pages };
  }

  /** The work was brought back (and kept again as this window's), or the person didn't want it. */
  #discard(sender, id) {
    const orphan = this.#orphans.get(id);
    if (!orphan || orphan.owner !== sender.id) return;
    this.#orphans.delete(id);
    remove(orphan.file);
  }

  /** Get the work of another window back in a new window, without asking again. */
  #elsewhere(sender, id) {
    const orphan = this.#orphans.get(id);
    if (!orphan || orphan.owner !== sender.id) return;
    orphan.ask = false;
    orphan.owner = this.#openWindow().webContents.id;
  }

  /** A recovery file's contents, or null; one that can't be read is deleted. */
  #read(orphan) {
    try {
      const data = JSON.parse(fs.readFileSync(orphan.file, 'utf8'));
      if (data?.version === VERSION && Array.isArray(data.sources) && Array.isArray(data.pages) && data.pages.length) return data;
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.#orphans.delete(orphan.id);
        return null;
      }
    }
    this.#orphans.delete(orphan.id);
    remove(orphan.file);
    return null;
  }
}

/**
 * Write a file whole or not at all: under another name first, then put in its place. All
 * at once, without waiting: a window that closes meanwhile must not find it half done.
 */
function writeWhole(file, text) {
  const temp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // Antivirus programs hold a file just written for a moment.
  for (let tries = 0; ; tries++) {
    try {
      return fs.renameSync(temp, file);
    } catch (err) {
      if (tries === 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        remove(temp);
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

function remove(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    console.error(err);
  }
}

module.exports = { Recovery };
