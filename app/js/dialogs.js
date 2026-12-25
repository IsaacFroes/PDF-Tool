// The Save, Split, Save-as-images and Preview dialogs.

import {
  state, selectedPages, indexOfPage, pageById, commit, notify, subscribe, undo, undoPage, redoPage, canUndoPage, canRedoPage,
} from './store.js';
import * as actions from './actions.js';
import { buildPdf, assemblePdf, planSplit, labelForFile, renderImages } from './export.js';
import {
  listCertificates, openCertificateFile, checkCertificate, signPdf, isCardSigner, emptySignatureFields,
  addSignatureFields, signatureStamps, DEFAULT_TSA, stampItems, stampLayout, stampSvg, defaultSpot, fitSpot, spotBeside, spotCovers, STAMP_DEFAULTS, STAMP_SIZE,
  stampLanguage,
} from './sign.js';
import { allValues, annotsLeft, copiedField, fieldBoxes, fillPdf, pageFields, placeBox, signaturePlaces, withFieldValue } from './forms.js';
import { formLayer, isTyping, updateLayer } from './form-layer.js';
import { eraserCanvas, eraserHint, eraserKey, eraserPage, erasing, setErasing } from './eraser.js';
import { finishText, onWritingToggled, setWriting, writerHint, writerKey, writerPage, writing } from './writer.js';
import { itemBox, prepareItems } from './added.js';
import { t, tn, formatBytes, formatDay, formatNumber } from './i18n.js';
import { renderPage } from './render.js';
import { stampImage, stampImageForSigning, useImageFile, drawStampImage, clearStampImage } from './stamp-image.js';
import { visualSize } from './geometry.js';
import { decryptPdf, protectPdf } from './crypt.js';
import { Shrinker, SizeError } from './compress.js';
import { confirmDialog, toast, withBusy } from './ui.js';
import { openPhotoDialog } from './photo-dialog.js';
import {
  $, clamp, normAngle, prefs, escapeHtml, stripExt, sanitizeFileName, withExt, describePages, downloadBlob,
  pickSaveLocation, pickFolder, writeFilesToFolder, zipFiles, uniqueNames, supportsFolderPicker,
} from './util.js';

const selectedIndices = () => state.pages.flatMap((p, i) => (state.selection.has(p.id) ? [i] : []));

/** A sensible base file name: the source's name if everything comes from one file. */
function baseName() {
  const ids = new Set(state.pages.map((p) => p.sourceId).filter(Boolean));
  if (ids.size === 1) return stripExt(state.sources.get([...ids][0]).name);
  return ids.size ? t('merged') : t('document');
}

export function setScopeControls(prefix) {
  const total = state.pages.length;
  const sel = state.selection.size;
  $(`#${prefix}-count-all`).textContent = `(${total})`;
  $(`#${prefix}-count-sel`).textContent = sel ? `(${sel})` : t('(none selected)');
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

// ---- Rows of options in the Save and Split dialogs ----

/** What a row of options is set to, shown beside its name; set: it changes what is saved. */
function showValue(el, text, set) {
  el.textContent = text;
  el.classList.toggle('set', Boolean(set));
}

/** Open the row of options an element is in, and the one that row is in. */
function reveal(el) {
  for (let row = el.closest('details'); row; row = row.parentElement.closest('details')) row.open = true;
}

// ---- Save PDF ----

const saveDlg = $('#dlg-save');
const saveForm = saveDlg.querySelector('form');
const SAVE_DEFAULTS = { pnOn: false, pnFormat: 'n', pnPos: 'bottom-center', pnStart: 1, pnSize: 10 };

/**
 * Open the Save dialog; with sign, ready to sign the PDF with a certificate, and
 * with place, { page, widget }, in that empty signature field (see signableFields).
 */
export function openSaveDialog({ sign = false, place = null } = {}) {
  if (!state.pages.length) return;
  const p = prefs.get('save', SAVE_DEFAULTS);
  const base = baseName();
  $('#save-name').value = `${base === t('merged') ? base : t('{name}-edited', { name: base })}.pdf`;
  $('#pn-on').checked = p.pnOn;
  $('#pn-format').value = p.pnFormat;
  $('#pn-pos').value = p.pnPos;
  $('#pn-start').value = p.pnStart;
  $('#pn-size').value = p.pnSize;
  setScopeControls('save');
  for (const row of saveDlg.querySelectorAll('details')) row.open = false;
  saveProtect.reset(inheritedPassword(pagesToSave()));
  saveSize.reset();
  openSignOptions(sign);
  if (place) chooseField(place);
  renderOthers();
  updateSaveProtectNote();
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
  const maxSize = saveSize.chosen();
  if (maxSize === undefined) return; // the problem is shown in the dialog
  const password = saveProtect.chosen();
  if (password === undefined) return; // the problem is shown in the dialog
  const options = {
    title: $('#meta-title').value.trim(),
    author: $('#meta-author').value.trim(),
    pageNumbers: pn.pnOn ? { format: pn.pnFormat, position: pn.pnPos, start: pn.pnStart, size: pn.pnSize } : null,
    password,
    maxSize,
  };
  showOthersError(null);
  const fields = othersForSave(pages);
  let signing = null;
  if ($('#sign-on').checked) {
    signing = await prepareSigning(pages, options, fields);
    if (!signing) return; // the problem is shown in the dialog
  } else if (fields.length && keptSource(pages, options)?.signatures.certified) {
    showOthersError(t('This PDF is certified, which doesn’t allow adding signature fields to it.'));
    return;
  }
  let place;
  try {
    place = await pickSaveLocation(name, t('PDF document'), 'application/pdf', '.pdf');
  } catch {
    return; // picker cancelled: leave the dialog open
  }
  saveDlg.close('ok');
  const saved = await savePdf(pages, name, place, options, signing, signing ? [] : fields);
  if (saved && all) {
    state.dirty = false;
    notify(); // nothing is left to recover (see recovery.js)
  }
});

/**
 * Create the PDF and save it. place: from pickSaveLocation. options: { title, author, pageNumbers, password,
 * maxSize } (password: needed to open the PDF, or null for none; maxSize: see
 * sizeControls, or null for no limit); signing: { signer, options } to sign it
 * first; fields: empty signature fields to add when not signing (see signPdf).
 */
async function savePdf(pages, name, place, options = {}, signing = null, fields = []) {
  const notes = [];
  try {
    let shrunk = null;
    const bytes = await withBusy(t('Creating {name}…', { name }), async (progress) => {
      const made = await pdfToSave(pages, options, signing, progress);
      // Protected, then signed or given its signature fields.
      const finish = async (bytes) => {
        if (made.password) {
          progress(0.85, t('Protecting it with the password…'));
          bytes = await protectPdf(bytes, made.password);
        }
        if (!signing) return fields.length ? addSignatureFields(bytes, fields, made.unlockWith) : bytes;
        progress(0.9, isCardSigner(signing.signer) ? t('Signing with your card… If Windows asks for your PIN, enter it in its window.') : t('Signing…'));
        return signPdf(bytes, signing.signer, {
          ...signing.options,
          field: made.field ?? signing.options.field,
          unlockWith: made.unlockWith,
          onNote: (message) => notes.push(message),
          onTimestampError: (message) =>
            confirmDialog({
              title: t('No timestamp'),
              message: t('The signature is ready, but it couldn’t be timestamped. {reason}\n\nSave it without a timestamp? The signature is still valid; its time is then your computer’s.', { reason: message }),
              okText: t('Save without timestamp'),
            }),
        });
      };
      const max = options.maxSize;
      if (!max) return finish(made.bytes);
      if (made.kept?.signatures.count) {
        // Made smaller, it would be a new PDF, which can't keep the signatures.
        const out = await finish(made.bytes);
        if (out.length > max.bytes) {
          throw new Error(t('“{name}” is signed, and making it smaller would break its signatures. It is {size}, more than the {max} allowed.', { name: made.kept.name, size: formatBytes(out.length), max: max.label }));
        }
        return out;
      }
      shrunk = await fitToSize(made.bytes, max, finish, {
        progress,
        reserve: sizeReserve(signing, fields, made.password),
        // A page made into an image loses its form fields, the one to sign in included.
        allowPages: signing?.options.field || signing?.options.copiedPlace ? null : askPagesAsImages(name, max),
      });
      return shrunk.bytes;
    });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    if (place) await place.write(blob);
    else downloadBlob(blob, name);
    const params = { name: place?.name ?? name, pages: tn(pages.length, '{n} page', '{n} pages'), size: formatBytes(blob.size) };
    const saved = signing ? t('Signed and saved {name} · {pages} · {size}', params) : t('Saved {name} · {pages} · {size}', params);
    toast([saved, options.password && t('with a password'), shrunkNote(shrunk)].filter(Boolean).join(' · '), { type: 'success' });
    for (const note of notes) toast(note, { timeout: 15000 });
    return true;
  } catch (err) {
    if (err?.code === 'cancelled') toast(t('Signing was cancelled, so the PDF wasn’t saved.'));
    else if (err instanceof SizeError) toast(sizeErrorMessage(err, options.maxSize), { type: 'error', timeout: 20000 });
    else reportError(signing ? t('Couldn’t sign the PDF') : t('Couldn’t create the PDF'), err);
    return false;
  }
}

/**
 * The PDF to save, before it's protected, and signed or given signature
 * fields: { bytes, password, unlockWith, kept, field }. password: to protect it with,
 * or null; unlockWith: what opens it once protected (see signPdf); kept: the
 * file it is, when that's kept as it is (bytes then is that file, protection and
 * all, plus what was filled in); field: the one to sign in, when the PDF is a new one.
 */
async function pdfToSave(pages, options, signing, progress) {
  const password = options.password ?? null;
  const original = unchangedSource(pages, options);
  // Saved as it is, the file keeps everything in it, its signatures included. A
  // protected file is kept as it is only for its signatures: otherwise it gets
  // the AES-256 protection the Save dialog promises.
  if (original && keepsProtection(original, password) && (original.signatures.count || (signing && !original.protection))) {
    return { bytes: await readFilled(original, pages), password: null, unlockWith: original.protection?.crypt ?? '', kept: original };
  }
  let bytes;
  let field = null;
  if (original && !original.signatures.count && (original.protection || password || original.form?.widgets)) {
    // The same file, unprotected (and protected again later): only its protection
    // changes, or what its form was filled in with.
    bytes = await readFilled(original, pages);
    if (original.protection) bytes = await decryptPdf(bytes, original.protection.crypt);
  } else if (signing) {
    const doc = await assemblePdf(pages, { ...options, stamps: false, onProgress: (f) => progress(f * 0.8) });
    const place = signing.options.copiedPlace;
    if (place) {
      field = copiedField(doc, place.page, place.widget);
      if (!field) throw new Error(t('The signature field to sign in is no longer in the PDF.'));
    }
    bytes = await doc.save();
  } else {
    bytes = await buildPdf(pages, { ...options, onProgress: progress });
  }
  return { bytes, password, unlockWith: password ?? '', kept: null, field };
}

