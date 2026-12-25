import { t, tn, keys, lang, LANGUAGES, languageSetting, setLanguageSetting, systemLanguage, formatBytes } from './i18n.js';
import { $, $$, prefs, clamp, escapeHtml } from './util.js';
import { state, subscribe, notify, undo, redo, canUndo, canRedo, indexOfPage, pageById, setSelection, selectedPages } from './store.js';
import * as actions from './actions.js';
import { initGrid, renderGrid, navigate, scrollToPage, dropTargetAt, showDropMarker, clearDropMarker } from './grid.js';
import { loadFiles } from './sources.js';
import { toast, withBusy, showMenu, confirmDialog, promptDialog } from './ui.js';
import { openSaveDialog, openSplitDialog, openImagesDialog, openPreview, openHelp, extractSelected } from './dialogs.js';
import { openWatermarkDialog } from './watermark.js';
import { openPhotoDialog } from './photo-dialog.js';
import { canPrint, preparePrinting, sendToPrinter } from './print.js';
import { DEFAULT_IMAGE_LAYOUT } from './geometry.js';
import { openSignatures } from './signatures.js';
import './guard.js';
import { openedFiles, setWindowLook } from './desktop.js';
import { keepWork, offerRecovery } from './recovery.js';
import './updates.js';

const grid = $('#grid');
const workspace = $('#workspace');
const fileInput = $('#file-input');

// ---- Adding files ----

let pickerInsertIndex = null;

/** Open the file picker; the chosen files go in at index (default: the end). */
function chooseFiles(index = null) {
  pickerInsertIndex = index;
  fileInput.value = '';
  fileInput.click();
}

fileInput.addEventListener('change', () => {
  addFiles(fileInput.files, pickerInsertIndex ?? state.pages.length);
  pickerInsertIndex = null;
});

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

async function addFiles(fileList, index) {
  const files = [...fileList].sort(byName);
  if (!files.length) return;
  const failed = [];
  const opening = files.length === 1 ? t('Opening {name}…', { name: files[0].name }) : t('Opening {n} files…', { n: files.length });
  const pages = await withBusy(opening, (progress) =>
    loadFiles(files, {
      imageLayout: imageLayoutSetting(),
      onProgress: progress,
      onError: (file, err) => {
        console.error(file.name, err);
        failed.push(file);
        toast(`${file.name}: ${err.message}`, { type: 'error' });
      },
    }),
  );
  if (!pages.length) return;
  const at = clamp(index, 0, state.pages.length);
  actions.insertPages(pages, at);
  scrollToPage(pages[0].id, 'smooth');
  const added = files.length - failed.length;
  const n = pages.length;
  const params = { files: added, at: at + 1 };
  const inside = at < state.pages.length - pages.length;
  const message =
    added > 1 && inside ? tn(n, 'Added {n} page from {files} files at page {at}', 'Added {n} pages from {files} files at page {at}', params) :
    added > 1 ? tn(n, 'Added {n} page from {files} files', 'Added {n} pages from {files} files', params) :
    inside ? tn(n, 'Added {n} page at page {at}', 'Added {n} pages at page {at}', params) :
    tn(n, 'Added {n} page', 'Added {n} pages');
  toast(message, { type: 'success' });
  announceForms(pages);
}

/** Say that a file just added is a form, as its fields look like any other part of the page. */
function announceForms(pages) {
  for (const id of new Set(pages.map((p) => p.sourceId))) {
    const source = state.sources.get(id);
    const n = source?.signatures?.locked ? 0 : source?.form?.fillable;
    if (!n) continue;
    const first = pages.find((p) => p.sourceId === id && source.form.pages.includes(p.index));
    toast(tn(n, '“{name}” is a form with {n} field to fill in.', '“{name}” is a form with {n} fields to fill in.', { name: source.name }), {
      timeout: 12000,
      action: { label: t('Fill in'), run: () => pageById(first.id) && openPreview(first.id) },
    });
  }
}

