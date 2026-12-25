// Getting unsaved work back after PDF Tool closed without warning: it crashed, was ended
// from the Task Manager, or the computer shut down.
//
// Soon after each change, while something is unsaved, the page list goes to the program
// around the page (desktop/recovery.js), which keeps it in a file of this window's own:
// where each file is on disk, and what was done to its pages: their order and turns, what
// was erased, what was filled in, and what was written on them, pictures (signatures…)
// included. Not the files themselves, and never a password, nor what's typed in a form's
// password fields. The file is deleted when the window is closed or loaded again, or when
// everything was saved. If it's still there when PDF Tool starts, PDF Tool offers to open
// the files again, from where they were, and do to their pages what had been done. Run in
// a browser (server.py), there's none of this.

import { state, subscribe, makeImagePage, makeBlankPage, copyPage } from './store.js';
import { insertPages } from './actions.js';
import { pageFields } from './forms.js';
import { skipWarning } from './guard.js';
import { fetchFile } from './desktop.js';
import { confirmDialog, toast, withBusy } from './ui.js';
import { t, tn, formatDateTime } from './i18n.js';
import { normAngle } from './util.js';
import { imageLayout } from './geometry.js';
import { isConvex } from './photo.js';
import { SHAPES } from './pictures.js';

const bridge = window.pdftoolDesktop?.recovery;
const QUIET = 800; // ms without another change before the page list is kept
const LONGEST = 4000; // ms of changes one after another before it's kept all the same
// What a page is made of, which restoring makes again rather than takes as it was.
const OWN = ['id', 'sourceId', 'source', 'type', 'index', 'layout', 'w', 'h'];

/**
 * A window's page list as plain data, to make it again later: { sources, pages }.
 *   sources: [{ token, name, kind }]: the files the pages come from, by the token the
 *     program around the page gave for each (see sources.js); kind: how it's opened
 *     ('pdf', 'image' or 'document', which is converted to PDF again).
 *   pages: the pages in order, as in store.js, each with source: its file's place in
 *     sources (null for a blank page) instead of sourceId, and no id. Values typed in a
 *     form's password fields are left out.
 */
export async function snapshot({ pages, sources }) {
  const used = new Map(); // source id -> its place in the list
  const list = [];
  const out = [];
  for (const page of pages) {
    const { id, sourceId, ...rest } = page;
    let source = null;
    if (sourceId) {
      if (!used.has(sourceId)) {
        const { origin } = sources.get(sourceId);
        used.set(sourceId, list.length);
        list.push({ token: origin?.token ?? null, name: origin?.name ?? sources.get(sourceId).name, kind: origin?.kind ?? null });
      }
      source = used.get(sourceId);
    }
    if (rest.values) rest.values = await withoutSecrets(sources.get(sourceId), page);
    if (!rest.values) delete rest.values;
    out.push({ source, ...rest });
  }
  return { sources: list, pages: out };
}

/** What's filled in on a page, but not in its password fields; null if that leaves nothing. */
async function withoutSecrets(source, page) {
  const values = { ...page.values };
  try {
    for (const field of await pageFields(source, page.index)) if (field.secret) delete values[field.id];
  } catch {
    return null; // which fields are secret can't be told: none of it is kept
  }
  return Object.keys(values).length ? values : null;
}

// ---- Keeping it ----

let timer = 0;
let since = 0; // when the changes not yet kept began
let kept = ''; // what was sent last time ('' for nothing)
let seen = null; // the page list and whether it's unsaved, last time it was looked at
let leaving = false;
let keeping = Promise.resolve(); // one at a time, so an older page list never comes after a newer one

/** Keep this window's page list from now on, soon after each change. */
export function keepWork() {
  if (!bridge) return;
  subscribe(() => {
    // Only the pages, and whether they're saved, matter; a new selection changes neither.
    if (seen && seen.pages === state.pages && seen.dirty === state.dirty) return;
    seen = { pages: state.pages, dirty: state.dirty };
    since ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(keepNow, Math.max(0, Math.min(QUIET, since + LONGEST - Date.now())));
  });
  // Closed or loaded again: the person was asked first, if there was anything unsaved.
  window.addEventListener('pagehide', () => {
    leaving = true;
    clearTimeout(timer);
    bridge.clear();
  });
}

/** Send the page list now, or say there's nothing to keep. */
function keepNow() {
  clearTimeout(timer);
  since = 0;
  keeping = keeping.then(keepLatest, keepLatest);
  return keeping;
}