/**
 * The PDF file the pages are when they are all of its pages, in order and
 * unchanged, with no page numbers or properties to add. Otherwise null: saving
 * makes a new PDF, which can't carry the file's signatures. What was filled in
 * its form doesn't count as a change: it can be added to the file.
 */
function unchangedSource(pages, { pageNumbers, title, author } = {}) {
  if (!pages.length || pageNumbers || title || author) return null;
  const source = state.sources.get(pages[0].sourceId);
  if (source?.kind !== 'pdf' || source.raster || !source.file || pages.length !== source.pageCount) return null;
  const same = pages.every((p, i) => p.type === 'pdf' && p.sourceId === source.id && p.index === i && normAngle(p.rotation) === 0 && !p.erased && !p.added);
  // A form with fields missing from its list is put right in a new PDF, as programs
  // that repair it when opening it would break a certification made on top.
  if (source.form?.loose && !source.signatures.count) return null;
  return same ? source : null;
}

/**
 * Whether saving a file with password (null for none) keeps its own
 * protection: the same password, or none for either.
 */
function keepsProtection(source, password) {
  const own = source.protection ? source.protection.password : '';
  return own !== null && own === (password ?? '');
}

/**
 * The PDF file saved as it is, with its signatures: unchanged (see
 * unchangedSource) and with the same password (changes.password).
 */
function keptSource(pages, changes = {}) {
  const source = unchangedSource(pages, changes);
  return source && keepsProtection(source, changes.password ?? null) ? source : null;
}

/**
 * The PDF file the saved PDF is, objects and all: kept as it is (see
 * keptSource), or with another password when it has no signatures to lose.
 */
function sameFileSource(pages, changes = {}) {
  const source = unchangedSource(pages, changes);
  return source && (!source.signatures.count || keepsProtection(source, changes.password ?? null)) ? source : null;
}

async function readSource(source) {
  try {
    const bytes = new Uint8Array(await source.file.arrayBuffer());
    if (bytes.length === source.file.size) return bytes;
  } catch {
    /* the file was changed, moved or deleted since it was opened */
  }
  throw new Error(t('“{name}” changed since PDF Tool opened it. Open it again.', { name: source.name }));
}

/** The file with what was filled in on its pages, which adds to its bytes and so keeps its signatures. */
async function readFilled(source, pages) {
  const bytes = await readSource(source);
  const values = allValues(pages);
  return values ? fillPdf(source, bytes, values) : bytes;
}

// ---- Password (part of the Save and Split dialogs) ----

/**
 * The password of the protected PDFs the pages come from (the first one's, if
 * there are several), which the PDFs saved from them get unless it's changed:
 * '' when it isn't known (the PDF was opened with its permissions password),
 * null when none has one.
 */
function inheritedPassword(pages) {
  const source = protectedSource(pages);
  return source ? (source.protection.password ?? '') : null;
}

/** The first PDF the pages come from that needs a password to be opened. */
function protectedSource(pages) {
  for (const id of new Set(pages.map((p) => p.sourceId))) {
    const source = state.sources.get(id);
    if (source?.protection && source.protection.password !== '') return source;
  }
  return null;
}

/**
 * The password controls of a dialog, their ids starting with prefix: a box to
 * tick to require a password, the password twice, a note and errors.
 */
function passwordControls(prefix) {
  const els = {
    on: $(`#${prefix}-on`),
    fields: $(`#${prefix}-fields`),
    password: $(`#${prefix}-password`),
    repeat: $(`#${prefix}-repeat`),
    value: $(`#${prefix}-value`),
    show: $(`#${prefix}-show`),
    note: $(`#${prefix}-note`),
    error: $(`#${prefix}-error`),
  };
  const showError = (message) => {
    els.error.hidden = !message;
    els.error.textContent = message ?? '';
    if (message) {
      reveal(els.on);
      els.error.scrollIntoView({ block: 'nearest' });
    }
  };
  const sync = () => {
    els.fields.hidden = !els.on.checked;
    for (const input of [els.password, els.repeat]) input.type = els.show.checked ? 'text' : 'password';
    showValue(els.value, els.on.checked ? t('Yes') : t('No'), els.on.checked);
  };
  els.on.addEventListener('change', () => {
    showError(null);
    sync();
    if (els.on.checked) {
      reveal(els.on);
      (els.password.value ? els.repeat : els.password).focus();
    }
  });
  els.show.addEventListener('change', sync);
  for (const input of [els.password, els.repeat]) input.addEventListener('input', () => showError(null));

  return {
    /** Start with password ('' to type one), or null for none. */
    reset(password) {
      els.on.checked = password !== null;
      els.password.value = password ?? '';
      els.repeat.value = password ?? '';
      els.show.checked = false;
      if (password === '') reveal(els.on); // one to type: it isn't known
      showError(null);
      sync();
    },
    /** The password as typed so far, or null for none. */
    typed: () => (els.on.checked ? els.password.value : null),
    /** The password to protect with, null for none, or undefined after showing what's wrong. */
    chosen() {
      if (!els.on.checked) return null;
      if (!els.password.value) {
        showError(t('Type the password in both boxes, or untick the box to save without one.'));
        els.password.focus();
        return undefined;
      }
      if (els.password.value !== els.repeat.value) {
        showError(t('The two passwords aren’t the same. Type it again in both boxes.'));
        els.repeat.focus();
        return undefined;
      }
      return els.password.value;
    },
    /** Show a note, or none; warning: something will be lost. */
    note(text, warning = false) {
      els.note.hidden = !text;
      els.note.textContent = text;
      els.note.classList.toggle('warning', warning);
    },
    clear() {
      els.password.value = '';
      els.repeat.value = '';
    },
  };
}

/** What the password chosen means for the protected PDF the pages come from. */
function passwordNote(pages, typed) {
  const source = protectedSource(pages);
  if (!source) return '';
  const own = source.protection.password;
  if (typed === null) return t('“{name}” has a password. Without one, anyone will be able to open what you save.', { name: source.name });
  if (own === null) return typed ? '' : t('PDF Tool doesn’t know the password that opens “{name}”, as it was opened with its permissions password. Type a password, or untick the box.', { name: source.name });
  return typed === own ? t('The same password as “{name}”.', { name: source.name }) : '';
}

const saveProtect = passwordControls('protect');

function updateSaveProtectNote() {
  const pages = pagesToSave();
  const changes = formChanges();
  const original = unchangedSource(pages, changes);
  if (original?.signatures.count && !keptSource(pages, changes)) {
    saveProtect.note(t('“{name}” is signed. With another password it’s saved as a new PDF, which can’t keep its signatures.', { name: original.name }), true);
  } else {
    saveProtect.note(passwordNote(pages, changes.password));
  }
}

// ---- File size (part of the Save and Split dialogs) ----

const SIZE_DEFAULTS = { on: false, mb: 10 };

/**
 * The file size controls of a dialog, their ids starting with prefix: a box to
 * tick to keep PDFs under a maximum size, the size in MB, a note and errors.
 * The choice is remembered, for both dialogs. 1 MB is 1,000,000 bytes, so a
 * file fits whichever way a server counts its megabytes.
 */
function sizeControls(prefix) {
  const els = {
    value: $(`#${prefix}-value`),
    on: $(`#${prefix}-on`),
    fields: $(`#${prefix}-fields`),
    mb: $(`#${prefix}-mb`),
    error: $(`#${prefix}-error`),
  };
  const showError = (message) => {
    els.error.hidden = !message;
    els.error.textContent = message ?? '';
    if (message) {
      reveal(els.on);
      els.error.scrollIntoView({ block: 'nearest' });
    }
  };
  const label = (mb) => `${formatNumber(mb, { maximumFractionDigits: 2 })} MB`;
  const sync = () => {
    els.fields.hidden = !els.on.checked;
    const mb = Number(els.mb.value);
    showValue(els.value, !els.on.checked ? t('No limit') : mb > 0 ? t('Up to {size}', { size: label(mb) }) : t('Yes'), els.on.checked);
  };
  els.on.addEventListener('change', () => {
    showError(null);
    sync();
    if (els.on.checked) {
      reveal(els.on);
      els.mb.focus();
      els.mb.select();
    }
  });
  els.mb.addEventListener('input', () => {
    showError(null);
    sync();
  });

  return {
    reset() {
      const p = prefs.get('size', SIZE_DEFAULTS);
      els.on.checked = p.on;
      els.mb.value = p.mb;
      showError(null);
      sync();
    },
    /** The maximum chosen, { bytes, label }; null for none, or undefined after showing what's wrong. */
    chosen() {
      const mb = Number(els.mb.value);
      if (!els.on.checked) {
        prefs.set('size', { on: false, mb: mb >= 0.1 ? mb : prefs.get('size', SIZE_DEFAULTS).mb });
        return null;
      }
      if (!(mb >= 0.1)) {
        showError(t('Type the maximum size in MB, such as 10 or 2.5. It can’t be less than 0.1 MB.'));
        els.mb.focus();
        return undefined;
      }
      prefs.set('size', { on: true, mb });
      return { bytes: Math.floor(mb * 1e6), label: label(mb) };
    },
  };
}

const saveSize = sizeControls('size');

/**
 * finish(bytes) at most max.bytes long, making bytes smaller only as much as
 * needed for that: { bytes, from, how } (see Shrinker). finish adds what
 * comes after (a password, a signature), about reserve bytes; if that turns
 * out to be more, the PDF is made smaller again. Rejects with SizeError.
 */