/** Opening a page with form fields is how it's filled in. */
function previewLabel(page) {
  const source = state.sources.get(page?.sourceId);
  return source?.form?.pages.includes(page.index) && !source.signatures?.locked ? t('Preview and fill in') : t('Preview');
}

// ---- Commands on the selection ----

function deletePages(ids) {
  const n = actions.remove(ids);
  if (n) toast(tn(n, 'Deleted {n} page', 'Deleted {n} pages'), { action: { label: t('Undo'), run: undo } });
}

function revealSelection() {
  const first = state.pages.find((p) => state.selection.has(p.id));
  if (first) scrollToPage(state.cursor && state.selection.has(state.cursor) ? state.cursor : first.id);
}

function moveSelection(where) {
  actions.move(where);
  revealSelection();
}

async function moveToPrompt() {
  const count = state.selection.size;
  if (!count) return;
  const max = state.pages.length - count + 1;
  const first = state.pages.findIndex((p) => state.selection.has(p.id));
  const value = await promptDialog({
    title: tn(count, 'Move {n} page', 'Move {n} pages'),
    message: count === 1
      ? t('Which page number should it become? (1–{max})', { max })
      : t('Which page number should the first selected page become? (1–{max})', { max }),
    okText: t('Move'),
    input: {
      type: 'number',
      inputMode: 'numeric',
      value: String(first + 1),
      validate: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max ? null : t('Enter a whole number from 1 to {max}.', { max })),
    },
  });
  if (value !== null) moveSelection(Number(value));
}

const commands = {
  'rotate-left': () => actions.rotate(-90),
  'rotate-right': () => actions.rotate(90),
  'move-first': () => moveSelection('first'),
  'move-left': () => moveSelection('left'),
  'move-right': () => moveSelection('right'),
  'move-last': () => moveSelection('last'),
  'move-to': moveToPrompt,
  duplicate: () => actions.duplicate(),
  reverse: () => actions.reverse(),
  extract: () => extractSelected(),
  delete: () => deletePages(),
};

for (const btn of $$('#sel-actions [data-cmd]')) btn.addEventListener('click', () => commands[btn.dataset.cmd]());

// ---- Header & sidebar ----

$('#btn-add').addEventListener('click', () => chooseFiles());
$('#dropzone').addEventListener('click', () => chooseFiles());
$('#btn-blank').addEventListener('click', () => {
  actions.insertBlank();
  scrollToPage(state.pages.at(-1).id, 'smooth');
});
$('#btn-undo').addEventListener('click', undo);
$('#btn-redo').addEventListener('click', redo);
$('#btn-save').addEventListener('click', () => openSaveDialog());
$('#btn-sign').addEventListener('click', () => openSaveDialog({ sign: true }));
$('#btn-watermark').addEventListener('click', openWatermarkDialog);

// ---- Printing (only in PDF Tool's own window: see print.js) ----

$('#btn-print').hidden = !canPrint;
for (const row of document.querySelectorAll('.print-only')) row.hidden = !canPrint;
$('#btn-print').addEventListener('click', () => printPages(state.pages));

/** Print pages, through the system's print dialog. */
async function printPages(pages) {
  if (!canPrint || !pages.length || document.querySelector('dialog[open]')) return;
  try {
    const job = await withBusy(tn(pages.length, 'Getting {n} page ready to print…', 'Getting {n} pages ready to print…'), (progress) => preparePrinting(pages, progress));
    if (await sendToPrinter(job)) toast(tn(pages.length, 'Sent {n} page to the printer', 'Sent {n} pages to the printer'), { type: 'success' });
  } catch (err) {
    console.error(err);
    toast(t('Couldn’t print: {reason}', { reason: err?.message ?? err }), { type: 'error' });
  }
}