/** The page list as it is now, sent unless it's what was sent last time. */
async function keepLatest() {
  const unsaved = state.dirty && state.pages.length > 0;
  const data = unsaved ? await snapshot(state) : null;
  if (leaving) return;
  const text = data ? JSON.stringify(data) : '';
  if (text === kept) return;
  kept = text;
  if (data) bridge.save(data);
  else bridge.clear();
}

// ---- Getting it back ----

/**
 * When PDF Tool starts: offer to get back what windows that didn't close normally had, and
 * do it. The first goes in this window, and each other in a new window. Options:
 *   here: false when this window has files of its own (it was opened with them): then
 *     each goes in a new window;
 *   loadFiles(files, options): sources.js's, which opens files as when they're added;
 *   imageLayout: the layout for images (any: their pages get their own again).
 */
export async function offerRecovery({ here = true, ...helpers }) {
  if (!bridge) return;
  const found = await bridge.pending();
  if (!found.length) return;
  const [first, ...others] = found;
  if (first.ask) {
    const files = [...new Set(found.flatMap((f) => f.names))];
    const shown = files.slice(0, 6).map((name) => `• ${name}`);
    if (files.length > shown.length) shown.push(tn(files.length - shown.length, '• and {n} more file', '• and {n} more files'));
    const ok = await confirmDialog({
      title: t('Restore your unsaved work?'),
      message:
        (found.length > 1
          ? t('PDF Tool closed on {date} before the changes in {n} windows were saved. You can get them back: PDF Tool opens the files again from where they were and makes the changes again, each window’s in a window of its own.', { date: formatDateTime(first.savedAt, { zone: false }), n: found.length })
          : t('PDF Tool closed on {date} before your changes were saved. You can get them back: PDF Tool opens the files again from where they were and makes your changes again.', { date: formatDateTime(first.savedAt, { zone: false }) })) +
        `\n\n${shown.join('\n')}`,
      okText: t('Restore'),
      cancelText: t('Discard'),
    });
    // Esc says no too: it's gone only once that's confirmed.
    if (!ok) {
      const discard = await confirmDialog({
        title: t('Discard your unsaved work?'),
        message: t('Once it’s discarded, it can’t be restored. If you keep it, PDF Tool offers it again the next time it starts.'),
        okText: t('Discard'),
        cancelText: t('Keep it'),
        danger: true,
      });
      if (discard) for (const f of found) bridge.discard(f.id);
      return;
    }
  }
  for (const other of here ? others : found) bridge.openWindow(other.id);
  if (!here) return;
  const data = await bridge.take(first.id);
  if (!data) return;
  const result = await withBusy(t('Restoring your work…'), (progress) => restore(data, { ...helpers, onProgress: progress }));
  // Kept again as this window's before the old one goes. If nothing came back (a drive not
  // there yet, a password not given), it's offered again next time.
  await keepNow();
  if (result.restored) bridge.discard(first.id);
  report(result);
}

/**
 * Make a page list kept by snapshot() again, after the pages there already are. data: from
 * the program around the page (desktop/recovery.js): the snapshot, with for each file its
 * status ('same', 'changed', 'missing' or 'unknown') and, if it's there, where to read it.
 * Files are opened as when they're added: protected PDFs ask for their password again,
 * Word documents are converted again. Resolves to { restored, lost, notes }: how many
 * pages were made again, how many couldn't be, and what to tell about the files.
 */
export async function restore(data, { loadFiles, imageLayout, onProgress = () => {} }) {
  const notes = [];
  const opened = []; // by place in data.sources: { source, pages }, or null
  for (const [i, s] of data.sources.entries()) {
    onProgress(i / data.sources.length, t('Opening {name}…', { name: s.name }));
    opened.push(await reopen(s, { loadFiles, imageLayout }, notes));
  }
  onProgress(1);

  const pages = [];
  let lost = 0;
  for (const saved of data.pages) {
    const page = remade(saved, opened);
    if (page) pages.push(page);
    else lost++;
  }
  // The person was told about signatures that changing a signed PDF's pages removes, when they were changed.
  for (const from of opened) if (from) skipWarning(from.source.id);
  if (pages.length) insertPages(pages, state.pages.length);
  return { restored: pages.length, lost, notes };
}