async function fitToSize(bytes, max, finish, { progress, reserve = 0, allowPages = null }) {
  const shrinker = new Shrinker(bytes, { allowPages, onProgress: progress, labels: SHRINK_LABELS });
  let target = max.bytes - reserve;
  let added = reserve;
  for (let attempt = 0; ; attempt++) {
    let small;
    try {
      small = await shrinker.fit(target);
    } catch (err) {
      if (err instanceof SizeError) throw new SizeError(err.smallest + added);
      throw err;
    }
    const out = await finish(small.bytes);
    if (out.length <= max.bytes) return { bytes: out, from: bytes.length, how: small.how };
    added = out.length - small.bytes.length;
    if (attempt === 3) throw new SizeError(out.length);
    target = Math.min(target, max.bytes - added) - 4096 - Math.round(max.bytes * 0.005);
  }
}

const SHRINK_LABELS = {
  packing: t('Making it smaller…'),
  saving: t('Making it smaller…'),
  images: (i, n) => t('Making its images lighter ({n} of {total})…', { n: i, total: n }),
  pages: (i, n) => t('Turning page {n} of {total} into an image…', { n: i, total: n }),
};

/** About how much a password, a signature and signature fields add to a PDF. */
function sizeReserve(signing, fields, password) {
  let n = fields.length * 3000 + (password ? 4096 : 0);
  if (signing) {
    const o = signing.options;
    const signature = 2 * (o.tsa ? 24576 : 16384);
    n += signature + 16000 + (o.image?.bytes?.length ?? 0) + (o.fields?.length ?? 0) * 3000;
    if (o.ltv) n += 60000 + (o.tsa ? signature : 0);
  }
  return n;
}

/**
 * A question for Shrinker's allowPages: whether the pages of the PDF named
 * name may be made into images to fit max. With once, a shared answer: asked
 * once, for all the PDFs that need it.
 */
function askPagesAsImages(name, max, once = null) {
  const ask = (smallest) =>
    confirmDialog({
      title: t('Turn the pages into images?'),
      message: t('Even with its images made lighter, “{name}” is {size}, more than the {max} allowed.\n\nPDF Tool can still make it fit by turning each page into an image. The pages look the same, but their text can no longer be selected, searched or copied, and links, bookmarks and form fields are lost.', { name, size: formatBytes(smallest), max: max.label }),
      okText: t('Turn the pages into images'),
    });
  if (!once) return ask;
  return (smallest) => (once.answer ??= ask(smallest));
}

/** What making it smaller did, for the toast after saving; '' when nothing. */
function shrunkNote(shrunk) {
  if (!shrunk || shrunk.how === 'none') return '';
  const from = formatBytes(shrunk.from);
  return shrunk.how === 'pages' ? t('made smaller from {size}, its pages as images', { size: from }) : t('made smaller from {size}', { size: from });
}

function sizeErrorMessage(err, max) {
  const params = { name: err.file, max: max.label, size: formatBytes(err.smallest) };
  if (err.file) return t('PDF Tool can’t make “{name}” {max} or smaller: the smallest it can make it is {size}. Allow a larger size, or put fewer pages in each file.', params);
  return t('PDF Tool can’t make it {max} or smaller: the smallest it can make it is {size}. Allow a larger size, or save fewer pages.', params);
}

// ---- Digital signature (part of the Save dialog) ----

const SIGN_DEFAULTS = { cert: '', reason: '', location: '', show: STAMP_DEFAULTS, place: null, tsaOn: true, tsa: DEFAULT_TSA, ltv: true, stampLang: '' };
const signEls = {
  on: $('#sign-on'),
  title: $('#save-title'),
  options: $('#sign-options'),
  rows: $('#sign-rows'),
  start: $('#sign-start'),
  stop: $('#sign-stop'),
  more: $('#more-group'),
  cardHint: $('#sign-card-hint'),
  fileHint: $('#sign-file-hint'),
  refresh: $('#sign-refresh'),
  certHead: $('#sign-cert-head'),
  list: $('#cert-list'),
  file: $('#cert-file'),
  pfx: $('#pfx-file'),
  pfxLabel: $('#pfx-label'),
  pfxChoose: $('#pfx-choose'),
  pfxName: $('#pfx-name'),
  password: $('#pfx-password'),
  note: $('#sign-note'),
  fieldRow: $('#sign-field-row'),
  field: $('#sign-field'),
  preview: $('#stamp-preview'),
  placeOpen: $('#place-open'),
  tsaOn: $('#tsa-on'),
  tsaFields: $('#tsa-fields'),
  tsa: $('#tsa-url'),
  ltv: $('#ltv-on'),
  certifyRow: $('#certify-row'),
  certify: $('#sign-certify'),
  imageOn: $('#stamp-image-on'),
  imageThumb: $('#stamp-image-thumb'),
  imageChoose: $('#stamp-image-choose'),
  imageDraw: $('#stamp-image-draw'),
  imageRemove: $('#stamp-image-remove'),
  imageFile: $('#stamp-image-file'),
  summary: $('#place-summary'),
  show: [...saveForm.querySelectorAll('input[name="stamp-show"]')],
  reason: $('#sign-reason'),
  location: $('#sign-location'),
  stampLang: $('#stamp-lang'),
  error: $('#sign-error'),
  ok: $('#save-ok'),
};
// status: idle | loading | ready | unsupported | error. store: whether the computer's own
// certificates and ID cards can sign here, or only certificate files (macOS and Linux).
let certs = { status: 'idle', list: [], store: true, message: '' };
let certsRequest = 0;
let chosen = null; // the certificate picked in the list, kept while it reloads

function openSignOptions(sign) {
  const p = prefs.get('sign', SIGN_DEFAULTS);
  const show = { ...STAMP_DEFAULTS, ...p.show };
  signEls.on.checked = sign;
  for (const box of signEls.show) box.checked = Boolean(show[box.value]);
  signEls.reason.value = p.reason;
  signEls.location.value = p.location;
  signEls.stampLang.value = stampLanguage(p.stampLang);
  signEls.tsaOn.checked = p.tsaOn;
  signEls.tsa.value = p.tsa || DEFAULT_TSA;
  signEls.ltv.checked = p.ltv ?? true;
  signEls.certify.value = '0'; // a choice for each document, not one to remember
  signEls.password.value = '';
  showSignError(null);
  // Look again each time: a card may have been inserted since.
  if (sign && certs.status !== 'loading') loadCertificates();
  syncSignControls();
}

function syncSignControls() {
  const on = signEls.on.checked;
  // To sign, the certificate and the stamp come first, and the other options wait
  // under "More options"; otherwise those are listed right away.
  signEls.title.textContent = on ? t('Sign PDF') : t('Save PDF');
  signEls.options.hidden = signEls.rows.hidden = signEls.stop.hidden = !on;
  signEls.start.hidden = on;
  signEls.more.classList.toggle('listed', !on);
  if (!on) signEls.more.open = true;
  signEls.ok.querySelector('use').setAttribute('href', on ? '#i-pen' : '#i-download');
  signEls.ok.querySelector('span').textContent = on ? t('Sign and save') : t('Save');
  signEls.file.hidden = chosenCertificate() !== 'file';
  signEls.tsaFields.hidden = !signEls.tsaOn.checked;
  if (on) {
    updateSignNote();
    updateFieldChoice();
    updateImageControls();
    updateCertifyChoice();
    updateStampPreview();
  }
  updateOptionValues();
  if (on && certs.status === 'idle') loadCertificates();
}

const optionText = (select) => select.selectedOptions[0]?.textContent ?? '';

/** Say beside each row of options what it's set to, so none has to be opened to find out. */
function updateOptionValues() {
  const numbers = $('#pn-on').checked;
  showValue($('#pn-value'), numbers ? `${optionText($('#pn-format'))} · ${optionText($('#pn-pos'))}` : t('No'), numbers);
  const properties = [$('#meta-title').value.trim(), $('#meta-author').value.trim()].filter(Boolean).join(' · ');
  showValue($('#meta-value'), properties || t('Blank'), properties);
  showValue(othersEls.value, others.length ? tn(others.length, '{n} field', '{n} fields') : t('No'), others.length);
  if (!signEls.on.checked) return;

  const onStamp = signEls.show.filter((box) => box.checked && !box.disabled && !(box.value === 'reason' && !signEls.reason.value.trim()) && !(box.value === 'location' && !signEls.location.value.trim()));
  // Its heading goes without saying, unless it's all there is.
  const shown = onStamp.length > 1 ? onStamp.filter((box) => box.value !== 'heading') : onStamp;
  showValue($('#stamp-value'), shown.map((box) => box.parentElement.textContent.trim()).join(', ') || t('Nothing'));
  const why = [signEls.reason.value.trim(), signEls.location.value.trim()].filter(Boolean).join(' · ');
  showValue($('#why-value'), why || t('Blank'), why);
  const [tsa, ltv] = [signEls.tsaOn.checked, signEls.ltv.checked];
  showValue($('#tsa-value'), tsa && ltv ? t('Yes') : tsa ? t('Only the timestamp') : ltv ? t('Only the validation') : t('No'));
  signEls.certify.classList.toggle('set', signEls.certify.value !== '0');
  const set = [...signEls.more.querySelectorAll(':scope .group .group-value.set')].map((el) => el.previousElementSibling.textContent);
  const names = set.slice(0, 2).join(', ') + (set.length > 2 ? ` +${set.length - 2}` : '');
  showValue($('#more-value'), names || t('Password, file size, page numbers…'), set.length);
}

const chosenCertificate = () =>
  signEls.list.querySelector('input[name="sign-cert"]:checked')?.value ?? (filesOnly() ? 'file' : null);

/** Where only certificate files sign (macOS and Linux), there's no list to choose from. */
const filesOnly = () => !certs.store && !certs.list.length;

/** What the stamp shows, as ticked in the dialog. */
const stampShow = () => Object.fromEntries(signEls.show.map((box) => [box.value, box.checked]));

/** The certificate the stamp will name, or a stand-in until it's known. */
function previewSigner() {
  return certs.list.find((c) => c.id === chosenCertificate()) ?? { name: t('Your name'), serialNumber: '12345678Z', issuer: t('Your certificate’s issuer') };
}

const previewItems = () =>
  stampItems(previewSigner(), {
    show: stampShow(),
    reason: signEls.reason.value.trim(),
    location: signEls.location.value.trim(),
    language: signEls.stampLang.value,
  });

/** The parts of the Save dialog that change the document, besides its pages. */
const formChanges = () => ({
  pageNumbers: $('#pn-on').checked,
  title: $('#meta-title').value.trim(),
  author: $('#meta-author').value.trim(),
  password: saveProtect.typed(),
});

