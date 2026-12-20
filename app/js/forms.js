// PDF forms: what fields a PDF has, the values typed into them, and keeping
// them working when pages go into a new PDF.
//
// A form lives in two places: each field's box is an annotation of its page
// (a widget), and the document lists its fields in its catalog's AcroForm.
// Copying pages takes the boxes but not the list, which leaves fields that
// other programs either ignore or repair when they open the file, and that
// repair breaks a certification. copyPdfPages() rebuilds the list.
//
// Values are kept on the app's page objects (page.values), by widget, as
// pdf.js takes them: { '12R': { value } }. pdf.js draws them and works out how the
// filled-in fields look in the PDF.

import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFObjectCopier, PDFPage, PDFRef, PDFStream,
  PDFString,
} from '../vendor/pdf-lib.esm.min.js';
import './pdf-lib-fix.js';
import { loadUnlocked } from './crypt.js';
import { touches } from './erase.js';
import { openPdf } from './pdfjs.js';
import { isSignatureField, updatePdf, viewRect } from './sign.js';
import { state } from './store.js';

const N = (key) => PDFName.of(key);
const MAX_DEPTH = 16; // of fields within fields

const FLAG = { hidden: 2, print: 4, noView: 32, readOnly: 64, locked: 128 }; // of annotations
const FIELD = { readOnly: 1, pushButton: 1 << 16, edit: 1 << 18 }; // of fields

// ---- What a PDF has ----

/**
 * The form of a pdf-lib document: { widgets: whether it has fields at all,
 * fillable: how many can be filled in, pages: the indexes of the pages they are
 * on, loose: whether some fields are missing from the document's list }.
 */
export function formInfo(doc) {
  const info = { widgets: false, fillable: 0, pages: [], loose: false };
  try {
    const listed = new Set(array(acroForm(doc)?.lookup(N('Fields'))));
    const fillable = new Set();
    doc.getPages().forEach((page, index) => {
      let here = false;
      for (const { dict, ref } of widgetsOf(page)) {
        info.widgets = true;
        const field = terminalField(dict, ref);
        if (!listed.has(rootField(dict, ref).ref)) info.loose = true;
        if (!isFillable(dict)) continue;
        fillable.add(field.ref ?? field.dict);
        here = true;
      }
      if (here) info.pages.push(index);
    });
    info.fillable = fillable.size;
  } catch (err) {
    console.warn('A form PDF Tool can’t read:', err);
  }
  return info;
}

/**
 * The places for signatures nobody has signed in yet, also those missing from
 * the document's list of fields: [{ ref, widget, name, page, rect }] (see
 * emptySignatureFields in sign.js). rect is in the page's own coordinates.
 */
export function signaturePlaces(doc) {
  const places = [];
  const seen = new Set();
  doc.getPages().forEach((page, index) => {
    for (const { dict, ref } of widgetsOf(page)) {
      try {
        const field = terminalField(dict, ref);
        if (!ref || !field.ref || seen.has(field.ref) || !isSignatureField(dict)) continue;
        if (inherited(dict, 'V') instanceof PDFDict || number(dict.lookup(N('F'))) & FLAG.hidden) continue;
        const rect = dict.lookup(N('Rect'), PDFArray).asRectangle();
        if (rect.width < 4 || rect.height < 4) continue; // a field meant for an invisible signature
        seen.add(field.ref);
        places.push({ ref: numbers(field.ref), widget: numbers(ref), name: fullName(dict) || 'Signature', page: index, rect });
      } catch {
        /* a field that can't be used */
      }
    }
  });
  return places;
}

/** Where a signature place is on its page as displayed, with the page turned further by rotation. */
export const placeBox = (doc, place, rotation = 0) => viewRect(doc.getPage(place.page), place.rect, rotation);

/**
 * The fields on a page, for showing them: [{ id, key, kind, name, label, rect,
 * rotation, value, on, options, ... }]. Widgets with the same key are the same
 * field. kind: 'text', 'check', 'radio', 'choice', 'list' or 'signature'.
 */
export async function pageFields(source, index) {
  const cache = (source.fields ??= new Map());
  if (!cache.has(index)) cache.set(index, readFields(source, index));
  return cache.get(index);
}