const topbar = $('.topbar');
/** Fewer words on the top bar's buttons while they don't fit (see styles.css). */
function fitTopbar() {
  topbar.classList.remove('tight', 'tighter');
  for (const level of ['tight', 'tighter']) {
    if (topbar.scrollWidth <= topbar.clientWidth) break;
    topbar.classList.add(level);
  }
}
new ResizeObserver(fitTopbar).observe(topbar);
document.fonts.ready.then(fitTopbar);
$('#btn-split').addEventListener('click', openSplitDialog);
$('#btn-images').addEventListener('click', openImagesDialog);
$('#btn-help').addEventListener('click', openHelp);
$('#btn-select-all').addEventListener('click', actions.selectAll);
$('#btn-select-none').addEventListener('click', actions.selectNone);
$('#btn-sidebar').addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
$('#scrim').addEventListener('click', () => document.body.classList.remove('sidebar-open'));
$('#btn-clear').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: t('Clear all pages?'),
    message: t('This removes every page from the workspace. You can undo it with Ctrl+Z.'),
    okText: t('Clear all'),
    danger: true,
  });
  if (ok) {
    actions.clearAll();
    toast(t('Cleared all pages'), { action: { label: t('Undo'), run: undo } });
  }
});

// Image page layout used for newly added images.
const layoutFields = { size: $('#img-size'), orientation: $('#img-orient'), margin: $('#img-margin') };
const savedLayout = prefs.get('imageLayout', DEFAULT_IMAGE_LAYOUT);
for (const [key, el] of Object.entries(layoutFields)) {
  el.value = savedLayout[key];
  el.addEventListener('change', () => {
    prefs.set('imageLayout', imageLayoutSetting());
    syncLayoutFields();
  });
}

function imageLayoutSetting() {
  return { size: layoutFields.size.value, orientation: layoutFields.orientation.value, margin: layoutFields.margin.value };
}

function syncLayoutFields() {
  layoutFields.orientation.disabled = layoutFields.size.value === 'fit';
}
syncLayoutFields();

$('#btn-apply-layout').addEventListener('click', () => {
  const n = actions.setImageLayout(imageLayoutSetting());
  if (n) toast(tn(n, 'Updated {n} image page', 'Updated {n} image pages'), { type: 'success' });
});

// Thumbnail size, also adjustable with Ctrl + mouse wheel over the pages.
const zoom = $('#zoom');
zoom.value = prefs.get('view', { thumb: 170 }).thumb;
function applyZoom() {
  document.documentElement.style.setProperty('--thumb', `${zoom.value}px`);
  prefs.set('view', { thumb: Number(zoom.value) });
}
zoom.addEventListener('input', applyZoom);
applyZoom();
workspace.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoom.value = clamp(Number(zoom.value) - Math.sign(e.deltaY) * 20, Number(zoom.min), Number(zoom.max));
    applyZoom();
  },
  { passive: false },
);

// ---- Language ----

const languageSelect = $('#lang-select');
const languageName = (code) => LANGUAGES.find((l) => l.code === code).short;
languageSelect.replaceChildren(
  new Option(t('Automatic ({language})', { language: languageName(systemLanguage()) }), 'auto'),
  ...LANGUAGES.map((l) => new Option(l.name, l.code)),
);
languageSelect.value = languageSetting();
languageSelect.addEventListener('change', async () => {
  const value = languageSelect.value;
  if ((value === 'auto' ? systemLanguage() : value) === lang) {
    setLanguageSetting(value);
    return;
  }
  if (state.pages.length) {
    const ok = await confirmDialog({
      title: t('Change the language?'),
      message: t('PDF Tool starts again in the new language, and the pages you’ve added are closed. If you need them, save your work first.'),
      okText: t('Change and start again'),
    });
    if (!ok) {
      languageSelect.value = languageSetting();
      return;
    }
  }
  setLanguageSetting(value);
  state.dirty = false;
  location.reload();
});

// ---- Appearance: light, dark, or the system's (theme.js applies it at startup) ----

