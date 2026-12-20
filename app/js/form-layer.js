// The boxes over a page in the preview to fill in its form fields. The page
// underneath is drawn with the values, as it will look in the PDF; a box shows
// its own text only while it's being typed in.

import { fieldValue } from './forms.js';
import { t } from './i18n.js';
import { normAngle } from './util.js';

const TEXT_SIZE = 12; // for fields that choose their own, at most

/**
 * A layer for a page's fields (see pageFields). viewport: pdf.js's, for the size
 * the page is shown at, in CSS pixels. onChange(field, value) resolves once the
 * page is drawn with the value; onSign(field): a place for a signature was chosen.
 */
export function formLayer(page, fields, viewport, { onChange, onSign }) {
  const layer = document.createElement('div');
  layer.className = 'form-layer';
  layer.style.width = `${viewport.width}px`;
  layer.style.height = `${viewport.height}px`;
  for (const field of fields) {
    const el = field.kind === 'signature' ? signButton(field, onSign) : control(page, field, viewport.scale, onChange);
    el.dataset.key = field.key;
    el.dataset.id = field.id;
    el.classList.add('form-field');
    position(el, field, viewport);
    layer.append(el);
  }
  return layer;
}

/** Show a new value in all the boxes of its field. */
export function updateLayer(layer, page, fields) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const el of layer.children) {
    const field = byId.get(el.dataset.id);
    if (field && field.kind !== 'signature' && el !== document.activeElement) show(el, field, fieldValue(page, field));
  }
}

function position(el, field, viewport) {
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(field.rect);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  // Text that runs sideways on the page as shown: the box is turned about its middle.
  const angle = normAngle(viewport.rotation - field.rotation);
  const [bw, bh] = angle % 180 === 0 ? [w, h] : [h, w];
  Object.assign(el.style, {
    left: `${(x1 + x2) / 2 - bw / 2}px`,
    top: `${(y1 + y2) / 2 - bh / 2}px`,
    width: `${bw}px`,
    height: `${bh}px`,
    transform: angle ? `rotate(${angle}deg)` : '',
  });
  if (field.kind === 'text' || field.kind === 'choice') {
    const size = field.fontSize || Math.min(TEXT_SIZE, (bh / viewport.scale) * 0.7);
    el.style.fontSize = `${Math.min(size * viewport.scale, field.multiline ? Infinity : bh * 0.9)}px`;
  }
}

function signButton(field, onSign) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'form-sign';
  button.textContent = t('Sign here');
  button.title = field.name ? t('Sign in the field “{name}”', { name: field.name }) : t('Sign here');
  button.addEventListener('click', () => onSign(field));
  return button;
}

function control(page, field, scale, onChange) {
  let el;
  if (field.kind === 'check' || field.kind === 'radio') {
    el = document.createElement('button');
    el.type = 'button';
    el.setAttribute('role', field.kind === 'check' ? 'checkbox' : 'radio');
    el.className = 'form-button';
    el.addEventListener('click', () => {
      const on = el.getAttribute('aria-checked') === 'true';
      if (on && field.kind === 'radio') return;
      onChange(field, on ? null : field.on);
    });
  } else if ((field.kind === 'choice' && !field.editable) || field.kind === 'list') {
    el = document.createElement('select');
    el.multiple = field.kind === 'list';
    const value = [fieldValue(page, field)].flat();
    const known = new Set(field.options.map((o) => o.value));
    const others = value.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v }));
    el.append(...[...others, ...field.options].map((o) => new Option(o.label, o.value)));
  } else {
    el = document.createElement(field.multiline ? 'textarea' : 'input');
    if (!field.multiline) el.type = field.secret ? 'password' : 'text';
    if (field.maxLength) el.maxLength = field.maxLength;
    el.spellcheck = false;
    el.autocomplete = 'off';
    el.style.textAlign = field.align;
    if (field.options.length) {
      const list = document.createElement('datalist');
      list.id = `form-options-${field.id}`;
      list.append(...field.options.map((o) => new Option(o.label, o.label)));
      el.setAttribute('list', list.id);
      el.addEventListener('focus', () => el.after(list), { once: true });
    }
  }
  el.setAttribute('aria-label', field.label || t('Form field'));
  if (field.label) el.title = field.label;
  if (field.required) el.setAttribute('aria-required', 'true');
  show(el, field, fieldValue(page, field));

  if (el.type !== 'button') {
    const read = () => (field.kind === 'list' ? [...el.selectedOptions].map((o) => o.value) : el.value);
    el.addEventListener('change', async () => {
      // Shown until the page is drawn with it, so it doesn't vanish meanwhile.
      el.classList.add('pending');
      try {
        await onChange(field, read());
      } finally {
        el.classList.remove('pending');
      }
    });
    el.addEventListener('keydown', (e) => {
      // Esc, or Enter on a single line, leaves the field and not the preview.
      if (e.key !== 'Escape' && !(e.key === 'Enter' && el.localName === 'input')) return;
      e.preventDefault();
      e.stopPropagation();
      el.blur();
    });
  }
  return el;
}

const shown = new WeakMap(); // box -> its text when it was last shown

function show(el, field, value) {
  if (field.on !== null) el.setAttribute('aria-checked', String(value === field.on));
  else if (field.kind === 'list') for (const option of el.options) option.selected = value.includes(option.value);
  else {
    el.value = [value].flat()[0] ?? '';
    if (el.localName !== 'select') shown.set(el, el.value);
  }
}

/** Whether a box has something typed in it that the page doesn't have yet. */
export const isTyping = (el) => shown.has(el) && shown.get(el) !== el.value;