/** The stamp's picture, when it has one and it's ticked: { url, width, height }. */
const chosenImage = () => (signEls.imageOn.checked ? stampImage() : null);

function updateImageControls() {
  const image = stampImage();
  signEls.imageThumb.hidden = !image;
  if (image) signEls.imageThumb.querySelector('img').src = image.url;
  signEls.imageRemove.hidden = !image;
  signEls.imageOn.disabled = !image;
  signEls.imageChoose.lastChild.textContent = image ? t('Another image…') : t('Choose image…');
}

/** Only the first signature of a document can certify it. */
function updateCertifyChoice() {
  const original = keptSource(pagesToSave(), formChanges());
  const signed = Boolean(original?.signatures.count || original?.signatures.certified);
  signEls.certifyRow.hidden = signed;
  if (signed) signEls.certify.value = '0';
}

/** After a new picture: show it on the stamp, and remember that. */
function pictureChanged() {
  signEls.imageOn.checked = Boolean(stampImage());
  prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), show: stampShow() });
  showSignError(null);
  syncSignControls();
}

signEls.imageChoose.addEventListener('click', () => signEls.imageFile.click());
signEls.imageFile.addEventListener('change', async () => {
  const file = signEls.imageFile.files[0];
  signEls.imageFile.value = '';
  if (!file) return;
  try {
    await useImageFile(file);
    pictureChanged();
  } catch (err) {
    showSignError(err.message);
  }
});
signEls.imageDraw.addEventListener('click', async () => {
  if (await drawStampImage()) pictureChanged();
});
signEls.imageRemove.addEventListener('click', () => {
  clearStampImage();
  pictureChanged();
});

/** Say what happens to signatures already in the PDF. */
function updateSignNote() {
  const pages = pagesToSave();
  const original = keptSource(pages, formChanges());
  let text = '';
  let warning = false;
  if (original?.signatures.locked) {
    text = t('“{name}” was certified so that it can’t be changed: another signature would make its certification invalid.', { name: original.name });
    warning = true;
  } else if (original?.signatures.count) {
    const n = original.signatures.count;
    text = tn(
      n,
      '“{name}” already has {n} signature. Yours is added after it, and it stays valid.',
      '“{name}” already has {n} signatures. Yours is added after them, and they stay valid.',
      { name: original.name },
    );
  } else {
    const signed = [...new Set(pages.map((p) => state.sources.get(p.sourceId)))].filter((s) => s?.signatures?.count);
    if (signed.length) {
      text = signed.length === 1
        ? t('“{name}” is signed, but with these changes you’re making a new PDF, which can’t keep its signatures. To keep them, sign all the pages of the signed PDF as they are, without page numbers, new properties or another password.', { name: signed[0].name })
        : t('Some of these PDFs are signed, but with these changes you’re making a new PDF, which can’t keep their signatures. To keep them, sign all the pages of the signed PDF as they are, without page numbers, new properties or another password.');
      warning = true;
    }
  }
  signEls.note.hidden = !text;
  signEls.note.textContent = text;
  signEls.note.classList.toggle('warning', warning);
}

const fieldKey = (f) => `${f.page} ${f.widget.join(' ')}`;

/**
 * The empty signature fields of the pages to save: [{ ref, widget, name, page,
 * x, y, w, h }] (see emptySignatureFields), page being the position among them.
 * In a new PDF they are copies of those of the files the pages come from, so ref
 * isn't known yet: copied is true (see copiedField).
 */
function signableFields() {
  const pages = pagesToSave();
  const original = sameFileSource(pages, formChanges());
  if (original) return (original.emptyFields ??= emptySignatureFields(original.lib));
  return pages.flatMap((p, position) => {
    const source = p.type === 'pdf' ? state.sources.get(p.sourceId) : null;
    if (!source?.lib || !source.form?.widgets) return [];
    source.places ??= signaturePlaces(source.lib);
    return source.places
      .filter((place) => place.page === p.index)
      .map((place) => ({ ...place, ...placeBox(source.lib, place, p.rotation), page: position, copied: true }));
  });
}

function chooseField(place) {
  const key = fieldKey(place);
  if (![...signEls.field.options].some((o) => o.value === key)) return;
  signEls.field.value = key;
  syncSignControls();
}

/**
 * Offer the PDF's empty signature fields: the first one is chosen at first, as
 * that's where the document expects a signature.
 */
function updateFieldChoice() {
  const fields = signableFields();
  signEls.fieldRow.hidden = !fields.length;
  const keys = fields.map(fieldKey).join('|');
  if (signEls.field.dataset.keys === keys) return;
  signEls.field.dataset.keys = keys;
  signEls.field.replaceChildren(
    ...fields.map((f) => new Option(t('The field “{name}”, page {n}', { name: f.name, n: f.page + 1 }), fieldKey(f))),
    new Option(t('A new stamp, where I choose'), ''),
  );
  signEls.field.value = fields.length ? fieldKey(fields[0]) : '';
}

/** The empty signature field chosen to sign in, or null for a new stamp. */
function chosenField() {
  if (signEls.fieldRow.hidden || !signEls.field.value) return null;
  return signableFields().find((f) => fieldKey(f) === signEls.field.value) ?? null;
}

/** Show the stamp as it will look, at the size it will have. */
function updateStampPreview() {
  const pages = pagesToSave();
  const svg = signEls.preview.querySelector('svg');
  if (!pages.length) {
    svg.replaceChildren();
    signEls.summary.textContent = '';
    return;
  }
  const field = chosenField();
  const where = field ? { ...field, index: field.page, how: 'field' } : resolvePlacement(pages);
  signEls.preview.disabled = Boolean(field);
  signEls.placeOpen.hidden = signEls.summary.hidden = Boolean(field); // a field says where by itself
  const image = chosenImage();
  const layout = stampLayout(previewItems(), where.w, where.h, image);
  const room = [(signEls.preview.clientWidth || 220) - 18, (signEls.preview.clientHeight || 96) - 18];
  const k = Math.min(room[0] / where.w, room[1] / where.h);
  svg.setAttribute('viewBox', `0 0 ${where.w} ${where.h}`);
  svg.setAttribute('width', Math.round(where.w * k));
  svg.setAttribute('height', Math.round(where.h * k));
  svg.innerHTML = stampSvg(layout, image?.url);
  const how =
    where.how === 'field' ? t('in the field “{name}”', { name: field.name }) :
    where.covers ? t('over another signature’s stamp') :
    where.moved ? t('beside the signatures already there') :
    where.how === 'saved' ? t('where you signed last time') :
    where.how === 'default' ? t('bottom right') : '';
  const page = t('Page {n} of {total}', { n: where.index + 1, total: pages.length });
  signEls.summary.textContent = how ? t('{page}, {where}', { page, where: how }) : page;
  signEls.summary.classList.toggle('warning', Boolean(where.covers));
}

function showSignError(message) {
  signEls.error.hidden = !message;
  signEls.error.textContent = message ?? '';
}