/** Open a file of a kept page list again: { source, pages } (pages: those of the file, as when added), or null. */
async function reopen(s, { loadFiles, imageLayout }, notes) {
  const name = s.name;
  if (s.status === 'unknown' || !s.url) {
    notes.push(s.status === 'missing'
      ? t('“{name}” is no longer in {folder}, so its pages couldn’t be restored.', { name, folder: s.folder })
      : t('“{name}” wasn’t a file on this computer (it may have been dropped from another program), so its pages couldn’t be restored.', { name }));
    return null;
  }
  let file;
  try {
    file = await fetchFile({ url: s.url, name, modified: s.modified, token: s.token });
  } catch {
    notes.push(t('“{name}” couldn’t be opened again: it may have been moved, or be in use by another program.', { name }));
    return null;
  }
  const errors = [];
  const pages = await loadFiles([file], { imageLayout, onError: (f, err) => errors.push(err) });
  if (!pages.length) {
    // No error: the person chose not to open it (its password wasn't given, say).
    notes.push(errors.length
      ? t('“{name}” couldn’t be opened again ({reason}), so its pages couldn’t be restored.', { name, reason: errors[0].message })
      : t('“{name}” wasn’t opened, so its pages weren’t restored.', { name }));
    return null;
  }
  if (s.status === 'changed') notes.push(t('“{name}” was changed since you were working on it. Check that its pages look right.', { name }));
  return { source: state.sources.get(pages[0].sourceId), pages };
}

/** A page of a kept page list, made again with the file opened again; null if that can't be. */
function remade(saved, opened) {
  if (!saved || typeof saved !== 'object') return null;
  let page = null;
  if (saved.type === 'blank') {
    page = makeBlankPage(Number(saved.w) || 595.28, Number(saved.h) || 841.89);
  } else {
    const from = opened[saved.source];
    if (!from) return null;
    // A changed file (or a Word document converted again) may have fewer pages now.
    if (saved.type === 'pdf' && from.source.kind === 'pdf' && from.pages[saved.index]) page = copyPage(from.pages[saved.index]);
    else if (saved.type === 'image' && from.source.kind === 'image' && saved.layout) page = makeImagePage(from.source, saved.layout);
    else return null;
  }
  const rest = Object.fromEntries(Object.entries(saved).filter(([key]) => !OWN.includes(key)));
  rest.rotation = normAngle(Number(rest.rotation) || 0);
  if (rest.erased !== undefined && !Array.isArray(rest.erased)) delete rest.erased;
  if (rest.values !== undefined && (typeof rest.values !== 'object' || !rest.values)) delete rest.values;
  // A photo straightened (see pictures.js): the page is the size of what's made of it, if
  // that still fits the image, which may have changed.
  if (rest.photo !== undefined) {
    const source = page.type === 'image' ? state.sources.get(page.sourceId) : null;
    if (source && fitsImage(rest.photo, source)) {
      const { pw, ph } = imageLayout(rest.photo.width, rest.photo.height, page.layout);
      Object.assign(page, { w: pw, h: ph });
    } else delete rest.photo;
  }
  return { ...page, ...rest };
}

/** Whether a kept photo fix (page.photo, see pictures.js) can be used on this image. */
function fitsImage(photo, { width, height }) {
  if (!photo || typeof photo !== 'object' || !isConvex(photo.corners)) return false;
  const inside = photo.corners.every(([x, y]) => x >= -0.5 && y >= -0.5 && x <= width + 0.5 && y <= height + 0.5);
  const size = (n) => Number.isInteger(n) && n > 0 && n <= 20000;
  return inside && ['color', 'gray', 'bw'].includes(photo.look) && Object.hasOwn(SHAPES, photo.shape) && size(photo.width) && size(photo.height);
}

/** Say how it went: in a toast if all is back as it was, else in a message to read. */
function report({ restored, lost, notes }) {
  if (!notes.length && !lost) {
    toast(tn(restored, 'Restored {n} page', 'Restored {n} pages'), { type: 'success' });
    return;
  }
  let title;
  let summary;
  if (!restored) {
    title = t('Your work couldn’t be restored');
    notes = [...notes, t('PDF Tool offers it again the next time it starts.')];
  } else if (lost) {
    title = t('Your work was restored in part');
    summary = `${tn(restored, 'Restored {n} page.', 'Restored {n} pages.')} ${tn(lost, '{n} page couldn’t be restored.', '{n} pages couldn’t be restored.')}`;
    notes = [...notes, t('The pages that couldn’t be restored won’t be offered again.')];
  } else {
    title = t('Your work was restored');
  }
  confirmDialog({ title, message: [summary, ...notes].filter(Boolean).join('\n\n'), okText: t('OK'), cancelText: null });
}
