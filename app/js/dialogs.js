// The Save, Split, Save-as-images and Preview dialogs.

import { state, selectedPages, indexOfPage } from './store.js';
import * as actions from './actions.js';
import { buildPdf, assemblePdf, planSplit, labelForFile, renderImages } from './export.js';
import { listCertificates, openCertificateFile, signPdf, isCardSigner, stampLayout, cornerPlace, STAMP_SCALE } from './sign.js';
import { renderPage } from './render.js';
import { visualSize } from './geometry.js';
import { toast, withBusy } from './ui.js';
import {
  $, clamp, plural, prefs, escapeHtml, stripExt, sanitizeFileName, withExt, describePages, downloadBlob,
  pickSaveLocation, pickFolder, writeToHandle, writeFilesToFolder, zipFiles, uniqueNames, supportsFolderPicker,
} from './util.js';

const formatBytes = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const selectedIndices = () => state.pages.flatMap((p, i) => (state.selection.has(p.id) ? [i] : []));

/** A sensible base file name: the source's name if everything comes from one file. */
function baseName() {
  const ids = new Set(state.pages.map((p) => p.sourceId).filter(Boolean));
  if (ids.size === 1) return stripExt(state.sources.get([...ids][0]).name);
  return ids.size ? 'merged' : 'document';
}

function setScopeControls(prefix) {
  const total = state.pages.length;
  const sel = state.selection.size;
  $(`#${prefix}-count-all`).textContent = `(${total})`;
  $(`#${prefix}-count-sel`).textContent = sel ? `(${sel})` : '(none selected)';
  const selectedRadio = $(`#${prefix}-scope-selected`);
  selectedRadio.disabled = sel === 0;
  // Clicking a page selects it, so a selection is often incidental: default to everything.
  selectedRadio.form.elements[`${prefix}-scope`].value = 'all';
}

function showFolderOption(dialog) {
  for (const el of dialog.querySelectorAll('[data-needs-folder]')) el.hidden = !supportsFolderPicker;
}

/** Report a failure unless the person just cancelled a file picker. */
function reportError(what, err) {
  if (err?.name === 'AbortError') return;
  console.error(err);
  toast(`${what}: ${err?.message ?? err}`, { type: 'error' });
}

// ---- Save PDF ----

const saveDlg = $('#dlg-save');
const saveForm = saveDlg.querySelector('form');
const SAVE_DEFAULTS = { pnOn: false, pnFormat: 'n', pnPos: 'bottom-center', pnStart: 1, pnSize: 10 };

/** Open the Save dialog; with sign, ready to sign the PDF with a certificate. */
export function openSaveDialog({ sign = false } = {}) {
  if (!state.pages.length) return;
  const p = prefs.get('save', SAVE_DEFAULTS);
  $('#save-name').value = `${baseName()}${baseName() === 'merged' ? '' : '-edited'}.pdf`;
  $('#pn-on').checked = p.pnOn;
  $('#pn-format').value = p.pnFormat;
  $('#pn-pos').value = p.pnPos;
  $('#pn-start').value = p.pnStart;
  $('#pn-size').value = p.pnSize;
  setScopeControls('save');
  openSignOptions(sign);
  saveDlg.showModal();
  const name = $('#save-name');
  name.focus();
  name.setSelectionRange(0, name.value.length - 4);
}

saveForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const all = saveForm.elements['save-scope'].value !== 'selected';
  const pages = all ? state.pages.slice() : selectedPages();
  const name = withExt($('#save-name').value, '.pdf');
  const pn = {
    pnOn: $('#pn-on').checked,
    pnFormat: $('#pn-format').value,
    pnPos: $('#pn-pos').value,
    pnStart: Math.max(0, Math.floor(Number($('#pn-start').value) || 1)),
    pnSize: Math.min(48, Math.max(6, Number($('#pn-size').value) || 10)),
  };
  prefs.set('save', pn);
  const options = {
    title: $('#meta-title').value.trim(),
    author: $('#meta-author').value.trim(),
    pageNumbers: pn.pnOn ? { format: pn.pnFormat, position: pn.pnPos, start: pn.pnStart, size: pn.pnSize } : null,
  };
  let signing = null;
  if ($('#sign-on').checked) {
    signing = await prepareSigning(pages);
    if (!signing) return; // the problem is shown in the dialog
  }
  let handle;
  try {
    handle = await pickSaveLocation(name, 'PDF document', 'application/pdf', '.pdf');
  } catch {
    return; // picker cancelled: leave the dialog open
  }
  saveDlg.close('ok');
  const saved = await savePdf(pages, name, handle, options, signing);
  if (saved && all) state.dirty = false;
});