async function readFields(source, index) {
  const page = await source.pdf.getPage(index + 1);
  const fields = [];
  for (const a of await page.getAnnotations()) {
    if (a.subtype !== 'Widget' || a.annotationFlags & (FLAG.hidden | FLAG.noView) || !isName(a.id)) continue;
    const kind =
      a.fieldType === 'Sig' ? 'signature' :
      a.fieldType === 'Tx' ? 'text' :
      a.fieldType === 'Ch' ? (a.combo ? 'choice' : 'list') :
      a.checkBox ? 'check' : a.radioButton ? 'radio' : null;
    if (!kind || (kind !== 'signature' && a.readOnly) || (kind === 'signature' && isSigned(source, a))) continue;
    const on = kind === 'check' ? a.exportValue : kind === 'radio' ? a.buttonValue : null;
    const values = [a.fieldValue].flat().filter((v) => typeof v === 'string');
    fields.push({
      id: a.id,
      key: fieldKey(source, a),
      kind,
      page: index,
      name: a.fieldName || '',
      label: a.alternativeText || a.fieldName || '',
      rect: a.rect,
      rotation: a.rotation || 0,
      // Of buttons, the name of the state that's on, or null; of lists, every chosen value.
      value: on !== null ? (values[0] && values[0] !== 'Off' ? values[0] : null) : kind === 'list' ? values : (values[0] ?? ''),
      on,
      options: (a.options ?? []).map((o) => ({ value: o.exportValue, label: o.displayValue })),
      multiple: Boolean(a.multiSelect),
      editable: Boolean(a.fieldFlags & FIELD.edit),
      multiline: Boolean(a.multiLine),
      secret: Boolean(a.password),
      required: Boolean(a.required),
      maxLength: a.maxLen > 0 ? a.maxLen : null,
      align: ['left', 'center', 'right'][a.textAlignment] ?? 'left',
      fontSize: a.defaultAppearanceData?.fontSize || 0, // 0: to fit the box
    });
  }
  return fields;
}

/** Whether someone has signed in a signature field. pdf.js doesn't say: its value there is always null. */
function isSigned(source, annotation) {
  const dict = source.lib?.context.lookup(refOf(annotation.id));
  return dict instanceof PDFDict && isSignedField(dict);
}

const isSignedField = (dict) => isSignatureField(dict) && inherited(dict, 'V') instanceof PDFDict;

/** What identifies a widget's field: the field itself, as names can be repeated. */
function fieldKey(source, annotation) {
  if (!source.lib) return annotation.fieldName || annotation.id;
  const ref = refOf(annotation.id);
  const dict = source.lib.context.lookup(ref);
  return dict instanceof PDFDict ? String(terminalField(dict, ref).ref) : annotation.id;
}

// ---- Where something was erased ----

const left = new WeakMap(); // page -> Promise of what's left of it

/**
 * What's left of a page's annotations (form fields, links, comments…) where parts
 * of it were erased: { positions: in its list, hidden: pdf.js's names of them, to leave
 * them out of the page's picture, fields: the names of its fields if something was
 * erased under any of them, or else null, rects: where they are, in a PDF whose pages
 * were added as images }. Fields aren't erased: they stay over the
 * page, with their values. Anything else that was erased even in part is gone as such:
 * what's still to be seen of it is in the picture.
 */
export function annotsLeft(source, page) {
  if (!left.has(page)) left.set(page, findAnnotsLeft(source, page));
  return left.get(page);
}