async function loadCertificates() {
  const request = ++certsRequest;
  certs = { status: 'loading', list: [], store: certs.store, message: '' };
  renderCertificates();
  try {
    const { list, store } = await listCertificates();
    if (request !== certsRequest) return;
    certs = { status: 'ready', list: sortCertificates(list), store, message: '' };
  } catch (err) {
    if (request !== certsRequest) return;
    const unsupported = err.code === 'unsupported' || err.code === 'unavailable';
    certs = { status: unsupported ? 'unsupported' : 'error', list: [], store: true, message: err.message };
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

const BADGES = { dnie: 'DNIe', card: 'Card' };

function describeCertificate(c) {
  const now = Date.now();
  const purpose =
    c.purpose === 'signing' ? t('For signing') :
    c.purpose === 'authentication' ? (c.kind === 'dnie' ? t('For logging in (use the signing one for documents)') : t('For logging in')) : '';
  const validity =
    now > Date.parse(c.notAfter) ? t('Expired {date}', { date: formatDay(c.notAfter) }) :
    now < Date.parse(c.notBefore) ? t('Valid from {date}', { date: formatDay(c.notBefore) }) :
    t('Valid until {date}', { date: formatDay(c.notAfter) });
  return [purpose, t('Issued by {issuer}', { issuer: c.issuer }), validity].filter(Boolean).join(' · ');
}

function renderCertificates() {
  const box = signEls.list;
  box.replaceChildren();
  signEls.cardHint.hidden = certs.status !== 'ready' || !certs.store || certs.list.some(isCardSigner);
  // Where only certificate files sign, the file and its password are all there is: no list,
  // nothing to look for again, and the file's own label is the heading. Focus on Refresh (the
  // first time signing is turned on, before that's known) goes on to choosing the file.
  const only = filesOnly();
  const refocus = only && document.activeElement === signEls.refresh;
  signEls.refresh.hidden = signEls.certHead.hidden = box.hidden = only;
  signEls.fileHint.hidden = !only;
  signEls.fileHint.textContent = only ? t('Sign with your certificate file. Certificates installed on the computer and ID cards can only be used in PDF Tool for Windows.') : '';
  signEls.pfxLabel.textContent = only ? t('Certificate file (.pfx or .p12)') : t('Certificate file');
  if (only) {
    syncSignControls();
    if (refocus) signEls.pfxChoose.focus({ preventScroll: true });
    return;
  }
  if (certs.status === 'loading' || certs.status === 'unsupported' || certs.status === 'error') {
    const note = document.createElement('div');
    note.className = `cert-status${certs.status === 'loading' ? '' : ' error'}`;
    note.textContent = certs.status === 'loading' ? t('Looking for certificates…') : certs.message;
    box.append(note);
    if (certs.status !== 'error') {
      syncSignControls();
      return;
    }
  } else if (!certs.list.length) {
    const note = document.createElement('div');
    note.className = 'cert-status';
    note.textContent = t('No certificates for signing were found in Windows. Install yours, insert your ID card and click Refresh, or use a certificate file.');
    box.append(note);
  }

  const saved = prefs.get('sign', SIGN_DEFAULTS).cert;
  const usable = certs.list.filter((c) => isCurrent(c));
  const pick =
    [chosen, saved].find((id) => id && (id === 'file' || usable.some((c) => c.id === id))) ??
    usable.find((c) => c.purpose !== 'authentication')?.id ?? usable[0]?.id ?? null;

  const choices = [
    ...certs.list.map((c) => ({ value: c.id, name: c.name, badge: BADGES[c.kind] && t(BADGES[c.kind]), dnie: c.kind === 'dnie', detail: describeCertificate(c), disabled: !isCurrent(c) })),
    { value: 'file', name: t('Certificate file (.pfx or .p12)'), detail: '' },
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
    label.querySelector('.cert-detail').hidden = !choice.detail;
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
async function prepareSigning(pages, saveOptions, fields = []) {
  showSignError(null);
  if (certs.status === 'loading') return failSigning(t('Wait a moment: PDF Tool is still looking for certificates.'));
  if (certs.status === 'unsupported') return failSigning(certs.message);
  const choice = chosenCertificate();
  if (!choice) return failSigning(t('Choose the certificate to sign with.'));
  if (!previewItems().length && !chosenImage()) return failSigning(t('Choose at least one thing for the stamp to show.'), signEls.show[0]);
  const certify = signEls.certifyRow.hidden ? 0 : Number(signEls.certify.value) || 0;
  if (certify === 1 && fields.length) {
    return failSigning(t('A certification that allows no changes leaves no room for the signature fields you added for others. Choose another kind of certification, or remove the fields.'));
  }
  const original = keptSource(pages, saveOptions);
  if (original?.signatures.locked) {
    return failSigning(t('“{name}” was certified so that it can’t be changed, so it can’t take another signature.', { name: original.name }));
  }

  let signer;
  if (choice === 'file') {
    const file = signEls.pfx.files[0];
    if (!file) return failSigning(t('Choose the certificate file (.pfx or .p12).'), signEls.pfxChoose);
    signEls.ok.disabled = true;
    try {
      signer = await openCertificateFile(file, signEls.password.value);
    } catch (err) {
      // Straight back to what to change: the password, ready to type again, or the file.
      const wrong = err.code === 'password';
      failSigning(err.message, wrong ? signEls.password : signEls.pfxChoose);
      if (wrong) signEls.password.select();
      return null;
    } finally {
      signEls.ok.disabled = false;
    }
  } else {
    signer = certs.list.find((c) => c.id === choice);
  }
  if (Date.now() > Date.parse(signer.notAfter)) return failSigning(t('This certificate expired on {date}.', { date: formatDay(signer.notAfter) }));
  if (Date.now() < Date.parse(signer.notBefore)) return failSigning(t('This certificate isn’t valid until {date}.', { date: formatDay(signer.notBefore) }));

  const tsa = signEls.tsa.value.trim();
  if (signEls.tsaOn.checked && !/^https?:\/\/\S+$/i.test(tsa)) return failSigning(t('Enter the address of the timestamp server, such as http://… or https://…'), signEls.tsa);

  // Has the certificate been revoked? Its issuer says, online.
  let verdict;
  try {
    verdict = await whileChecking(() => checkCertificate(signer));
  } catch (err) {
    if (err.code !== 'unsupported') return failSigning(err.message);
  }
  if (verdict?.revocation === 'revoked') return failSigning(verdict.detail);
  if (verdict?.revocation === 'unknown') {
    const go = await confirmDialog({
      title: t('Couldn’t check the certificate'),
      message: t('PDF Tool couldn’t confirm online that this certificate hasn’t been revoked. {detail}\n\nSign with it anyway?', { detail: verdict.detail }),
      okText: t('Sign anyway'),
    });
    if (!go) return null;
  }

  const field = chosenField();
  const where = field ? null : resolvePlacement(pages);
  const options = {
    field: field && !field.copied ? field.ref : null,
    copiedPlace: field?.copied ? { page: field.page, widget: field.widget } : null,
    place: where && { page: where.index, w: where.w, h: where.h, fx: where.fx, fy: where.fy },
    show: stampShow(),
    reason: signEls.reason.value.trim(),
    location: signEls.location.value.trim(),
    language: signEls.stampLang.value,
    tsa: signEls.tsaOn.checked ? tsa : '',
    ltv: signEls.ltv.checked,
    certify,
    fields,
    image: chosenImage() ? stampImageForSigning() : null,
  };
  // Next time, start from everything used this time (a field is the document's, not a place to remember).
  const saved = prefs.get('sign', SIGN_DEFAULTS);
  prefs.set('sign', {
    cert: choice,
    reason: options.reason,
    location: options.location,
    show: options.show,
    place: where ? rememberedPlace(where, pages.length) : saved.place,
    tsaOn: signEls.tsaOn.checked,
    tsa: tsa || DEFAULT_TSA,
    ltv: signEls.ltv.checked,
    stampLang: signEls.stampLang.value,
  });
  return { signer, options };
}

/** Run a check with the Sign button showing that it's busy. */
async function whileChecking(work) {
  const label = signEls.ok.querySelector('span');
  signEls.ok.disabled = true;
  label.textContent = t('Checking the certificate…');
  try {
    return await work();
  } finally {
    signEls.ok.disabled = false;
    syncSignControls();
  }
}

/** Say why it can't be signed; el: what to change, shown and focused. */
function failSigning(message, el = null) {
  showSignError(message);
  if (el) {
    reveal(el);
    el.focus();
  }
  return null;
}

signEls.on.addEventListener('change', () => {
  if (signEls.on.checked) signEls.more.open = false;
  showSignError(null);
  syncSignControls();
});
function setSigning(on) {
  signEls.on.checked = on;
  signEls.on.dispatchEvent(new Event('change'));
  // The button clicked is gone: go on from what replaces it.
  if (on) saveDlg.querySelector('.dialog-body').scrollTo(0, 0);
  // Where Refresh isn't shown (only certificate files sign), choosing the file.
  const first = signEls.refresh.hidden ? signEls.pfxChoose : signEls.refresh;
  (on ? first : signEls.start)?.focus({ preventScroll: true });
}
signEls.start.addEventListener('click', () => setSigning(true));
signEls.stop.addEventListener('click', () => setSigning(false));
// The pages being saved, page numbers and properties decide whether the
// signatures already in a PDF can be kept; the stamp's details change its preview.
saveForm.addEventListener('input', (e) => {
  if (e.target.name === 'save-scope') renderOthers();
  updateSaveProtectNote();
  if (e.target.name === 'stamp-show') prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), show: stampShow() });
  if (e.target === signEls.stampLang) prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), stampLang: signEls.stampLang.value });
  if (signEls.on.checked && e.target.name !== 'sign-cert') syncSignControls();
  else updateOptionValues();
});
signEls.list.addEventListener('change', () => {
  chosen = chosenCertificate();
  showSignError(null);
  syncSignControls();
});
signEls.refresh.addEventListener('click', loadCertificates);
signEls.pfxChoose.addEventListener('click', () => signEls.pfx.click());
signEls.pfx.addEventListener('change', () => {
  showPfxName();
  showSignError(null);
});
function showPfxName() {
  const file = signEls.pfx.files[0];
  signEls.pfxName.textContent = file ? file.name : t('No file chosen');
  signEls.pfxName.title = file?.name ?? '';
  signEls.pfxName.classList.toggle('unset', !file);
}
showPfxName();
saveDlg.addEventListener('close', () => {
  // Don't keep a certificate file's password, or the PDF's, around.
  signEls.password.value = '';
  saveProtect.clear();
});

// ---- Placing the signature ----

const placeEls = {
  dlg: $('#dlg-place'),
  title: $('#place-title'),
  hint: $('#place-hint'),
  stage: $('#place-stage'),
  sheet: $('#place-sheet'),
  box: $('#place-box'),
  svg: $('#place-svg'),
  page: $('#place-page'),
  prev: $('#place-prev'),
  next: $('#place-next'),
};
const placeForm = placeEls.dlg.querySelector('form');
let placement = null; // { pageId, w, h, fx, fy } chosen in this session
let placing = null; // the dialog's working state while it is open
let placeToken = 0;

const pagesToSave = () => (saveForm.elements['save-scope'].value === 'selected' ? selectedPages() : state.pages);

/**
 * Where the stamp goes among pages: where it was put in this session, else
 * where it went last time, else in the last page's bottom-right corner.
 * Returns { index, w, h, fx, fy, how } (see fitSpot in sign.js).
 */
function resolvePlacement(pages) {
  let index = placement ? pages.findIndex((p) => p.id === placement.pageId) : -1;
  let spot = index >= 0 ? placement : null;
  let how = 'chosen';
  if (!spot) {
    const saved = prefs.get('sign', SIGN_DEFAULTS).place;
    if (Number.isFinite(saved?.w) && Number.isFinite(saved?.h)) {
      index = saved.last ? pages.length - 1 : clamp(Math.floor(saved.page) || 0, 0, pages.length - 1);
      spot = saved;
      how = 'saved';
    } else {
      index = pages.length - 1;
      how = 'default';
    }
  }
  const [vw, vh] = visualSize(pages[index]);
  let fitted = spot ? fitSpot(spot, vw, vh) : defaultSpot(vw, vh);
  // Stamps of signatures the PDF keeps: go beside them, unless the place was chosen by hand.
  const original = keptSource(pages, formChanges());
  const stamps = original?.signatures.count ? signatureStamps(original.lib, index) : [];
  const beside = how === 'chosen' ? fitted : spotBeside(fitted, vw, vh, stamps);
  const moved = beside !== fitted;
  fitted = beside;
  return { index, ...fitted, how, moved, covers: spotCovers(fitted, vw, vh, stamps) };
}

/** A place to remember: the spot, and the page (as "the last one" when it was). */
const rememberedPlace = ({ index, w, h, fx, fy }, count) => ({ w, h, fx, fy, page: index, last: index === count - 1 });

/** Place the signature's stamp, or with field (its name), a signature field for someone else. */
function openPlacement(field = null) {
  const pages = pagesToSave();
  if (!pages.length) return;
  if (field) {
    // A new field starts at the bottom left, where the signer's own stamp usually isn't.
    placing = { field, pages, index: pages.length - 1, spot: { w: 180, h: 56, fx: 0.06, fy: 0.97 }, items: [] };
    placeEls.title.textContent = t('Place the field “{name}”', { name: field });
    placeEls.hint.textContent = t('Drag the box to where the other person should sign, or click the page. Drag its edges or corners to change its size.');
  } else {
    const where = resolvePlacement(pages);
    placing = { pages, index: where.index, spot: where, items: previewItems(), image: chosenImage() };
    placeEls.title.textContent = t('Place the signature');
    placeEls.hint.textContent = t('Drag the signature to where it should go, or click the page. Drag its edges or corners to change its size: the text adjusts to fit.');
  }
  placeEls.dlg.showModal();
  showPlacementPage();
  placeEls.box.focus();
}