/** Create the PDF and save it. signing: { signer, options } to sign it first. */
async function savePdf(pages, name, handle, options = {}, signing = null) {
  try {
    const bytes = await withBusy(`Creating ${name}…`, async (progress) => {
      if (!signing) return buildPdf(pages, { ...options, onProgress: progress });
      const doc = await assemblePdf(pages, { ...options, onProgress: (f) => progress(f * 0.8) });
      progress(0.9, isCardSigner(signing.signer) ? 'Signing with your card… If Windows asks for your PIN, enter it in its window.' : 'Signing…');
      return signPdf(doc, signing.signer, signing.options);
    });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    if (handle) await writeToHandle(handle, blob);
    else downloadBlob(blob, name);
    const what = signing ? 'Signed and saved' : 'Saved';
    toast(`${what} ${handle?.name ?? name} · ${plural(pages.length, 'page')} · ${formatBytes(blob.size)}`, { type: 'success' });
    return true;
  } catch (err) {
    if (err?.code === 'cancelled') toast('Signing was cancelled, so the PDF was not saved.');
    else reportError(signing ? "Couldn't sign the PDF" : "Couldn't create the PDF", err);
    return false;
  }
}

// ---- Digital signature (part of the Save dialog) ----

const SIGN_DEFAULTS = { cert: '', visible: 'last', position: 'bottom-right', reason: '', location: '', place: null };
const signEls = {
  on: $('#sign-on'),
  group: $('#sign-group'),
  options: $('#sign-options'),
  list: $('#cert-list'),
  file: $('#cert-file'),
  pfx: $('#pfx-file'),
  password: $('#pfx-password'),
  visible: $('#sign-visible'),
  position: $('#sign-pos'),
  reason: $('#sign-reason'),
  location: $('#sign-location'),
  error: $('#sign-error'),
  ok: $('#save-ok'),
};
// status: idle | loading | ready | unsupported | error
let certs = { status: 'idle', list: [], message: '' };
let certsRequest = 0;
let chosen = null; // the certificate picked in the list, kept while it reloads

function openSignOptions(sign) {
  const p = prefs.get('sign', SIGN_DEFAULTS);
  signEls.on.checked = sign;
  signEls.group.open = sign;
  signEls.visible.value = p.visible;
  signEls.position.value = p.position;
  signEls.reason.value = p.reason;
  signEls.location.value = p.location;
  signEls.password.value = '';
  showSignError(null);
  // Look again each time: a card may have been inserted since.
  if (sign && certs.status !== 'loading') loadCertificates();
  syncSignControls();
}

function syncSignControls() {
  const on = signEls.on.checked;
  signEls.options.hidden = !on;
  signEls.ok.querySelector('use').setAttribute('href', on ? '#i-pen' : '#i-download');
  signEls.ok.querySelector('span').textContent = on ? 'Sign and save' : 'Save';
  const custom = signEls.visible.value === 'custom';
  signEls.position.disabled = signEls.visible.value === 'none';
  $('#sign-pos-field').hidden = custom;
  $('#place-field').hidden = !custom;
  $('#place-summary').textContent = placeSummary();
  signEls.file.hidden = chosenCertificate() !== 'file';
  if (on && certs.status === 'idle') loadCertificates();
}

const chosenCertificate = () => signEls.list.querySelector('input[name="sign-cert"]:checked')?.value ?? null;

function showSignError(message) {
  signEls.error.hidden = !message;
  signEls.error.textContent = message ?? '';
  if (message) signEls.error.scrollIntoView({ block: 'nearest' });
}

async function loadCertificates() {
  const request = ++certsRequest;
  certs = { status: 'loading', list: [], message: '' };
  renderCertificates();
  try {
    const list = await listCertificates();
    if (request !== certsRequest) return;
    certs = { status: 'ready', list: sortCertificates(list), message: '' };
  } catch (err) {
    if (request !== certsRequest) return;
    const unsupported = err.code === 'unsupported' || err.code === 'unavailable';
    certs = { status: unsupported ? 'unsupported' : 'error', list: [], message: err.message };
  }
  renderCertificates();
}