async function findAnnotsLeft(source, page) {
  const pdfPage = await source.pdf.getPage(page.index + 1);
  const viewport = pdfPage.getViewport({ scale: 1 });
  if (!source.lib) {
    const fields = (await pdfPage.getAnnotations()).filter((a) => a.subtype === 'Widget' && a.fieldType !== 'Sig' && isName(a.id));
    const touched = fields.some((a) => touches(page.erased, boxOf(viewport, a.rect)));
    return { positions: new Set(), hidden: [], fields: touched ? fields.map((a) => a.id) : null, rects: fields.map((a) => a.rect) };
  }
  const annots = source.lib.getPage(page.index).node.lookup(N('Annots'));
  const all = array(annots).flatMap((value, position) => {
    const dict = annots.lookup(position);
    if (!(dict instanceof PDFDict)) return [];
    const type = dict.lookup(N('Subtype'));
    const ref = value instanceof PDFRef ? value : null;
    const field = isWidget(dict) && !isSignedField(dict); // of a signature, only its look can be kept
    const touched = type !== N('Popup') && rectTouched(page, viewport, dict);
    // pdf.js can't leave out what has no name, other than links, which it doesn't draw.
    const gone = !field && (touched || (!ref && type !== N('Link') && type !== N('Popup')));
    return [{ position, dict, ref, type, field, touched, gone }];
  });
  // What belongs to something that's gone goes too: a comment's window, the answers to it.
  const goneRefs = new Set(all.filter((a) => a.gone).map((a) => a.ref));
  for (let before = -1; before !== goneRefs.size; ) {
    before = goneRefs.size;
    for (const a of all) {
      const of = [a.dict.get(N('IRT')), a.type === N('Popup') && a.dict.get(N('Parent'))].filter((ref) => ref instanceof PDFRef);
      const owner = a.type === N('Popup') && all.some((b) => b.gone && a.ref && b.dict.get(N('Popup')) === a.ref);
      if (!a.gone && (owner || of.some((ref) => goneRefs.has(ref)))) a.gone = true;
      if (a.gone && a.ref) goneRefs.add(a.ref);
    }
  }
  const stay = all.filter((a) => !a.gone);
  const fields = all.filter((a) => a.field);
  const names = (some) => some.flatMap((a) => (a.ref ? [idOf(a.ref)] : []));
  return { positions: new Set(stay.map((a) => a.position)), hidden: names(stay), fields: fields.some((a) => a.touched) ? names(fields) : null };
}

function rectTouched(page, viewport, dict) {
  const rect = array(dict.lookup(N('Rect'))).map((value, i) => number(dict.lookup(N('Rect')).lookup(i)));
  return rect.length !== 4 || touches(page.erased, boxOf(viewport, rect));
}

