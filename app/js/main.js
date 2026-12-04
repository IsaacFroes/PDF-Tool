import { $, $$, plural, prefs, clamp } from './util.js';
import { state, subscribe, notify, undo, redo, canUndo, canRedo, indexOfPage, setSelection } from './store.js';
import * as actions from './actions.js';
import { initGrid, renderGrid, navigate, scrollToPage, dropTargetAt, showDropMarker, clearDropMarker } from './grid.js';
import { loadFiles } from './sources.js';
import { toast, withBusy, showMenu, confirmDialog, promptDialog } from './ui.js';
import { openSaveDialog, openSplitDialog, openImagesDialog, openPreview, openHelp, extractSelected } from './dialogs.js';
import { DEFAULT_IMAGE_LAYOUT } from './geometry.js';
import { openSignatures } from './signatures.js';
import './guard.js';
import './lifeline.js';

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
  const pages = await withBusy(files.length === 1 ? `Opening ${files[0].name}…` : `Opening ${files.length} files…`, (progress) =>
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
  const where = at < state.pages.length - pages.length ? ` at page ${at + 1}` : '';
  toast(`Added ${plural(pages.length, 'page')}${added > 1 ? ` from ${added} files` : ''}${where}`, { type: 'success' });
}

// ---- Commands on the selection ----

function deletePages(ids) {
  const n = actions.remove(ids);
  if (n) toast(`Deleted ${plural(n, 'page')}`, { action: { label: 'Undo', run: undo } });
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
    title: `Move ${plural(count, 'page')}`,
    message: `Which page number should ${count === 1 ? 'it' : 'the first selected page'} become? (1–${max})`,
    okText: 'Move',
    input: {
      type: 'number',
      inputMode: 'numeric',
      value: String(first + 1),
      validate: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max ? null : `Enter a whole number from 1 to ${max}.`),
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
$('#btn-split').addEventListener('click', openSplitDialog);
$('#btn-images').addEventListener('click', openImagesDialog);
$('#btn-help').addEventListener('click', openHelp);
$('#btn-select-all').addEventListener('click', actions.selectAll);
$('#btn-select-none').addEventListener('click', actions.selectNone);
$('#btn-sidebar').addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
$('#scrim').addEventListener('click', () => document.body.classList.remove('sidebar-open'));
$('#btn-clear').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Clear all pages?',
    message: 'This removes every page from the workspace. You can undo it with Ctrl+Z.',
    okText: 'Clear all',
    danger: true,
  });
  if (ok) {
    actions.clearAll();
    toast('Cleared all pages', { action: { label: 'Undo', run: undo } });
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
  if (n) toast(`Updated ${plural(n, 'image page')}`, { type: 'success' });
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
    li.title = `${src.name}\nClick to select its pages`;
    const signed = (src.signatures?.count ?? 0) + (src.signatures?.timestamps ?? 0);
    li.innerHTML = `<span class="swatch"></span><div style="min-width:0"><div class="name"></div><div class="sub"></div>${
      signed ? '<button type="button" class="sig-badge" title="Check its signatures"><svg class="icon"><use href="#i-shield"/></svg><span></span></button>' : ''}</div>
      <button type="button" class="icon-btn" aria-label="Remove this file's pages" title="Remove this file's pages"><svg class="icon"><use href="#i-x"/></svg></button>`;
    li.querySelector('.name').textContent = src.name;
    li.querySelector('.sub').textContent =
      src.kind === 'image' ? (n > 1 ? `Image · used ${n} times` : 'Image') :
      `${n === src.pageCount ? plural(n, 'page') : `${n} of ${src.pageCount} pages`}${src.raster ? ' · as images' : ''}`;
    const badge = li.querySelector('.sig-badge span');
    if (badge) {
      const n = src.signatures.count;
      badge.textContent = n ? (n === 1 ? '1 signature' : `${n} signatures`) : 'Timestamped';
    }
    li.addEventListener('click', (e) => {
      if (e.target.closest('.sig-badge')) {
        openSignatures(src);
        return;
      }
      if (e.target.closest('button')) {
        actions.removeSource(src.id);
        toast(`Removed ${src.name}`, { action: { label: 'Undo', run: undo } });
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

  $('#sel-count').innerHTML = sel ? `<strong>${sel}</strong> of ${total} selected` : total ? 'No pages selected' : '';
  $('#btn-select-none').hidden = !sel;
  $('#btn-select-all').disabled = !total || sel === total;
  for (const btn of $$('#sel-actions [data-cmd]')) btn.disabled = !sel;
  const reverseBtn = $('#sel-actions [data-cmd="reverse"]');
  reverseBtn.disabled = total < 2;
  reverseBtn.title = sel >= 2 ? 'Reverse the order of the selected pages' : 'Reverse the order of all pages';

  $('#btn-undo').disabled = !canUndo();
  $('#btn-redo').disabled = !canRedo();
  $('#btn-save').disabled = !total;
  $('#btn-sign').disabled = !total;
  $('#btn-images').disabled = !total;
  $('#btn-split').disabled = total < 2;
  $('#btn-clear').hidden = !total;

  const imagesSelected = state.pages.some((p) => p.type === 'image' && state.selection.has(p.id));
  const applyBtn = $('#btn-apply-layout');
  applyBtn.disabled = !imagesSelected;
  applyBtn.title = imagesSelected ? 'Use these settings for the selected image pages' : 'Select image pages first';

  renderFileList();
  const files = $('#file-list').children.length;
  $('#status-text').textContent = total ? `${plural(total, 'page')} · ${plural(files, 'file')}` : 'No pages';
}

subscribe(() => {
  renderGrid();
  updateChrome();
});

// ---- Grid events ----

function openContextMenu(x, y, id) {
  if (!id) {
    showMenu(x, y, [
      { label: 'Add files…', icon: 'file-plus', shortcut: 'Ctrl+O', action: () => chooseFiles() },
      { label: 'Add blank page', icon: 'file', action: () => actions.insertBlank() },
      '-',
      { label: 'Select all', icon: 'check-square', shortcut: 'Ctrl+A', action: actions.selectAll, disabled: !state.pages.length },
    ]);
    return;
  }
  const i = indexOfPage(id);
  const count = state.selection.size;
  const many = count > 1;
  showMenu(x, y, [
    { heading: many ? `${count} pages selected` : `Page ${i + 1}` },
    { label: 'Preview', icon: 'expand', shortcut: 'Enter', action: () => openPreview(id) },
    '-',
    { label: 'Rotate right', icon: 'rotate-cw', shortcut: 'R', action: () => actions.rotate(90) },
    { label: 'Rotate left', icon: 'rotate-ccw', shortcut: 'Shift+R', action: () => actions.rotate(-90) },
    { label: 'Duplicate', icon: 'copy', shortcut: 'Ctrl+D', action: () => actions.duplicate() },
    { label: 'Move to page number…', icon: 'move-to', shortcut: 'M', action: moveToPrompt },
    '-',
    { label: 'Insert files before', icon: 'file-plus', action: () => chooseFiles(i) },
    { label: 'Insert files after', icon: 'file-plus', action: () => chooseFiles(i + 1) },
    { label: 'Insert blank page after', icon: 'file', action: () => actions.insertBlank(i + 1) },
    '-',
    { label: many ? 'Save selected pages as PDF…' : 'Save this page as PDF…', icon: 'file-up', shortcut: 'E', action: extractSelected },
    { label: many ? `Delete ${count} pages` : 'Delete page', icon: 'trash', shortcut: 'Del', danger: true, action: () => deletePages() },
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