const isCurrent = (c, now = Date.now()) => Date.parse(c.notBefore) <= now && now <= Date.parse(c.notAfter);
const PURPOSE_ORDER = { signing: 0, any: 1, authentication: 2 };

/** Usable certificates first, signing certificates (the DNIe's FIRMA one) before authentication ones. */
function sortCertificates(list) {
  return list.slice().sort((a, b) =>
    Number(isCurrent(b)) - Number(isCurrent(a)) ||
    PURPOSE_ORDER[a.purpose] - PURPOSE_ORDER[b.purpose] ||
    a.name.localeCompare(b.name));
}

const BADGES = { dnie: 'DNIe', card: 'Card', software: 'This PC' };
const formatDay = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function describeCertificate(c) {
  const now = Date.now();
  const purpose =
    c.purpose === 'signing' ? 'For signing' :
    c.purpose === 'authentication' ? (c.kind === 'dnie' ? 'For logging in (use the signing one for documents)' : 'For logging in') : '';
  const validity =
    now > Date.parse(c.notAfter) ? `Expired ${formatDay(c.notAfter)}` :
    now < Date.parse(c.notBefore) ? `Valid from ${formatDay(c.notBefore)}` :
    `Valid until ${formatDay(c.notAfter)}`;
  return [purpose, `Issued by ${c.issuer}`, validity].filter(Boolean).join(' · ');
}

function renderCertificates() {
  const box = signEls.list;
  box.replaceChildren();
  if (certs.status === 'loading' || certs.status === 'unsupported' || certs.status === 'error') {
    const note = document.createElement('div');
    note.className = `cert-status${certs.status === 'loading' ? '' : ' error'}`;
    note.textContent = certs.status === 'loading' ? 'Looking for certificates…' : certs.message;
    box.append(note);
    if (certs.status !== 'error') {
      syncSignControls();
      return;
    }
  } else if (!certs.list.length) {
    const note = document.createElement('div');
    note.className = 'cert-status';
    note.textContent = 'No certificates for signing were found in Windows. Install yours, insert your ID card and click Refresh, or use a certificate file.';
    box.append(note);
  }

  const saved = prefs.get('sign', SIGN_DEFAULTS).cert;
  const usable = certs.list.filter((c) => isCurrent(c));
  const pick =
    [chosen, saved].find((id) => id && (id === 'file' || usable.some((c) => c.id === id))) ??
    usable.find((c) => c.purpose !== 'authentication')?.id ?? usable[0]?.id ?? null;

  const choices = [
    ...certs.list.map((c) => ({ value: c.id, name: c.name, badge: BADGES[c.kind], dnie: c.kind === 'dnie', detail: describeCertificate(c), disabled: !isCurrent(c) })),
    { value: 'file', name: 'Certificate file (.pfx or .p12)', detail: 'A certificate saved as a file, such as a backup copy of yours.' },
  ];
  for (const choice of choices) {
    const label = document.createElement('label');
    label.className = 'choice';
    label.innerHTML = `<input type="radio" name="sign-cert"><div><strong><span class="cert-name"></span></strong><span class="cert-detail"></span></div>`;
    const input = label.querySelector('input');
    input.value = choice.value;
    input.disabled = Boolean(choice.disabled);
    input.checked = choice.value === pick;
    label.querySelector('.cert-name').textContent = choice.name;
    label.querySelector('.cert-detail').textContent = choice.detail;
    label.title = choice.name;
    if (choice.badge) {
      const badge = document.createElement('span');
      badge.className = `badge${choice.dnie ? ' dnie' : ''}`;
      badge.textContent = choice.badge;
      label.querySelector('strong').append(badge);
    }
    box.append(label);
  }
  syncSignControls();
}