/** Show the page being placed on, scaled to fit, with the signature box over it. */
async function showPlacementPage() {
  const token = ++placeToken;
  const { pages, index } = placing;
  const page = pages[index];
  placeEls.page.textContent = t('Page {n} of {total}', { n: index + 1, total: pages.length });
  placeEls.prev.disabled = index === 0;
  placeEls.next.disabled = index === pages.length - 1;

  const [vw, vh] = visualSize(page);
  const k = Math.max(0.05, Math.min((placeEls.stage.clientWidth - 32) / vw, (placeEls.stage.clientHeight - 32) / vh));
  const spot = fitSpot(placing.spot, vw, vh);
  Object.assign(placing, { vw, vh, k, w: spot.w, h: spot.h, x: spot.fx * (vw - spot.w), y: spot.fy * (vh - spot.h) });
  placeEls.sheet.style.width = `${vw * k}px`;
  placeEls.sheet.style.height = `${vh * k}px`;
  placeEls.sheet.querySelector('canvas')?.remove();
  updatePlacementBox();

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  try {
    const canvas = await renderPage(page, { scale: k * dpr, rotation: page.rotation });
    if (token !== placeToken) return;
    placeEls.sheet.querySelector('canvas')?.remove();
    placeEls.sheet.prepend(canvas);
  } catch (err) {
    if (token === placeToken) reportError(t('Couldn’t show this page'), err);
  }
}