const THEME_KEY = 'pdftool.theme';
const themeSelect = $('#theme-select');
themeSelect.value = document.documentElement.dataset.theme ?? 'auto';
setWindowLook(themeSelect.value);
themeSelect.addEventListener('change', () => {
  const value = themeSelect.value;
  if (value === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  try {
    if (value === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, value);
  } catch {
    /* storage unavailable: the choice lasts until PDF Tool closes */
  }
  setWindowLook(value);
});

// ---- Keeping the chrome in sync ----

let fileListKey = '';

function renderFileList() {
  const counts = new Map();
  for (const p of state.pages) if (p.sourceId) counts.set(p.sourceId, (counts.get(p.sourceId) ?? 0) + 1);
  const sources = [...state.sources.values()].filter((s) => counts.has(s.id));
  const key = sources.map((s) => `${s.id}:${counts.get(s.id)}:${s.signatures?.count ?? 0}`).join('|');
  if (key === fileListKey) return;
  fileListKey = key;

  const list = $('#file-list');
  list.replaceChildren();
  for (const src of sources) {
    const n = counts.get(src.id);
    const li = document.createElement('li');
    li.className = 'file-item';
    li.style.setProperty('--c', src.color);
    li.style.setProperty('--ci', src.ink);
    li.title = `${src.name}\n${t('Click to select its pages')}`;
    const signed = (src.signatures?.count ?? 0) + (src.signatures?.timestamps ?? 0);
    li.innerHTML = `<div class="info"><div class="name"></div><div class="sub"></div>${
      signed ? `<button type="button" class="sig-badge" title="${escapeHtml(t('Check its signatures'))}"><svg class="icon"><use href="#i-shield"/></svg><span></span></button>` : ''}</div>
      <button type="button" class="icon-btn" aria-label="${escapeHtml(t('Remove this file’s pages'))}" title="${escapeHtml(t('Remove this file’s pages'))}"><svg class="icon"><use href="#i-x"/></svg></button>
      <span class="count" aria-hidden="true"></span>`;
    li.querySelector('.count').textContent = n;
    li.querySelector('.name').textContent = src.name;
    li.querySelector('.sub').textContent =
      src.kind === 'image' ? (n > 1 ? t('Image · used {n} times', { n }) : t('Image')) :
      [n === src.pageCount ? tn(n, '{n} page', '{n} pages') : t('{n} of {total} pages', { n, total: src.pageCount }), src.protection && src.protection.password !== '' && t('with a password'), src.raster && t('as images')]
        .filter(Boolean).join(' · ');
    const size = src.size ?? src.file?.size;
    if (size) li.querySelector('.sub').textContent += ` · ${formatBytes(size)}`;
    const badge = li.querySelector('.sig-badge span');
    if (badge) {
      const n = src.signatures.count;
      badge.textContent = n ? tn(n, '{n} signature', '{n} signatures') : t('Timestamped');
    }
    li.addEventListener('click', (e) => {
      if (e.target.closest('.sig-badge')) {
        openSignatures(src);
        return;
      }
      if (e.target.closest('button')) {
        actions.removeSource(src.id);
        toast(t('Removed {name}', { name: src.name }), { action: { label: t('Undo'), run: undo } });
        return;
      }
      const ids = actions.selectSource(src.id);
      if (ids.length) scrollToPage(ids[0], 'smooth');
      document.body.classList.remove('sidebar-open');
    });
    list.append(li);
  }
  $('#file-empty').hidden = sources.length > 0;
}

function updateChrome() {
  const total = state.pages.length;
  const sel = state.selection.size;
  $('#empty').hidden = total > 0;
  grid.hidden = total === 0;

  $('#sel-count').innerHTML = sel ? t('<strong>{n}</strong> of {total} selected', { n: sel, total }) : total ? escapeHtml(t('No pages selected')) : '';
  $('#btn-select-none').hidden = !sel;
  $('#btn-select-all').disabled = !total || sel === total;
  for (const btn of $$('#sel-actions [data-cmd]')) btn.disabled = !sel;
  const reverseBtn = $('#sel-actions [data-cmd="reverse"]');
  reverseBtn.disabled = total < 2;
  reverseBtn.title = sel >= 2 ? t('Reverse the order of the selected pages') : t('Reverse the order of all pages');

  $('#btn-undo').disabled = !canUndo();
  $('#btn-redo').disabled = !canRedo();
  $('#btn-save').disabled = !total;
  $('#btn-sign').disabled = !total;
  $('#btn-images').disabled = !total;
  $('#btn-watermark').disabled = !total;
  $('#btn-print').disabled = !total;
  $('#btn-split').disabled = total < 2;
  $('#btn-clear').hidden = !total;

  const imagesSelected = state.pages.some((p) => p.type === 'image' && state.selection.has(p.id));
  const applyBtn = $('#btn-apply-layout');
  applyBtn.disabled = !imagesSelected;
  applyBtn.title = imagesSelected ? t('Use these settings for the selected image pages') : t('Select image pages first');

  renderFileList();
  const files = $('#file-list').children.length;
  $('#status-text').textContent = total ? `${tn(total, '{n} page', '{n} pages')} · ${tn(files, '{n} file', '{n} files')}` : t('No pages');
}

subscribe(() => {
  renderGrid();
  updateChrome();
});

// ---- Grid events ----

function openContextMenu(x, y, id) {
  if (!id) {
    showMenu(x, y, [
      { label: t('Add files…'), icon: 'file-plus', shortcut: keys('Ctrl+O'), action: () => chooseFiles() },
      { label: t('Add blank page'), icon: 'file', action: () => actions.insertBlank() },
      '-',
      { label: t('Select all'), icon: 'check-square', shortcut: keys('Ctrl+A'), action: actions.selectAll, disabled: !state.pages.length },
    ]);
    return;
  }
  const i = indexOfPage(id);
  const count = state.selection.size;
  const many = count > 1;
  showMenu(x, y, [
    { heading: many ? t('{n} pages selected', { n: count }) : t('Page {n}', { n: i + 1 }) },
    { label: previewLabel(state.pages[i]), icon: 'expand', shortcut: keys('Enter'), action: () => openPreview(id) },
    { label: t('Write on the page…'), icon: 'pen', action: () => openPreview(id, { write: true }) },
    ...(state.pages[i].type === 'blank' ? [] : [{ label: t('Erase part of the page…'), icon: 'eraser', action: () => openPreview(id, { erase: true }) }]),
    ...(state.pages[i].type === 'image' ? [{ label: t('Straighten and clean up…'), icon: 'scan', action: () => openPhotoDialog(id) }] : []),
    { label: t('Watermark…'), icon: 'droplet', action: openWatermarkDialog },
    '-',
    { label: t('Rotate right'), icon: 'rotate-cw', shortcut: 'R', action: () => actions.rotate(90) },
    { label: t('Rotate left'), icon: 'rotate-ccw', shortcut: keys('Shift+R'), action: () => actions.rotate(-90) },
    { label: t('Duplicate'), icon: 'copy', shortcut: keys('Ctrl+D'), action: () => actions.duplicate() },
    { label: t('Move to page number…'), icon: 'move-to', shortcut: 'M', action: moveToPrompt },
    '-',
    { label: t('Insert files before'), icon: 'file-plus', action: () => chooseFiles(i) },
    { label: t('Insert files after'), icon: 'file-plus', action: () => chooseFiles(i + 1) },
    { label: t('Insert blank page after'), icon: 'file', action: () => actions.insertBlank(i + 1) },
    '-',
    { label: many ? t('Save selected pages as PDF…') : t('Save this page as PDF…'), icon: 'file-up', shortcut: 'E', action: extractSelected },
    ...(canPrint ? [{ label: many ? t('Print {n} pages…', { n: count }) : t('Print this page…'), icon: 'printer', action: () => printPages(many ? selectedPages() : [state.pages[i]]) }] : []),
    { label: many ? t('Delete {n} pages', { n: count }) : t('Delete page'), icon: 'trash', shortcut: keys('Del'), danger: true, action: () => deletePages() },
  ]);
}

initGrid(grid, workspace, {
  onOpen: openPreview,
  onContextMenu: openContextMenu,
  onCardAction(action, id) {
    if (action === 'rotate-left') actions.rotate(-90, [id]);
    else if (action === 'rotate-right') actions.rotate(90, [id]);
    else if (action === 'preview') openPreview(id);
    else if (action === 'delete') deletePages([id]);
  },
});

// ---- Keyboard ----

const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end' };

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
  const target = e.target instanceof Element ? e.target : document.body;
  if (target.closest('input, select, textarea, [contenteditable="true"]')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const mod = e.ctrlKey || e.metaKey;
  const hasSelection = state.selection.size > 0;

  if (mod) {
    if (key === 'z') e.shiftKey ? redo() : undo();
    else if (key === 'y') redo();
    else if (key === 'a') actions.selectAll();
    else if (key === 'd') hasSelection && actions.duplicate();
    else if (key === 's') openSaveDialog();
    else if (key === 'o') chooseFiles();
    else if (key === 'p') printPages(state.pages);
    else return;
  } else if (e.altKey) {
    const moves = { ArrowLeft: 'left', ArrowUp: 'left', ArrowRight: 'right', ArrowDown: 'right', Home: 'first', End: 'last' };
    if (!moves[key]) return;
    moveSelection(moves[key]);
  } else if (ARROWS[key]) {
    document.body.classList.add('keyboard-nav');
    navigate(ARROWS[key], e.shiftKey);
  } else if ((key === 'Enter' || key === ' ') && !target.closest('button, a, summary')) {
    if (!state.cursor) return;
    if (key === 'Enter') openPreview(state.cursor);
    else {
      const next = new Set(state.selection);
      next.has(state.cursor) ? next.delete(state.cursor) : next.add(state.cursor);
      setSelection(next, { anchor: state.cursor });
    }
  } else if (key === 'Delete' || key === 'Backspace') deletePages();
  else if (key === 'Escape') actions.selectNone();
  else if (key === 'r') actions.rotate(e.shiftKey ? -90 : 90);
  else if (key === 'l') actions.rotate(-90);
  else if (key === 'm') moveToPrompt();
  else if (key === 'e') extractSelected();
  else if (key === '?') openHelp();
  else return;
  e.preventDefault();
});
document.addEventListener('pointerdown', () => document.body.classList.remove('keyboard-nav'));