/** Check the signature settings. Resolves to { signer, options }, or null after showing what's wrong. */
async function prepareSigning(pages) {
  showSignError(null);
  if (certs.status === 'loading') return failSigning('Wait a moment: PDF Tool is still looking for certificates.');
  if (certs.status === 'unsupported') return failSigning(certs.message);
  const choice = chosenCertificate();
  if (!choice) return failSigning('Choose the certificate to sign with.');

  const visible = signEls.visible.value;
  let place = null;
  if (visible === 'custom') {
    const index = placedPageIndex(pages);
    if (index < 0) {
      return failSigning(placement ? 'The page you chose for the signature isn’t among the pages being saved. Choose its place again.' : 'Choose where the signature goes.');
    }
    place = { page: index, x: placement.x, y: placement.y, scale: placement.scale };
  }

  let signer;
  if (choice === 'file') {
    const file = signEls.pfx.files[0];
    if (!file) return failSigning('Choose the certificate file (.pfx or .p12).');
    signEls.ok.disabled = true;
    try {
      signer = await openCertificateFile(file, signEls.password.value);
    } catch (err) {
      return failSigning(err.message);
    } finally {
      signEls.ok.disabled = false;
    }
  } else {
    signer = certs.list.find((c) => c.id === choice);
  }
  if (Date.now() > Date.parse(signer.notAfter)) return failSigning(`This certificate expired on ${formatDay(signer.notAfter)}.`);
  if (Date.now() < Date.parse(signer.notBefore)) return failSigning(`This certificate isn't valid until ${formatDay(signer.notBefore)}.`);

  const options = {
    visible,
    position: signEls.position.value,
    place,
    reason: signEls.reason.value.trim(),
    location: signEls.location.value.trim(),
  };
  const { place: _, ...remembered } = options;
  prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), ...remembered, cert: choice });
  return { signer, options };
}

function failSigning(message) {
  signEls.group.open = true;
  showSignError(message);
  return null;
}

signEls.on.addEventListener('change', () => {
  if (signEls.on.checked) signEls.group.open = true;
  showSignError(null);
  syncSignControls();
});
signEls.visible.addEventListener('change', () => {
  syncSignControls();
  if (signEls.visible.value === 'custom' && placedPageIndex(pagesToSave()) < 0) openPlacement();
});
// The pages being saved decide which page numbers the chosen place refers to.
saveForm.addEventListener('change', (e) => {
  if (e.target.name === 'save-scope') syncSignControls();
});
signEls.list.addEventListener('change', () => {
  chosen = chosenCertificate();
  showSignError(null);
  syncSignControls();
});
$('#sign-refresh').addEventListener('click', loadCertificates);
saveDlg.addEventListener('close', () => {
  // Don't keep a certificate file's password around.
  signEls.password.value = '';
});

// ---- Placing the signature ----

const placeEls = {
  dlg: $('#dlg-place'),
  stage: $('#place-stage'),
  sheet: $('#place-sheet'),
  box: $('#place-box'),
  svg: $('#place-svg'),
  handle: $('#place-handle'),
  page: $('#place-page'),
  prev: $('#place-prev'),
  next: $('#place-next'),
};
const placeForm = placeEls.dlg.querySelector('form');
let placement = null; // { pageId, x, y, scale } chosen in this session
let placing = null; // the dialog's working state while it is open
let placeToken = 0;

const pagesToSave = () => (saveForm.elements['save-scope'].value === 'selected' ? selectedPages() : state.pages);
const placedPageIndex = (pages) => (placement ? pages.findIndex((p) => p.id === placement.pageId) : -1);

function placeSummary() {
  if (!placement) return 'Choose…';
  const pages = pagesToSave();
  const i = placedPageIndex(pages);
  return i < 0 ? 'Choose again…' : `Page ${i + 1} of ${pages.length}`;
}

/** Name to show in the preview: the chosen certificate's holder, when known. */
function previewName() {
  const cert = certs.list.find((c) => c.id === chosenCertificate());
  return cert ? cert.name : 'Your name';
}

function openPlacement() {
  const pages = pagesToSave();
  if (!pages.length) return;
  const index = placedPageIndex(pages);
  const start = placement ?? prefs.get('sign', SIGN_DEFAULTS).place;
  const layout = stampLayout({ name: previewName(), reason: signEls.reason.value.trim(), location: signEls.location.value.trim() });
  placing = { pages, index: index < 0 ? pages.length - 1 : index, layout, x: start?.x, y: start?.y, scale: start?.scale ?? 1 };
  placeEls.dlg.showModal();
  showPlacementPage(); // sizes the box before its first await, so the text below can be measured
  drawPreviewStamp(layout);
  placeEls.box.focus();
}