function boxOf(viewport, rect) {
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** Where a page's fields are (see pageFields), as boxes like those erased on it. */
export async function fieldBoxes(source, index) {
  const viewport = (await source.pdf.getPage(index + 1)).getViewport({ scale: 1 });
  return (await pageFields(source, index)).map((field) => boxOf(viewport, field.rect));
}

/**
 * Draw the fields of a page, with values, on a canvas with the rest of it. They can't
 * be drawn by themselves from the PDF they're in, so it's from one with nothing else.
 */
export async function drawFields(source, index, values, canvasContext, viewport, annotationMode) {
  const { pdf, pages, names } = await (source.fieldsAlone ??= takeFields(source));
  const page = await pdf.getPage(pages.indexOf(index) + 1);
  const own = {};
  for (const id in values) if (names.has(id)) own[names.get(id)] = values[id];
  await withValues(pdf, own, () => page.render({ canvasContext, viewport, annotationMode, background: 'rgba(0, 0, 0, 0)' })).promise;
  page.cleanup();
}

/** A PDF with nothing but the fields of another: { pdf: pdf.js's, pages: the index each page had, names: new ones by old }. */
async function takeFields(source) {
  await source.lib.flush();
  const doc = await PDFDocument.create();
  const copier = PDFObjectCopier.for(source.lib.context, doc.context);
  const originals = source.lib.getPages();
  for (const page of originals) copier.traversedObjects.set(page.ref, PDFNull);
  const pages = [];
  const names = new Map();
  originals.forEach((original, index) => {
    const widgets = widgetsOf(original).filter(({ dict }) => !isSignedField(dict));
    if (!widgets.length) return;
    const annots = widgets.map(({ dict, ref }) => {
      const copy = copier.copy(ref ?? dict);
      if (ref) names.set(idOf(ref), idOf(copy));
      return copy;
    });
    pages.push(index);
    doc.addPage().node.set(N('Annots'), doc.context.obj(annots));
  });
  const form = doc.context.obj({ Fields: [] });
  for (const key of ['DR', 'DA', 'Q', 'NeedAppearances']) {
    const value = acroForm(source.lib)?.get(N(key));
    if (value) form.set(N(key), copier.copy(value));
  }
  doc.catalog.set(N('AcroForm'), form);
  return { pdf: await openPdf(await doc.save(), () => null), pages, names };
}

// ---- Values ----

/** A field's value on a page: as typed, or else the PDF's own. */
export function fieldValue(page, field) {
  const typed = page.values?.[field.id];
  if (!typed) return field.value;
  if (field.on === null) return typed.value;
  return typed.value ? field.on : null;
}

/**
 * The pages, with a field of one of them given a value. Its other widgets get
 * it too, also those on the other pages of the same copy of the file.
 */
export async function withFieldValue(pages, pageId, field, value) {
  const page = pages.find((p) => p.id === pageId);
  const copies = copyNumbers(pages);
  const copy = copies.get(page);
  const source = state.sources.get(page.sourceId);
  const unchanged = JSON.stringify(value) === JSON.stringify(field.value);
  const out = [];
  for (const p of pages) {
    const same = p.type === 'pdf' && p.sourceId === page.sourceId && copies.get(p) === copy;
    const widgets = same && (p === page || source.form?.pages.includes(p.index))
      ? (await pageFields(source, p.index)).filter((f) => f.key === field.key)
      : [];
    if (!widgets.length) {
      out.push(p);
      continue;
    }
    const values = { ...p.values };
    for (const f of widgets) {
      if (unchanged) delete values[f.id];
      else values[f.id] = { value: f.on === null ? value : f.on === value };
    }
    const { values: _, ...rest } = p;
    out.push(Object.keys(values).length ? { ...rest, values } : rest);
  }
  return out;
}

/** Which copy of its file's page each page is: 0 for the first, 1 for a duplicate of it... */
function copyNumbers(pages) {
  const seen = new Map();
  const copies = new Map();
  for (const p of pages) {
    if (p.type !== 'pdf') continue;
    const key = `${p.sourceId}:${p.index}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    copies.set(p, n);
  }
  return copies;
}

/** The values of all the pages together, or null when nothing was filled in. */
export function allValues(pages) {
  const values = {};
  for (const p of pages) for (const id in p.values) values[id] ??= p.values[id];
  return Object.keys(values).length ? values : null;
}

/**
 * Run something of pdf.js with the fields holding values. pdf.js reads them
 * before returning, so each page drawn can have its own.
 */
export function withValues(pdf, values, run) {
  if (!values) return run();
  const storage = pdf.annotationStorage;
  for (const id in values) storage.setValue(id, { ...values[id] });
  try {
    return run();
  } finally {
    for (const id in values) storage.remove(id);
  }
}

/** The PDF (bytes) with values filled in, as an update after its bytes, which keeps its signatures. */
export async function fillPdf(source, bytes, values) {
  const filled = await filledDocument(source, values);
  return updatePdf(bytes, source.protection?.crypt ?? '', (doc, changed) => {
    const copier = PDFObjectCopier.for(filled.context, doc.context);
    for (const [ref] of doc.context.enumerateIndirectObjects()) copier.traversedObjects.set(ref, ref); // it has those
    for (const id in values) {
      const ref = refOf(id);
      const widget = doc.context.lookup(ref);
      if (!(widget instanceof PDFDict)) continue;
      const field = terminalField(widget, ref);
      takeFilled(filled, copier, ref, widget, field.dict);
      changed.add(ref);
      if (field.ref) changed.add(field.ref);
    }
  });
}

/** The PDF as pdf.js saves it with values filled in, to take its filled-in fields from. */
async function filledDocument(source, values) {
  const bytes = await withValues(source.pdf, values, () => source.pdf.saveDocument());
  const crypt = source.protection?.crypt;
  return crypt ? loadUnlocked(bytes, crypt) : PDFDocument.load(bytes, { updateMetadata: false });
}

/**
 * Give a widget, and the field it belongs to, what it was filled in with in
 * filled: the value and how it looks. Not the time it was changed, which some
 * programs take for a change that a certified PDF doesn't allow.
 */
function takeFilled(filled, copier, ref, widget, field) {
  const from = filled.context.lookup(ref);
  if (!(from instanceof PDFDict)) return;
  const take = (key, value, into) => (value === undefined ? into.delete(N(key)) : into.set(N(key), copier.copy(value)));
  for (const key of ['AP', 'AS']) take(key, from.get(N(key)), widget);
  if (widget !== field) widget.delete(N('V'));
  take('V', inherited(from, 'V'), field);
  // The value as rich text. A list's may also be there as positions (I), which
  // count for nothing once they differ from the value.
  field.delete(N('RV'));
}

// ---- Pages copied into a new PDF ----

const places = new WeakMap(); // document -> Map of `${position} ${widget}` -> field

/** In a document made by copyPdfPages, the field [number, generation] a signature place became. */
export const copiedField = (doc, position, widget) => places.get(doc)?.get(`${position} ${PDFRef.of(...widget)}`) ?? null;

/**
 * Copy the pages that come from PDFs into a new document, with their form
 * fields and what was filled in. Resolves to their PDFPages, by position in
 * pages. Add them to the document, then call finishForm().
 *   stamps: whether the stamps of signatures, which can't be kept, stay as pictures
 */
export async function copyPdfPages(out, pages, { stamps = true } = {}) {
  const copied = new Array(pages.length);
  const bySource = new Map();
  pages.forEach((p, position) => {
    const source = state.sources.get(p.sourceId);
    if (p.type !== 'pdf' || source.raster) return;
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source).push(position);
  });
  const copies = copyNumbers(pages);
  const form = new FormBuilder(out, stamps);
  places.set(out, form.places);

  for (const [source, positions] of bySource) {
    await source.lib.flush();
    const originals = source.lib.getPages();
    // One copier for all of a source's pages, so the fonts and images they
    // share are copied once. What points to a page (links, fields) then points
    // to its copy, or to nothing when that page is left out, instead of
    // bringing a hidden copy of it along.
    const copier = PDFObjectCopier.for(source.lib.context, out.context);
    for (const page of originals) copier.traversedObjects.set(page.ref, PDFNull);
    await dropErased(copier, source, positions.map((position) => pages[position]));
    const refs = new Map(positions.map((position) => [position, out.context.nextRef()]));
    for (const position of positions.toReversed()) copier.traversedObjects.set(originals[pages[position].index].ref, refs.get(position));

    const groups = new Map(); // copy number -> its pages
    for (const position of positions) {
      const original = originals[pages[position].index];
      const leaf = copier.copy(original.node);
      out.context.assign(refs.get(position), leaf);
      copied[position] = PDFPage.of(leaf, refs.get(position), out);
      const hasFields = widgetsOf(original).length > 0;
      const annots = leaf.lookup(N('Annots'));
      if (pages[position].erased && annots instanceof PDFArray) {
        const { positions: stay } = await annotsLeft(source, pages[position]);
        const some = annots.asArray().map((annot, i) => (stay.has(i) ? annot : PDFNull));
        // addPage() goes through them along with the original's, so there each keeps its position.
        leaf.set(N('Annots'), out.context.obj(hasFields ? some : some.filter((annot) => annot !== PDFNull)));
      }
      if (!hasFields) continue;
      const copy = copies.get(pages[position]);
      if (!groups.has(copy)) groups.set(copy, []);
      groups.get(copy).push(position);
    }
    if (!groups.size) continue;

    const origin = form.addSource(source.lib, copier);
    for (const group of groups.values()) {
      const values = allValues(group.map((position) => pages[position]));
      const copy = form.addCopy(origin);
      if (values) {
        copy.filled = await filledDocument(source, values);
        copy.filledCopier = PDFObjectCopier.for(copy.filled.context, out.context);
        // What it shares with the original, such as fonts, is already copied.
        for (const [from, to] of copier.traversedObjects) copy.filledCopier.traversedObjects.set(from, to);
      }
      for (const position of group) form.addPage(copy, copied[position], originals[pages[position].index], position, pages[position].values);
      form.keepOrder(copy);
    }
  }
  form.finish();
  return copied;
}

/**
 * Have the copier put nothing where something else points to an annotation that was
 * erased, which would bring it along. Not one that stays on another copy of its page.
 */
async function dropErased(copier, source, pages) {
  const stay = new Set();
  const gone = new Set();
  for (const page of pages) {
    const annots = source.lib.getPage(page.index).node.lookup(N('Annots'));
    const positions = page.erased ? (await annotsLeft(source, page)).positions : null;
    array(annots).forEach((value, i) => value instanceof PDFRef && (!positions || positions.has(i) ? stay : gone).add(value));
  }
  for (const ref of gone) if (!stay.has(ref)) copier.traversedObjects.set(ref, PDFNull);
}

/** Builds a new document's list of fields from the widgets on the pages copied into it. */
class FormBuilder {
  constructor(doc, stamps) {
    this.doc = doc;
    this.context = doc.context;
    this.stamps = stamps;
    this.places = new Map();
    this.roots = []; // { ref, dict, origin }
    this.resources = this.context.obj({});
    this.order = []; // of calculation
    this.needAppearances = false;
    this.signatures = false;
  }

  /** A PDF fields come from: its form's defaults, which the new form may not share. */
  addSource(lib, copier) {
    const form = acroForm(lib);
    const origin = { fields: [], renamed: new Map(), DA: form?.lookup(N('DA')), Q: form?.lookup(N('Q')), order: array(form?.lookup(N('CO'))), copier };
    if (form?.lookup(N('NeedAppearances')) === PDFBool.True) this.needAppearances = true;
    const resources = form?.lookup(N('DR'));
    if (resources instanceof PDFDict) this.mergeResources(copier.copy(resources), origin);
    return origin;
  }

  mergeResources(resources, origin) {
    for (const [category, entries] of resources.entries()) {
      const added = this.context.lookup(entries);
      if (!(added instanceof PDFDict)) {
        if (!this.resources.has(category)) this.resources.set(category, entries);
        continue;
      }
      let merged = this.resources.lookup(category);
      if (!(merged instanceof PDFDict)) {
        merged = this.context.obj({});
        this.resources.set(category, merged);
      }
      for (const [key, value] of added.entries()) {
        if (!merged.has(key)) merged.set(key, value);
        else if (category === N('Font') && !sameFont(merged.lookup(key), added.lookup(key))) {
          let n = 2;
          while (merged.has(N(`${key.decodeText()}_${n}`))) n++;
          const name = `${key.decodeText()}_${n}`;
          merged.set(N(name), value);
          origin.renamed.set(key.decodeText(), name);
        }
      }
    }
  }

  /** One copy of a PDF's pages: duplicated pages get fields of their own. */
  addCopy(origin) {
    return { origin, filled: null, filledCopier: null, nodes: new Map(), moved: new Map() };
  }

  addPage(copy, page, original, position, values) {
    const annots = page.node.Annots();
    const originals = original.node.Annots();
    const kept = [];
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (annots.get(i) === PDFNull) continue; // erased
      if (!isWidget(annot)) {
        kept.push(annots.get(i));
        continue;
      }
      const from = originals.get(i);
      const typed = from instanceof PDFRef ? values?.[idOf(from)] : null;
      const ref = this.addWidget(copy, annot, page.ref, from, position, typed);
      if (!ref) continue;
      kept.push(ref);
      copy.moved.set(annots.get(i), ref);
    }
    page.node.set(N('Annots'), this.context.obj(kept));
  }

  /** The order its fields are calculated in. */
  keepOrder({ origin, moved }) {
    for (const from of origin.order) {
      const ref = moved.get(origin.copier.traversedObjects.get(from));
      if (ref) this.order.push(ref);
    }
  }

  addWidget(copy, annot, pageRef, from, position, typed) {
    const { context } = this;
    const signature = isSignatureField(annot);
    if (isSignedField(annot)) return this.stamps ? this.addStamp(annot, pageRef) : null;

    // Always a copy: the same widget can be on several of the new pages.
    const dict = annot.clone(context);
    const ref = context.register(dict);
    dict.set(N('P'), pageRef);
    copy.origin.fields.push(dict);
    const parent = this.addField(copy, annot.get(N('Parent')));
    if (parent) {
      dict.set(N('Parent'), parent.ref);
      parent.dict.lookup(N('Kids')).push(ref);
    } else {
      dict.delete(N('Parent'));
      this.roots.push({ ref, dict, origin: copy.origin });
    }
    const field = parent && !dict.has(N('T')) ? parent : { ref, dict };
    if (signature) {
      this.signatures = true;
      if (from instanceof PDFRef) this.places.set(`${position} ${from}`, numbers(field.ref));
    }
    if (typed && copy.filled) {
      takeFilled(copy.filled, copy.filledCopier, from, dict, field.dict);
      field.dict.delete(N('I'));
    }
    return ref;
  }

  /** The new field for one a copied widget belongs to, with the fields it's within. */
  addField(copy, from, depth = 0) {
    if (from === undefined || depth > MAX_DEPTH) return null;
    if (copy.nodes.has(from)) return copy.nodes.get(from);
    const original = this.context.lookup(from);
    if (!(original instanceof PDFDict)) return null;
    const dict = original.clone(this.context);
    const node = { dict, ref: this.context.register(dict) };
    copy.nodes.set(from, node);
    copy.moved.set(from, node.ref);
    copy.origin.fields.push(dict);
    dict.set(N('Kids'), this.context.obj([]));
    const parent = this.addField(copy, original.get(N('Parent')), depth + 1);
    if (parent) {
      dict.set(N('Parent'), parent.ref);
      parent.dict.lookup(N('Kids')).push(node.ref);
    } else {
      dict.delete(N('Parent'));
      this.roots.push({ ...node, origin: copy.origin });
    }
    return node;
  }

  /** A signature's stamp, as a picture that no longer claims to be a signature. */
  addStamp(annot, pageRef) {
    const rect = annot.lookup(N('Rect'));
    const look = annot.lookup(N('AP'))?.get(N('N'));
    if (!look || !(rect instanceof PDFArray)) return null;
    const { width, height } = rect.asRectangle();
    if (Math.abs(width) < 1 || Math.abs(height) < 1) return null;
    return this.context.register(
      this.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: rect, F: FLAG.print | FLAG.readOnly | FLAG.locked, AP: { N: look }, P: pageRef }),
    );
  }

  finish() {
    if (!this.roots.length) return;
    const { context, resources } = this;
    const taken = new Set();
    for (const { ref, dict, origin } of this.roots) {
      // Fields with the same name would be one field, showing the same value.
      const name = text(dict.lookup(N('T'))) || 'Field';
      let unique = name;
      for (let n = 2; taken.has(unique); n++) unique = `${name}_${n}`;
      taken.add(unique);
      if (unique !== text(dict.lookup(N('T')))) dict.set(N('T'), PDFHexString.fromText(unique));
      for (const key of ['DA', 'Q']) if (origin[key] && !dict.has(N(key))) dict.set(N(key), origin[key]);
    }
    let fonts = resources.lookup(N('Font'));
    if (!(fonts instanceof PDFDict)) {
      fonts = context.obj({});
      resources.set(N('Font'), fonts);
    }
    for (const origin of new Set(this.roots.map((r) => r.origin))) {
      for (const dict of origin.fields) {
        const look = text(dict.lookup(N('DA')));
        const font = look && /\/([^\s/()<>[\]{}%]+)(?=\s+[-+.\d]+\s+Tf)/.exec(look)?.[1];
        if (!font) continue;
        const name = origin.renamed.get(font) ?? font;
        if (name !== font) dict.set(N('DA'), PDFString.of(look.replace(`/${font}`, () => `/${name}`)));
        // Fields that came without their form lack its fonts too.
        if (!fonts.has(N(name))) fonts.set(N(name), context.register(standardFont(context, name)));
      }
    }
    if (!fonts.has(N('Helv'))) fonts.set(N('Helv'), context.register(standardFont(context, 'Helv')));

    const form = context.obj({ Fields: this.roots.map((r) => r.ref), DR: resources, DA: PDFString.of('/Helv 0 Tf 0 g') });
    if (this.order.length) form.set(N('CO'), context.obj(this.order));
    if (this.needAppearances) form.set(N('NeedAppearances'), PDFBool.True);
    if (this.signatures) form.set(N('SigFlags'), PDFNumber.of(1));
    this.doc.catalog.set(N('AcroForm'), context.register(form));
  }
}

/** Once the pages are in the document, drop what copying them left behind: the fields they had, replaced by new ones. */
export function finishForm(doc) {
  const { context } = doc;
  const reached = new Set();
  const pending = Object.values(context.trailerInfo);
  while (pending.length) {
    const object = pending.pop();
    if (object instanceof PDFRef) {
      if (reached.has(object)) continue;
      reached.add(object);
      pending.push(context.lookup(object));
    } else if (object instanceof PDFArray) pending.push(...object.asArray());
    else if (object instanceof PDFDict) pending.push(...object.values());
    else if (object instanceof PDFStream) pending.push(object.dict);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!reached.has(ref)) context.delete(ref);
}

/** One of the fonts every PDF program has, by the names forms usually give them. */
function standardFont(context, name) {
  const base =
    { ZaDb: 'ZapfDingbats', HeBo: 'Helvetica-Bold', TiRo: 'Times-Roman', TiBo: 'Times-Bold', Cour: 'Courier', CoBo: 'Courier-Bold' }[name] ??
    (/^(Helvetica|Times|Courier)-\w+$/.test(name) ? name : 'Helvetica');
  const font = { Type: 'Font', Subtype: 'Type1', BaseFont: base };
  return context.obj(base === 'ZapfDingbats' ? font : { ...font, Encoding: 'WinAnsiEncoding' });
}

/** Whether two fonts with the same name in different PDFs are the same: only certain for those not embedded. */
function sameFont(a, b) {
  if (a === b) return true;
  if (!(a instanceof PDFDict) || !(b instanceof PDFDict)) return false;
  if (a.has(N('FontDescriptor')) || b.has(N('FontDescriptor')) || a.has(N('DescendantFonts')) || b.has(N('DescendantFonts'))) return false;
  return ['Subtype', 'BaseFont', 'Encoding'].every((key) => String(a.lookup(N(key))) === String(b.lookup(N(key))));
}

// ---- Reading the PDF's objects ----

const acroForm = (doc) => {
  const form = doc.catalog.lookup(N('AcroForm'));
  return form instanceof PDFDict ? form : null;
};
const array = (value) => (value instanceof PDFArray ? value.asArray() : []);
const number = (value) => (value instanceof PDFNumber ? value.asNumber() : 0);
const text = (value) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '');
const numbers = (ref) => [ref.objectNumber, ref.generationNumber];
const isWidget = (annot) => annot instanceof PDFDict && annot.lookup(N('Subtype')) === N('Widget');

/** pdf.js's name for an object: '12R', or '12R1' for another generation than 0. */
const idOf = (ref) => `${ref.objectNumber}R${ref.generationNumber || ''}`;
const isName = (id) => /^\d+R\d*$/.test(id);
const refOf = (id) => PDFRef.of(...id.split('R').map(Number));

/** The widgets on a page: [{ dict, ref }], ref null for one that isn't an object of its own. */
function widgetsOf(page) {
  const annots = page.node.lookup(N('Annots'));
  return array(annots).flatMap((value, i) => {
    const dict = annots.lookup(i);
    return isWidget(dict) ? [{ dict, ref: value instanceof PDFRef ? value : null }] : [];
  });
}

/** Climb from a widget through the fields it's within, while the test says to go on. */
function climb(dict, ref, goOn) {
  for (let depth = 0; depth < MAX_DEPTH && goOn(dict); depth++) {
    const parentRef = dict.get(N('Parent'));
    const parent = dict.lookup(N('Parent'));
    if (!(parent instanceof PDFDict)) break;
    dict = parent;
    ref = parentRef instanceof PDFRef ? parentRef : null;
  }
  return { dict, ref };
}

/** The field a widget belongs to: itself when it has a name. */
const terminalField = (dict, ref) => climb(dict, ref, (d) => !d.has(N('T')));
const rootField = (dict, ref) => climb(dict, ref, () => true);

/** A field's property, which can come from the fields it's within. */
function inherited(dict, key) {
  return climb(dict, null, (d) => d.lookup(N(key)) === undefined).dict.lookup(N(key));
}

function fullName(dict) {
  const names = [];
  climb(dict, null, (d) => {
    const name = text(d.lookup(N('T')));
    if (name) names.unshift(name);
    return true;
  });
  return names.join('.');
}

function isFillable(dict) {
  const type = inherited(dict, 'FT');
  if (type !== N('Tx') && type !== N('Btn') && type !== N('Ch')) return false;
  const flags = number(inherited(dict, 'Ff'));
  if (flags & FIELD.readOnly || (type === N('Btn') && flags & FIELD.pushButton)) return false;
  return !(number(dict.lookup(N('F'))) & (FLAG.hidden | FLAG.noView));
}