/** Keep the box on the page, then draw it and its text at its size. Sizes are in points of the displayed page. */
function updatePlacementBox() {
  const p = placing;
  p.w = clamp(p.w, Math.min(STAMP_SIZE.minW, p.vw), p.vw);
  p.h = clamp(p.h, Math.min(STAMP_SIZE.minH, p.vh), p.vh);
  p.x = clamp(p.x, 0, p.vw - p.w);
  p.y = clamp(p.y, 0, p.vh - p.h);
  p.spot = {
    w: p.w,
    h: p.h,
    fx: p.vw > p.w ? p.x / (p.vw - p.w) : 0,
    fy: p.vh > p.h ? p.y / (p.vh - p.h) : 0,
  };
  Object.assign(placeEls.box.style, {
    left: `${p.x * p.k}px`,
    top: `${p.y * p.k}px`,
    width: `${p.w * p.k}px`,
    height: `${p.h * p.k}px`,
  });
  placeEls.svg.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`);
  placeEls.svg.setAttribute('preserveAspectRatio', 'none');
  placeEls.svg.innerHTML = p.field ? fieldSvg(p.w, p.h, p.field) : stampSvg(stampLayout(p.items, p.w, p.h, p.image), p.image?.url);
}

let drag = null;

/** dir: which edges a handle moves ("n", "se", …), or null to move the whole box. */
function startDrag(e, dir) {
  drag = { dir, cx: e.clientX, cy: e.clientY, start: { x: placing.x, y: placing.y, w: placing.w, h: placing.h } };
  placeEls.box.setPointerCapture(e.pointerId);
  placeEls.box.focus();
}

placeEls.box.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !placing) return;
  e.preventDefault();
  e.stopPropagation();
  startDrag(e, e.target.dataset?.dir ?? null);
});
// Clicking the page moves the box there; keep the button down to go on dragging it.
placeEls.sheet.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !placing) return;
  e.preventDefault();
  const sheet = placeEls.sheet.getBoundingClientRect();
  placing.x = (e.clientX - sheet.left) / placing.k - placing.w / 2;
  placing.y = (e.clientY - sheet.top) / placing.k - placing.h / 2;
  updatePlacementBox();
  startDrag(e, null);
});
placeEls.box.addEventListener('pointermove', (e) => {
  if (!drag || !placing) return;
  const p = placing;
  const s = drag.start;
  const dx = (e.clientX - drag.cx) / p.k;
  const dy = (e.clientY - drag.cy) / p.k;
  if (!drag.dir) {
    p.x = s.x + dx;
    p.y = s.y + dy;
  } else {
    // Each handle moves its own edges; the opposite ones stay put.
    const minW = Math.min(STAMP_SIZE.minW, p.vw);
    const minH = Math.min(STAMP_SIZE.minH, p.vh);
    if (drag.dir.includes('e')) p.w = clamp(s.w + dx, minW, p.vw - s.x);
    if (drag.dir.includes('s')) p.h = clamp(s.h + dy, minH, p.vh - s.y);
    if (drag.dir.includes('w')) {
      p.x = clamp(s.x + dx, 0, s.x + s.w - minW);
      p.w = s.x + s.w - p.x;
    }
    if (drag.dir.includes('n')) {
      p.y = clamp(s.y + dy, 0, s.y + s.h - minH);
      p.h = s.y + s.h - p.y;
    }
  }
  updatePlacementBox();
});
const endDrag = () => (drag = null);
placeEls.box.addEventListener('pointerup', endDrag);
placeEls.box.addEventListener('pointercancel', endDrag);

placeEls.box.addEventListener('keydown', (e) => {
  if (!placing) return;
  const p = placing;
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[e.key]) {
    const [ax, ay] = arrows[e.key];
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+arrows: wider or narrower, taller or shorter.
      const step = e.shiftKey ? 10 : 2;
      p.w += ax * step;
      p.h += ay * step;
    } else {
      const step = e.shiftKey ? 0.05 : 0.01;
      p.x += ax * step * p.vw;
      p.y += ay * step * p.vh;
    }
  } else if (e.key === '+' || e.key === '=') {
    p.w *= 1.1;
    p.h *= 1.1;
  } else if (e.key === '-') {
    p.w /= 1.1;
    p.h /= 1.1;
  } else if (e.key === 'Enter') {
    placeForm.requestSubmit();
  } else {
    return;
  }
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
  const { pages, index, spot, field } = placing;
  if (field) {
    others.push({ id: ++othersCount, name: field, pageId: pages[index].id, ...spot });
    othersEls.name.value = '';
    placeEls.dlg.close('ok');
    renderOthers();
    return;
  }
  placement = { pageId: pages[index].id, ...spot };
  prefs.set('sign', { ...prefs.get('sign', SIGN_DEFAULTS), place: rememberedPlace({ index, ...spot }, pages.length) });
  placeEls.dlg.close('ok');
  showSignError(null);
  syncSignControls();
});
placeEls.dlg.addEventListener('close', () => {
  placeToken++;
  drag = null;
  placing = null;
  placeEls.sheet.querySelector('canvas')?.remove();
  placeEls.svg.replaceChildren();
});
$('#place-open').addEventListener('click', () => openPlacement());
signEls.preview.addEventListener('click', () => openPlacement());

/** How an empty signature field looks: a dashed frame with its name. */
function fieldSvg(w, h, name) {
  const size = clamp(Math.min(h * 0.2, 8), 3, 8);
  return (
    `<rect x="0.3" y="0.3" width="${w - 0.6}" height="${h - 0.6}" fill="rgba(47,111,237,0.06)" stroke="#8c99ad" stroke-width="0.6" stroke-dasharray="3 2"/>` +
    `<text x="${Math.min(4, w * 0.05)}" y="${Math.min(3, h * 0.08) + size * 0.8}" font-size="${size}" fill="#737f94">${escapeHtml(name)}</text>`
  );
}

// ---- Signature fields for others (part of the Save dialog) ----

const othersEls = {
  list: $('#others-list'),
  name: $('#others-name'),
  add: $('#others-add'),
  error: $('#others-error'),
  value: $('#others-value'),
};
let others = []; // [{ id, name, pageId, w, h, fx, fy }] added in this session
let othersCount = 0;

/** The fields on the pages being saved, as signPdf takes them. */
function othersForSave(pages) {
  return others.flatMap(({ name, pageId, w, h, fx, fy }) => {
    const page = pages.findIndex((p) => p.id === pageId);
    return page >= 0 ? [{ name, page, w, h, fx, fy }] : [];
  });
}

function renderOthers() {
  const pages = pagesToSave();
  others = others.filter((f) => state.pages.some((p) => p.id === f.pageId));
  othersEls.list.replaceChildren(
    ...others.map((f) => {
      const li = document.createElement('li');
      const page = pages.findIndex((p) => p.id === f.pageId);
      const remove = escapeHtml(t('Remove this field'));
      li.innerHTML = `<span class="others-name"></span><span class="muted"></span><button class="icon-btn" type="button" aria-label="${remove}" title="${remove}"><svg class="icon"><use href="#i-x"/></svg></button>`;
      li.querySelector('.others-name').textContent = t('“{name}”', { name: f.name });
      li.querySelector('.muted').textContent = page >= 0 ? t('page {n}', { n: page + 1 }) : t('on a page not being saved');
      li.querySelector('button').addEventListener('click', () => {
        others = others.filter((o) => o !== f);
        renderOthers();
      });
      return li;
    }),
  );
  othersEls.list.hidden = !others.length;
  updateOptionValues();
}

function showOthersError(message) {
  othersEls.error.hidden = !message;
  othersEls.error.textContent = message ?? '';
  if (message) {
    reveal(othersEls.name);
    othersEls.error.scrollIntoView({ block: 'nearest' });
  }
}

function addOther() {
  showOthersError(null);
  const name = othersEls.name.value.replace(/\s+/g, ' ').replace(/\./g, '').trim() || t('Signature {n}', { n: others.length + 2 });
  if (others.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
    showOthersError(t('There is already a field called “{name}”. Give each field its own name.', { name }));
    return;
  }
  openPlacement(name);
}
othersEls.add.addEventListener('click', addOther);
othersEls.name.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  addOther();
});
saveDlg.addEventListener('close', () => showOthersError(null));
window.addEventListener('resize', () => {
  if (placing) showPlacementPage();
});

/** Save just the selected pages as a new PDF. Call from a click or key press. */
export async function extractSelected() {
  const indices = selectedIndices();
  if (!indices.length) return;
  const label = labelForFile(describePages(indices));
  const name = withExt(label.length <= 40 ? t('{name}-pages-{pages}', { name: baseName(), pages: label }) : t('{name}-extract', { name: baseName() }), '.pdf');
  let place;
  try {
    place = await pickSaveLocation(name, t('PDF document'), 'application/pdf', '.pdf');
  } catch {
    return;
  }
  // Pages of a password-protected PDF keep its password.
  const pages = selectedPages();
  await savePdf(pages, name, place, { password: inheritedPassword(pages) || null });
}

// ---- Split ----

const splitDlg = $('#dlg-split');
const splitForm = splitDlg.querySelector('form');

export function openSplitDialog() {
  const total = state.pages.length;
  if (total < 2) {
    toast(t('Add at least two pages to split.'));
    return;
  }
  $('#split-total').textContent = tn(total, '{n} page', '{n} pages');
  $('#split-prefix').value = baseName();
  const canUseSelection = selectedIndices().some((i) => i > 0);
  const selectedRadio = splitForm.querySelector('input[name="split-mode"][value="selected"]');
  selectedRadio.disabled = !canUseSelection;
  if (selectedRadio.checked && !canUseSelection) splitForm.elements['split-mode'].value = 'every';
  showFolderOption(splitDlg);
  if (!supportsFolderPicker) splitForm.elements['split-out'].value = 'zip';
  splitProtect.reset(inheritedPassword(state.pages));
  splitSize.reset();
  updateSplitPreview();
  splitDlg.showModal();
}

function currentSplit() {
  const mode = splitForm.elements['split-mode'].value;
  return planSplit(mode, { n: $('#split-n').value, ranges: $('#split-ranges').value, selected: selectedIndices() }, state.pages.length);
}

const splitFileName = (prefix, part) => `${prefix}_${labelForFile(part.label)}.pdf`;

const splitProtect = passwordControls('split-protect');
const splitSize = sizeControls('split-size');

function updateSplitPreview() {
  splitProtect.note(passwordNote(state.pages, splitProtect.typed()));
  const box = $('#split-preview');
  const plan = currentSplit();
  $('#split-ok').disabled = Boolean(plan.error);
  if (plan.error) {
    box.innerHTML = `<div class="summary error">${escapeHtml(plan.error)}</div>`;
    return;
  }
  const prefix = sanitizeFileName($('#split-prefix').value, t('part'));
  const shown = plan.parts.slice(0, 60);
  box.innerHTML =
    `<div class="summary">${escapeHtml(tn(plan.parts.length, 'Creates {n} file', 'Creates {n} files'))}</div><ol>` +
    shown.map((p) => `<li>${escapeHtml(splitFileName(prefix, p))} <span class="muted">· ${escapeHtml(tn(p.indices.length, '{n} page', '{n} pages'))}</span></li>`).join('') +
    (plan.parts.length > shown.length ? `<li class="muted">${escapeHtml(t('…and {n} more', { n: plan.parts.length - shown.length }))}</li>` : '') +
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
  const maxSize = splitSize.chosen();
  if (maxSize === undefined) return; // the problem is shown in the dialog
  const password = splitProtect.chosen();
  if (password === undefined) return; // the problem is shown in the dialog
  const prefix = sanitizeFileName($('#split-prefix').value, t('part'));
  const zipName = t('{name}_split.zip', { name: prefix });
  let dir = null;
  let place = null;
  try {
    if (splitForm.elements['split-out'].value === 'folder') dir = await pickFolder();
    else if (plan.parts.length === 1) place = await pickSaveLocation(splitFileName(prefix, plan.parts[0]), t('PDF document'), 'application/pdf', '.pdf');
    else place = await pickZipLocation(zipName);
  } catch (err) {
    reportError(t('Couldn’t open the save location'), err);
    return;
  }
  splitDlg.close('ok');
  const pages = state.pages.slice();
  try {
    let shrunk = 0;
    await withBusy(t('Splitting…'), async (progress) => {
      const files = [];
      const once = {}; // whether pages may become images is asked once, for all the files
      for (let k = 0; k < plan.parts.length; k++) {
        const creating = t('Creating file {n} of {total}…', { n: k + 1, total: plan.parts.length });
        progress((k / plan.parts.length) * 0.9, creating);
        const name = splitFileName(prefix, plan.parts[k]);
        const finish = (bytes) => (password ? protectPdf(bytes, password) : bytes);
        let bytes = await buildPdf(plan.parts[k].indices.map((i) => pages[i]));
        if (maxSize) {
          // Each file's own progress, within its share of the bar.
          const within = (f, label) => progress(((k + clamp(f ?? 0, 0, 1)) / plan.parts.length) * 0.9, label && `${creating} ${label}`);
          const fit = await fitToSize(bytes, maxSize, finish, { progress: within, reserve: password ? 4096 : 0, allowPages: askPagesAsImages(name, maxSize, once) }).catch((err) => {
            if (err instanceof SizeError) err.file = name;
            throw err;
          });
          if (fit.how !== 'none') shrunk++;
          bytes = fit.bytes;
        } else {
          bytes = await finish(bytes);
        }
        files.push({ name, blob: new Blob([bytes], { type: 'application/pdf' }) });
      }
      uniqueNames(files);
      await deliverFiles(files, dir, place, zipName, progress);
    });
    const n = plan.parts.length;
    const done = dir ? tn(n, 'Split into {n} file in “{folder}”', 'Split into {n} files in “{folder}”', { folder: dir.name }) : tn(n, 'Split into {n} file', 'Split into {n} files');
    const smaller = shrunk && tn(shrunk, '{n} made smaller to fit {max}', '{n} made smaller to fit {max}', { max: maxSize.label });
    toast([done, password && t('with a password'), smaller].filter(Boolean).join(' · '), { type: 'success' });
  } catch (err) {
    if (err instanceof SizeError) toast(sizeErrorMessage(err, maxSize), { type: 'error', timeout: 20000 });
    else reportError(t('Couldn’t split the PDF'), err);
  }
});

splitDlg.addEventListener('close', () => splitProtect.clear());

const pickZipLocation = (name) => pickSaveLocation(name, t('ZIP file'), 'application/zip', '.zip');

/**
 * Write files into a folder (dir), or as one file (a ZIP when there's more than one) in a
 * place from pickSaveLocation, or downloaded when that's null.
 */
async function deliverFiles(files, dir, place, zipName, progress) {
  if (dir) {
    progress(0.9, t('Saving files…'));
    await writeFilesToFolder(dir, files, (f) => progress(0.9 + f * 0.1));
    return;
  }
  let [{ blob, name }] = files;
  if (files.length > 1) {
    progress(0.9, t('Packing the ZIP file…'));
    blob = await zipFiles(files, (f) => progress(0.9 + f * 0.1));
    name = zipName;
  }
  if (place) await place.write(blob);
  else downloadBlob(blob, name);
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
  const prefix = sanitizeFileName($('#img-prefix').value, t('page'));
  const digits = String(state.pages.length).length;
  const names = indices.map((i) => sanitizeFileName(t('{name}_page-{n}', { name: prefix, n: String(i + 1).padStart(digits, '0') })) + ext);

  // Ask where to save before the (possibly slow) rendering, while the click still counts.
  const zipName = t('{name}_images.zip', { name: prefix });
  let place = null;
  let dir = null;
  try {
    if (indices.length === 1) {
      const mime = settings.format === 'jpeg' ? 'image/jpeg' : 'image/png';
      place = await pickSaveLocation(names[0], t('{format} image', { format: ext.slice(1).toUpperCase() }), mime, ext);
    } else if (imgForm.elements['img-out'].value === 'folder') {
      dir = await pickFolder();
    } else {
      place = await pickZipLocation(zipName);
    }
  } catch (err) {
    reportError(t('Couldn’t open the save location'), err);
    return;
  }
  imgDlg.close('ok');
  const pages = indices.map((i) => state.pages[i]);
  try {
    await withBusy(t('Rendering pages…'), async (progress) => {
      const blobs = await renderImages(pages, {
        format: settings.format,
        dpi: Number(settings.dpi),
        quality: settings.quality / 100,
        onProgress: (f) => progress(f * 0.9, t('Rendering page {n} of {total}…', { n: Math.min(pages.length, Math.floor(f * pages.length) + 1), total: pages.length })),
      });
      const files = blobs.map((blob, k) => ({ name: names[k], blob }));
      await deliverFiles(files, dir, place, zipName, progress);
    });
    toast(tn(pages.length, 'Saved {n} image', 'Saved {n} images'), { type: 'success' });
  } catch (err) {
    reportError(t('Couldn’t save the images'), err);
  }
});

// ---- Preview ----

const pv = {
  dlg: $('#dlg-preview'),
  stage: $('#pv-stage'),
  wrap: $('#pv-wrap'),
  title: $('#pv-title'),
  sub: $('#pv-sub'),
  prev: $('#pv-prev'),
  next: $('#pv-next'),
  zoom: $('#pv-zoom'),
};
const PREVIEW_ZOOM = 2; // at most, when showing the page as wide as the window
let previewZoomed = false;
let previewId = null;
let previewToken = 0;
let previewRoom = ''; // the size of the room it was last drawn to fit in
let previewPages = null; // the page list it was last drawn from
let previewDeleted = null; // { id, pages: the page list since }: the page just deleted from it

/** erase: start with the eraser; write: start writing on the page. */
export function openPreview(id, { erase = false, write = false } = {}) {
  finishText();
  previewId = id;
  previewDeleted = null;
  if (!pv.dlg.open) {
    setPreviewZoom(false);
    pv.wrap.replaceChildren();
    pv.dlg.showModal();
  }
  if (erase) toggleErasing(true);
  if (write) toggleWriting(true);
  renderPreview();
}

// Writing and the eraser, one at a time. The page is drawn without what's written while
// writing, which shows it over the page to move or change it.
function toggleWriting(on = !writing()) {
  if (on) setErasing(false);
  setWriting(on);
}

function toggleErasing(on = !erasing()) {
  if (on) setWriting(false);
  setErasing(on);
}

onWritingToggled(() => {
  if (pv.dlg.open) renderPreview();
});

/** Change the pages without having the preview drawn again for it. */
function quietly(change) {
  previewPages = null;
  try {
    return change();
  } finally {
    previewPages = state.pages;
  }
}

// The pages can also change under it: undone, or put back after a warning (guard.js).
subscribe(() => {
  if (!pv.dlg.open) return;
  if (previewPages && previewPages !== state.pages) renderPreview();
  showPreviewHistory();
});

// Undo and redo here are only for the page shown.

const justDeleted = () => previewDeleted?.pages === state.pages;

function showPreviewHistory() {
  for (const which of ['eraser', 'writer']) {
    $(`#${which}-undo`).disabled = !justDeleted() && !canUndoPage(previewId);
    $(`#${which}-redo`).disabled = !canRedoPage(previewId);
  }
}