/** Show the page being placed on, scaled to fit, with the signature box over it. */
async function showPlacementPage() {
  const token = ++placeToken;
  const { pages, index } = placing;
  const page = pages[index];
  placeEls.page.textContent = `Page ${index + 1} of ${pages.length}`;
  placeEls.prev.disabled = index === 0;
  placeEls.next.disabled = index === pages.length - 1;

  const [vw, vh] = visualSize(page);
  const fit = Math.max(0.05, Math.min((placeEls.stage.clientWidth - 32) / vw, (placeEls.stage.clientHeight - 32) / vh));
  Object.assign(placing, { vw, vh, k: fit });
  if (placing.x == null) Object.assign(placing, cornerPlace('bottom-right', vw, vh, placing.layout.h));
  placeEls.sheet.style.width = `${vw * fit}px`;
  placeEls.sheet.style.height = `${vh * fit}px`;
  placeEls.sheet.querySelector('canvas')?.remove();
  updatePlacementBox();

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  try {
    const canvas = await renderPage(page, { scale: fit * dpr, rotation: page.rotation });
    if (token !== placeToken) return;
    placeEls.sheet.querySelector('canvas')?.remove();
    placeEls.sheet.prepend(canvas);
  } catch (err) {
    if (token === placeToken) reportError("Couldn't show this page", err);
  }
}

/** Keep the box on the page, then draw it. Positions are fractions of the displayed page. */
function updatePlacementBox() {
  const p = placing;
  p.scale = clamp(p.scale, STAMP_SCALE.min, Math.min(STAMP_SCALE.max, p.vw / p.layout.w, p.vh / p.layout.h));
  const w = p.layout.w * p.scale;
  const h = p.layout.h * p.scale;
  p.x = clamp(p.x, 0, 1 - w / p.vw);
  p.y = clamp(p.y, 0, 1 - h / p.vh);
  Object.assign(placeEls.box.style, {
    left: `${p.x * p.vw * p.k}px`,
    top: `${p.y * p.vh * p.k}px`,
    width: `${w * p.k}px`,
    height: `${h * p.k}px`,
  });
}

/** An SVG copy of the stamp that will go into the PDF. */
function drawPreviewStamp(layout) {
  const { w, h } = layout;
  placeEls.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  placeEls.svg.innerHTML =
    `<rect width="3" height="${h}" fill="#2f6fed"/>` +
    `<rect x="0.3" y="0.3" width="${w - 0.6}" height="${h - 0.6}" fill="none" stroke="#8c99ad" stroke-width="0.6"/>` +
    layout.lines.map((l) =>
      `<text x="${layout.x}" y="${(h - l.baseline).toFixed(2)}" font-size="${l.size}"${l.bold ? ' font-weight="bold"' : ''} fill="#1a1c24">${escapeHtml(l.text)}</text>`,
    ).join('');
  // Long names are made smaller in the PDF; squeeze them here too.
  const room = w - layout.x - 7;
  for (const text of placeEls.svg.querySelectorAll('text')) {
    if (text.getComputedTextLength() > room) {
      text.setAttribute('textLength', room);
      text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
  }
}

let drag = null;

function startDrag(e, resize) {
  const r = placeEls.box.getBoundingClientRect();
  drag = { resize, dx: e.clientX - r.left, dy: e.clientY - r.top, left: r.left, top: r.top };
  placeEls.box.setPointerCapture(e.pointerId);
  placeEls.box.focus();
}

placeEls.box.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  startDrag(e, e.target === placeEls.handle);
});
// Clicking the page moves the box there; keep the button down to go on dragging it.
placeEls.sheet.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !placing) return;
  e.preventDefault();
  const sheet = placeEls.sheet.getBoundingClientRect();
  const { k, layout, scale, vw, vh } = placing;
  placing.x = (e.clientX - sheet.left - (layout.w * scale * k) / 2) / (vw * k);
  placing.y = (e.clientY - sheet.top - (layout.h * scale * k) / 2) / (vh * k);
  updatePlacementBox();
  startDrag(e, false);
});
placeEls.box.addEventListener('pointermove', (e) => {
  if (!drag || !placing) return;
  const { k, layout, vw, vh } = placing;
  if (drag.resize) {
    // Keep the top-left corner where it is and the stamp's proportions.
    const byX = e.clientX - drag.left;
    const byY = (e.clientY - drag.top) * (layout.w / layout.h);
    placing.scale = (byX + byY) / 2 / (layout.w * k);
  } else {
    const sheet = placeEls.sheet.getBoundingClientRect();
    placing.x = (e.clientX - drag.dx - sheet.left) / (vw * k);
    placing.y = (e.clientY - drag.dy - sheet.top) / (vh * k);
  }
  updatePlacementBox();
});
const endDrag = () => (drag = null);
placeEls.box.addEventListener('pointerup', endDrag);
placeEls.box.addEventListener('pointercancel', endDrag);