// ---- Dropping files from the desktop ----

let fileDragDepth = 0;
const draggingFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

function endFileDrag() {
  fileDragDepth = 0;
  document.body.classList.remove('dragging-files');
  clearDropMarker();
}

window.addEventListener('dragenter', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  fileDragDepth++;
  document.body.classList.add('dragging-files');
});
window.addEventListener('dragover', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  if (state.pages.length && workspace.contains(e.target)) showDropMarker(dropTargetAt(e.clientX, e.clientY));
  else clearDropMarker();
});
window.addEventListener('dragleave', (e) => {
  if (draggingFiles(e) && --fileDragDepth <= 0) endFileDrag();
});
window.addEventListener('drop', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  const index = state.pages.length && workspace.contains(e.target) ? dropTargetAt(e.clientX, e.clientY).index : state.pages.length;
  endFileDrag();
  addFiles(e.dataTransfer.files, index);
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty && state.pages.length) {
    e.preventDefault();
    e.returnValue = '';
  }
});

notify();
keepWork();
// The files PDF Tool was opened with, then unsaved work left by a crash: in this window if
// it has nothing else, else each in a window of its own.
openedFiles((err) => toast(err.message, { type: 'error' }))
  .then(async (files) => {
    await addFiles(files, state.pages.length);
    await offerRecovery({ loadFiles, imageLayout: imageLayoutSetting(), here: !files.length });
  })
  .catch((err) => console.error(err));