function previewUndo() {
  if (!justDeleted()) return undoPage(previewId);
  // That page is the one it's about, and not the one shown in its place.
  previewId = previewDeleted.id;
  return undo();
}

const previewRedo = () => redoPage(previewId);

function describePage(page) {
  const turned = page.rotation ? t('rotated {deg}°', { deg: page.rotation }) : '';
  const src = state.sources.get(page.sourceId);
  const what =
    page.type === 'blank' ? t('Blank page') :
    page.type === 'image' ? t('{name} (image)', { name: src.name }) :
    t('{name} · page {n} of {total}', { name: src.name, n: page.index + 1, total: src.pageCount });
  return [what, turned].filter(Boolean).join(' · ');
}

const roomOf = ({ width, height }) => `${width} × ${height}`;

async function renderPreview() {
  // What's being typed goes in first: the page is drawn anew.
  finishText();
  const i = indexOfPage(previewId);
  if (i < 0) {
    pv.dlg.close();
    return;
  }
  previewPages = state.pages;
  showPreviewHistory();
  const page = state.pages[i];
  pv.title.textContent = t('Page {n} of {total}', { n: i + 1, total: state.pages.length });
  pv.sub.textContent = describePage(page);
  pv.prev.disabled = i === 0;
  pv.next.disabled = i === state.pages.length - 1;
  $('#pv-photo').hidden = page.type !== 'image';

  const token = ++previewToken;
  eraserPage(null);
  writerPage(null);
  eraserHint(page);
  writerHint();
  const box = pv.wrap.getBoundingClientRect();
  previewRoom = roomOf(box);
  const [vw, vh] = visualSize(page);
  const whole = Math.min(box.width / vw, box.height / vh);
  const fit = Math.max(0.05, previewZoomed ? Math.max(whole, Math.min(PREVIEW_ZOOM, (box.width - 24) / vw)) : whole);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const draw = async () => {
    const canvas = await renderPage(state.pages[indexOfPage(previewId)], { scale: fit * dpr, rotation: page.rotation, added: !writing() });
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;
    return canvas;
  };
  try {
    const source = state.sources.get(page.sourceId);
    const written = async () => (page.added ? (await prepareItems(page.added), page.added.filter((item) => item.kind !== 'watermark').map(itemBox)) : []);
    // Erasing goes over a watermark as it's shown, which is over all the page.
    const marked = page.added?.some((item) => item.kind === 'watermark') ?? false;
    const [canvas, fields, boxes, writtenBoxes] = await Promise.all([
      draw(), fieldsToFill(page), page.type === 'pdf' ? fieldBoxes(source, page.index) : [], written(),
    ]);
    if (token !== previewToken) return;
    const sheet = document.createElement('div');
    sheet.className = 'pv-sheet';
    sheet.append(canvas);
    if (fields.length) {
      pv.sub.textContent = [describePage(page), describeFields(fields)].filter(Boolean).join(' · ');
      const pdfPage = await source.pdf.getPage(page.index + 1);
      if (token !== previewToken) return;
      const viewport = pdfPage.getViewport({ scale: fit, rotation: normAngle(pdfPage.rotate + page.rotation) });
      const layer = formLayer(page, fields, viewport, {
        onChange: (field, value) => fillIn(field, value, { page, fields, sheet, layer, draw, current: () => token === previewToken }),
        onSign: (field) => {
          const position = indexOfPage(page.id);
          pv.dlg.close();
          openSaveDialog({ sign: true, place: { page: position, widget: field.id.split('R').map(Number) } });
        },
      });
      sheet.append(layer);
    }
    pv.wrap.replaceChildren(sheet);
    // What had the focus may be gone, such as a field of another page: the keys need it here.
    if (document.activeElement === document.body) pv.stage.focus({ preventScroll: true });
    eraserPage(page, sheet, {
      fields: boxes,
      written: writtenBoxes,
      redraw: renderPreview,
      onErased: (change, { overWritten }) => {
        quietly(change);
        if (page.type === 'pdf' || overWritten || marked) showUnderFields(page.id, sheet, draw, () => token === previewToken, overWritten || marked);
      },
    });
    writerPage(page, sheet, { onChange: quietly });
  } catch (err) {
    if (token === previewToken) reportError(t('Couldn’t show this page'), err);
  }
}

/**
 * Draw the page again if something was just erased under its form fields, or under
 * what's written on it or its watermark (overWritten): the eraser leaves the fields and
 * what's written out of what it paints, and paints over the watermark.
 */
async function showUnderFields(id, sheet, draw, current, overWritten = false) {
  try {
    const page = pageById(id);
    if (!overWritten && !(await annotsLeft(state.sources.get(page.sourceId), page)).fields) return;
    const canvas = await draw();
    // More may have been erased meanwhile, which draws it again.
    if (!current() || pageById(id)?.erased !== page.erased || pageById(id)?.added !== page.added) return;
    sheet.querySelector('canvas').replaceWith(canvas);
    eraserCanvas();
  } catch (err) {
    if (current()) reportError(t('Couldn’t show this page'), err);
  }
}

/** The page's fields that can be filled in or signed in, from the preview. */
async function fieldsToFill(page) {
  const source = page.type === 'pdf' ? state.sources.get(page.sourceId) : null;
  if (!source || (source.form && !source.form.widgets)) return [];
  const fields = await pageFields(source, page.index);
  // A certification that allows no changes allows no values either.
  if (source.signatures?.locked) return [];
  return source.lib ? fields : fields.filter((f) => f.kind !== 'signature');
}

function describeFields(fields) {
  const n = new Set(fields.filter((f) => f.kind !== 'signature').map((f) => f.key)).size;
  return n ? tn(n, '{n} field to fill in', '{n} fields to fill in') : '';
}

// One value at a time, as each builds on the pages the one before left.
let filling = Promise.resolve();

/** Give a field a value, as one undoable step, and draw the page with it. */
function fillIn(field, value, { page, fields, sheet, layer, draw, current }) {
  filling = filling
    .then(async () => {
      const before = state.pages;
      const after = await withFieldValue(before, page.id, field, value);
      if (state.pages !== before) throw new Error(t('The pages changed meanwhile. Try again.'));
      quietly(() => commit(after));
      if (!current()) return;
      updateLayer(layer, after[indexOfPage(page.id)], fields);
      const canvas = await draw();
      if (current()) sheet.querySelector('canvas').replaceWith(canvas);
    })
    .catch((err) => reportError(t('Couldn’t fill in the field'), err));
  return filling;
}

/** The page as wide as the window, to read or fill it in, or else whole. */
function setPreviewZoom(on) {
  previewZoomed = on;
  pv.wrap.classList.toggle('zoomed', on);
  pv.zoom.setAttribute('aria-pressed', String(on));
  pv.zoom.querySelector('use').setAttribute('href', on ? '#i-zoom-out' : '#i-zoom-in');
}

function previewZoom() {
  setPreviewZoom(!previewZoomed);
  pv.wrap.scrollTo(0, 0);
  renderPreview();
}

function previewStep(delta) {
  finishText();
  const i = indexOfPage(previewId) + delta;
  if (i < 0 || i >= state.pages.length) return;
  previewId = state.pages[i].id;
  previewDeleted = null;
  renderPreview();
}

function previewRotate(delta) {
  finishText();
  quietly(() => actions.rotate(delta, [previewId]));
  renderPreview();
}

function previewDelete() {
  finishText();
  const i = indexOfPage(previewId);
  const neighbour = state.pages[i + 1] ?? state.pages[i - 1];
  quietly(() => actions.remove([previewId]));
  previewDeleted = { id: previewId, pages: state.pages };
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
pv.zoom.addEventListener('click', previewZoom);
$('#pv-erase').addEventListener('click', () => toggleErasing());
$('#pv-photo').addEventListener('click', () => {
  finishText();
  openPhotoDialog(previewId);
});
$('#eraser-done').addEventListener('click', () => setErasing(false));
$('#pv-write').addEventListener('click', () => toggleWriting());
$('#writer-done').addEventListener('click', () => setWriting(false));
for (const which of ['eraser', 'writer']) {
  $(`#${which}-undo`).addEventListener('click', previewUndo);
  $(`#${which}-redo`).addEventListener('click', previewRedo);
}
$('#pv-delete').addEventListener('click', previewDelete);
$('#pv-close').addEventListener('click', () => pv.dlg.close());
pv.dlg.addEventListener('click', (e) => {
  if (erasing() || writing()) return; // a box can end outside the page, and so can what's moved
  if (e.target === pv.dlg || e.target.id === 'pv-stage' || e.target === pv.wrap) pv.dlg.close();
});
pv.dlg.addEventListener('keydown', (e) => {
  const slider = e.target.closest('input[type="range"]');
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // In a field, undoing is for what's being typed, if there's any.
  const undoing = (e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y') && !isTyping(e.target);
  if (e.target.closest('input, select, textarea') && !slider && !undoing) return;
  if (slider && /^(Arrow|Page|Home|End)/.test(key)) return;
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') e.shiftKey ? previewRedo() : previewUndo();
    else if (key === 'y') previewRedo();
    else return;
  } else if (e.altKey) return;
  else if (key === 'e') toggleErasing();
  else if (key === 'w') toggleWriting();
  else if (erasing() && eraserKey(key)) {
    // It was one of the eraser's.
  } else if (writing() && writerKey(key, e)) {
    // It was one of writing's.
  } else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp') previewStep(-1);
  else if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') previewStep(1);
  else if (key === 'r') previewRotate(e.shiftKey ? -90 : 90);
  else if (key === 'l') previewRotate(-90);
  else if (key === 'z') previewZoom();
  else if (key === 'Delete') previewDelete();
  else return;
  e.preventDefault();
});
pv.dlg.addEventListener('close', () => {
  finishText();
  previewToken++;
  setErasing(false);
  setWriting(false);
  eraserPage(null);
  writerPage(null);
  pv.wrap.replaceChildren();
});
let resizing = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = setTimeout(() => {
    resizing = 0;
    if (pv.dlg.open) renderPreview();
  }, 150);
});
// The eraser's bar takes room from the page, more or less of it with what it says.
new ResizeObserver(() => {
  if (pv.dlg.open && !resizing && roomOf(pv.wrap.getBoundingClientRect()) !== previewRoom) renderPreview();
}).observe(pv.wrap);

// ---- Shortcuts ----

export const openHelp = () => $('#dlg-help').showModal();