placeEls.box.addEventListener('keydown', (e) => {
  if (!placing) return;
  const step = e.shiftKey ? 0.05 : 0.01;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[e.key]) {
    placing.x += moves[e.key][0];
    placing.y += moves[e.key][1];
  } else if (e.key === '+' || e.key === '=') placing.scale += 0.1;
  else if (e.key === '-') placing.scale -= 0.1;
  else if (e.key === 'Enter') placeForm.requestSubmit();
  else return;
  e.preventDefault();
  updatePlacementBox();
});

function placementStep(delta) {
  const index = placing.index + delta;
  if (index < 0 || index >= placing.pages.length) return;
  placing.index = index;
  showPlacementPage();
}
placeEls.prev.addEventListener('click', () => placementStep(-1));
placeEls.next.addEventListener('click', () => placementStep(1));

placeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const { pages, index, x, y, scale } = placing;
  placement = { pageId: pages[index].id, x, y, scale };
  // Remember the spot (not the page) for next time.
  prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), place: { x, y, scale } });
  placeEls.dlg.close('ok');
  showSignError(null);
  syncSignControls();
});
placeEls.dlg.addEventListener('close', () => {
  placeToken++;
  drag = null;
  placing = null;
  placeEls.sheet.querySelector('canvas')?.remove();
  // Cancelled without ever choosing: don't leave "Where I choose" selected with no place.
  if (!placement && signEls.visible.value === 'custom') {
    signEls.visible.value = 'last';
    syncSignControls();
  }
});
$('#place-open').addEventListener('click', openPlacement);
window.addEventListener('resize', () => {
  if (placing) showPlacementPage();
});

/** Save just the selected pages as a new PDF. Call from a click or key press. */
export async function extractSelected() {
  const indices = selectedIndices();
  if (!indices.length) return;
  const label = labelForFile(describePages(indices));
  const name = withExt(label.length <= 40 ? `${baseName()}-pages-${label}` : `${baseName()}-extract`, '.pdf');
  let handle;
  try {
    handle = await pickSaveLocation(name, 'PDF document', 'application/pdf', '.pdf');
  } catch {
    return;
  }
  await savePdf(selectedPages(), name, handle);
}

// ---- Split ----

const splitDlg = $('#dlg-split');
const splitForm = splitDlg.querySelector('form');

export function openSplitDialog() {
  const total = state.pages.length;
  if (total < 2) {
    toast('Add at least two pages to split.');
    return;
  }
  $('#split-total').textContent = plural(total, 'page');
  $('#split-prefix').value = baseName();
  const canUseSelection = selectedIndices().some((i) => i > 0);
  const selectedRadio = splitForm.querySelector('input[name="split-mode"][value="selected"]');
  selectedRadio.disabled = !canUseSelection;
  if (selectedRadio.checked && !canUseSelection) splitForm.elements['split-mode'].value = 'every';
  showFolderOption(splitDlg);
  if (!supportsFolderPicker) splitForm.elements['split-out'].value = 'zip';
  updateSplitPreview();
  splitDlg.showModal();
}

function currentSplit() {
  const mode = splitForm.elements['split-mode'].value;
  return planSplit(mode, { n: $('#split-n').value, ranges: $('#split-ranges').value, selected: selectedIndices() }, state.pages.length);
}

const splitFileName = (prefix, part) => `${prefix}_${labelForFile(part.label)}.pdf`;

function updateSplitPreview() {
  const box = $('#split-preview');
  const plan = currentSplit();
  $('#split-ok').disabled = Boolean(plan.error);
  if (plan.error) {
    box.innerHTML = `<div class="summary error">${escapeHtml(plan.error)}</div>`;
    return;
  }
  const prefix = sanitizeFileName($('#split-prefix').value, 'part');
  const shown = plan.parts.slice(0, 60);
  box.innerHTML =
    `<div class="summary">Creates ${plural(plan.parts.length, 'file')}</div><ol>` +
    shown.map((p) => `<li>${escapeHtml(splitFileName(prefix, p))} <span class="muted">· ${plural(p.indices.length, 'page')}</span></li>`).join('') +
    (plan.parts.length > shown.length ? `<li class="muted">…and ${plan.parts.length - shown.length} more</li>` : '') +
    '</ol>';
}

splitForm.addEventListener('input', updateSplitPreview);
splitForm.addEventListener('change', updateSplitPreview);
// Typing into a mode's own field selects that mode.
for (const [field, mode] of [['#split-n', 'every'], ['#split-ranges', 'ranges']]) {
  $(field).addEventListener('focus', () => {
    splitForm.elements['split-mode'].value = mode;
    updateSplitPreview();
  });
}

splitForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const plan = currentSplit();
  if (plan.error) return;
  const toFolder = splitForm.elements['split-out'].value === 'folder';
  let dir = null;
  if (toFolder) {
    try {
      dir = await pickFolder();
    } catch (err) {
      reportError("Couldn't open the folder", err);
      return;
    }
  }
  splitDlg.close('ok');
  const prefix = sanitizeFileName($('#split-prefix').value, 'part');
  const pages = state.pages.slice();
  try {
    await withBusy('Splitting…', async (progress) => {
      const files = [];
      for (let k = 0; k < plan.parts.length; k++) {
        progress((k / plan.parts.length) * 0.9, `Creating file ${k + 1} of ${plan.parts.length}…`);
        const bytes = await buildPdf(plan.parts[k].indices.map((i) => pages[i]));
        files.push({ name: splitFileName(prefix, plan.parts[k]), blob: new Blob([bytes], { type: 'application/pdf' }) });
      }
      uniqueNames(files);
      await deliverFiles(files, dir, `${prefix}_split.zip`, progress);
    });
    toast(`Split into ${plural(plan.parts.length, 'file')}${dir ? ` in “${dir.name}”` : ''}`, { type: 'success' });
  } catch (err) {
    reportError("Couldn't split the PDF", err);
  }
});

/** Write several files into a folder, or download them (as a ZIP when there's more than one). */
async function deliverFiles(files, dir, zipName, progress) {
  if (dir) {
    progress(0.9, 'Saving files…');
    await writeFilesToFolder(dir, files, (f) => progress(0.9 + f * 0.1));
  } else if (files.length === 1) {
    downloadBlob(files[0].blob, files[0].name);
  } else {
    progress(0.9, 'Packing ZIP file…');
    downloadBlob(await zipFiles(files, (f) => progress(0.9 + f * 0.1)), zipName);
  }
}

// ---- Save as images ----

const imgDlg = $('#dlg-images');
const imgForm = imgDlg.querySelector('form');
const IMG_DEFAULTS = { format: 'png', dpi: '150', quality: 90 };

export function openImagesDialog() {
  if (!state.pages.length) return;
  const p = prefs.get('images', IMG_DEFAULTS);
  $('#img-format').value = p.format;
  $('#img-dpi').value = p.dpi;
  $('#img-quality').value = p.quality;
  $('#img-prefix').value = baseName();
  setScopeControls('img');
  showFolderOption(imgDlg);
  if (!supportsFolderPicker) imgForm.elements['img-out'].value = 'zip';
  syncImageFields();
  imgDlg.showModal();
}

function syncImageFields() {
  $('#img-quality-field').hidden = $('#img-format').value !== 'jpeg';
  $('#img-quality-out').textContent = $('#img-quality').value;
}
imgForm.addEventListener('input', syncImageFields);

imgForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const selectedOnly = imgForm.elements['img-scope'].value === 'selected';
  const indices = selectedOnly ? selectedIndices() : state.pages.map((_, i) => i);
  const settings = { format: $('#img-format').value, dpi: $('#img-dpi').value, quality: Number($('#img-quality').value) };
  prefs.set('images', settings);
  const ext = settings.format === 'jpeg' ? '.jpg' : '.png';
  const prefix = sanitizeFileName($('#img-prefix').value, 'page');
  const digits = String(state.pages.length).length;
  const names = indices.map((i) => `${prefix}_page-${String(i + 1).padStart(digits, '0')}${ext}`);

  // Ask where to save before the (possibly slow) rendering, while the click still counts.
  let handle = null;
  let dir = null;
  try {
    if (indices.length === 1) {
      const mime = settings.format === 'jpeg' ? 'image/jpeg' : 'image/png';
      handle = await pickSaveLocation(names[0], `${ext.slice(1).toUpperCase()} image`, mime, ext);
    } else if (imgForm.elements['img-out'].value === 'folder') {
      dir = await pickFolder();
    }
  } catch (err) {
    reportError("Couldn't open the save location", err);
    return;
  }
  imgDlg.close('ok');
  const pages = indices.map((i) => state.pages[i]);
  try {
    await withBusy('Rendering pages…', async (progress) => {
      const blobs = await renderImages(pages, {
        format: settings.format,
        dpi: Number(settings.dpi),
        quality: settings.quality / 100,
        onProgress: (f) => progress(f * 0.9, `Rendering page ${Math.min(pages.length, Math.floor(f * pages.length) + 1)} of ${pages.length}…`),
      });
      const files = blobs.map((blob, k) => ({ name: names[k], blob }));
      if (handle) await writeToHandle(handle, files[0].blob);
      else await deliverFiles(files, dir, `${prefix}_images.zip`, progress);
    });
    toast(`Saved ${plural(pages.length, 'image')}`, { type: 'success' });
  } catch (err) {
    reportError("Couldn't save the images", err);
  }
});

// ---- Preview ----

const pv = {
  dlg: $('#dlg-preview'),
  wrap: $('#pv-wrap'),
  title: $('#pv-title'),
  sub: $('#pv-sub'),
  prev: $('#pv-prev'),
  next: $('#pv-next'),
};
let previewId = null;
let previewToken = 0;

export function openPreview(id) {
  previewId = id;
  if (!pv.dlg.open) {
    pv.wrap.replaceChildren();
    pv.dlg.showModal();
  }
  renderPreview();
}

function describePage(page) {
  const turned = page.rotation ? ` · rotated ${page.rotation}°` : '';
  if (page.type === 'blank') return `Blank page${turned}`;
  const src = state.sources.get(page.sourceId);
  if (page.type === 'image') return `${src.name} (image)${turned}`;
  return `${src.name} · page ${page.index + 1} of ${src.pageCount}${turned}`;
}

async function renderPreview() {
  const i = indexOfPage(previewId);
  if (i < 0) {
    pv.dlg.close();
    return;
  }
  const page = state.pages[i];
  pv.title.textContent = `Page ${i + 1} of ${state.pages.length}`;
  pv.sub.textContent = describePage(page);
  pv.prev.disabled = i === 0;
  pv.next.disabled = i === state.pages.length - 1;

  const token = ++previewToken;
  const box = pv.wrap.getBoundingClientRect();
  const [vw, vh] = visualSize(page);
  const fit = Math.max(0.05, Math.min(box.width / vw, box.height / vh));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  try {
    const canvas = await renderPage(page, { scale: fit * dpr, rotation: page.rotation });
    if (token !== previewToken) return;
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;
    pv.wrap.replaceChildren(canvas);
  } catch (err) {
    if (token === previewToken) reportError("Couldn't show this page", err);
  }
}

function previewStep(delta) {
  const i = indexOfPage(previewId) + delta;
  if (i < 0 || i >= state.pages.length) return;
  previewId = state.pages[i].id;
  renderPreview();
}

function previewRotate(delta) {
  actions.rotate(delta, [previewId]);
  renderPreview();
}

function previewDelete() {
  const i = indexOfPage(previewId);
  const neighbour = state.pages[i + 1] ?? state.pages[i - 1];
  actions.remove([previewId]);
  if (!neighbour) {
    pv.dlg.close();
    return;
  }
  previewId = neighbour.id;
  renderPreview();
}

pv.prev.addEventListener('click', () => previewStep(-1));
pv.next.addEventListener('click', () => previewStep(1));
$('#pv-rotl').addEventListener('click', () => previewRotate(-90));
$('#pv-rotr').addEventListener('click', () => previewRotate(90));
$('#pv-delete').addEventListener('click', previewDelete);
$('#pv-close').addEventListener('click', () => pv.dlg.close());
pv.dlg.addEventListener('click', (e) => {
  if (e.target === pv.dlg || e.target.id === 'pv-stage' || e.target === pv.wrap) pv.dlg.close();
});
pv.dlg.addEventListener('keydown', (e) => {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp') previewStep(-1);
  else if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') previewStep(1);
  else if (key === 'r') previewRotate(e.shiftKey ? -90 : 90);
  else if (key === 'l') previewRotate(-90);
  else if (key === 'Delete') previewDelete();
  else return;
  e.preventDefault();
});
pv.dlg.addEventListener('close', () => {
  previewToken++;
  pv.wrap.replaceChildren();
});
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  if (pv.dlg.open) resizeTimer = setTimeout(renderPreview, 150);
});

// ---- Shortcuts ----

export const openHelp = () => $('#dlg-help').showModal();
