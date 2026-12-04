// Small UI building blocks: toasts, the busy overlay, confirm/prompt dialogs
// and the context menu.

import { t } from './i18n.js';
import { $, clamp, icon, escapeHtml, nextFrame } from './util.js';

// ---- Toasts ----

const toastsEl = $('#toasts');

/** action: optional { label, run } shown as a button, e.g. Undo. timeout 0 keeps the toast until dismissed. */
export function toast(message, { type = 'info', timeout, action } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `${type === 'success' ? icon('check') : ''}<div class="toast-msg"></div>${
    action ? '<button type="button" class="toast-action"></button>' : ''
  }<button type="button" class="toast-close" aria-label="${escapeHtml(t('Dismiss'))}">${icon('x')}</button>`;
  el.querySelector('.toast-msg').textContent = message;
  const close = () => {
    if (el.classList.contains('leaving')) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  };
  el.querySelector('.toast-close').addEventListener('click', close);
  if (action) {
    const btn = el.querySelector('.toast-action');
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      close();
      action.run();
    });
  }
  toastsEl.append(el);
  while (toastsEl.children.length > 5) toastsEl.firstElementChild.remove();
  if (timeout !== 0) setTimeout(close, timeout ?? (type === 'error' ? 10000 : action ? 6000 : 3500));
}

// ---- Busy overlay ----

const busyEl = $('#busy');
const busyMsg = $('#busy-msg');
const busyBar = $('#busy-bar');
let busyDepth = 0;

/** Run a long task behind a progress overlay. The task receives progress(fraction, message?). */
export async function withBusy(message, task) {
  busyDepth++;
  busyMsg.textContent = message;
  busyBar.style.width = '0%';
  busyEl.hidden = false;
  // Let the overlay paint before work that may block the main thread.
  await nextFrame();
  const progress = (fraction, msg) => {
    if (msg) busyMsg.textContent = msg;
    if (fraction != null) busyBar.style.width = `${Math.round(clamp(fraction, 0, 1) * 100)}%`;
  };
  try {
    return await task(progress);
  } finally {
    if (--busyDepth === 0) busyEl.hidden = true;
  }
}

// ---- Confirm / prompt ----

const ask = {
  dlg: $('#dlg-ask'),
  title: $('#ask-title'),
  msg: $('#ask-msg'),
  input: $('#ask-input'),
  error: $('#ask-error'),
  ok: $('#ask-ok'),
  cancel: $('#ask-cancel'),
};
let askQueue = Promise.resolve();

function openAsk({ title, message, okText = t('OK'), cancelText = t('Cancel'), danger = false, input = null }) {
  const run = () =>
    new Promise((resolve) => {
      const form = ask.dlg.querySelector('form');
      ask.title.textContent = title;
      ask.msg.textContent = message;
      ask.ok.textContent = okText;
      ask.ok.className = `btn ${danger ? 'danger' : 'primary'}`;
      ask.cancel.textContent = cancelText;
      ask.cancel.hidden = cancelText === null;
      ask.error.hidden = true;
      ask.input.hidden = !input;
      if (input) {
        ask.input.type = input.type ?? 'text';
        ask.input.value = input.value ?? '';
        ask.input.placeholder = input.placeholder ?? '';
        ask.input.inputMode = input.inputMode ?? '';
      }
      const onSubmit = (e) => {
        const err = input?.validate?.(ask.input.value);
        if (err) {
          e.preventDefault();
          ask.error.textContent = err;
          ask.error.hidden = false;
          ask.input.focus();
        }
      };
      form.addEventListener('submit', onSubmit);
      // Questions can come up mid-task (e.g. a password); keep the busy overlay out of the way.
      document.body.classList.add('asking');
      ask.dlg.addEventListener(
        'close',
        () => {
          document.body.classList.remove('asking');
          form.removeEventListener('submit', onSubmit);
          const ok = ask.dlg.returnValue === 'ok';
          const value = ask.input.value;
          ask.input.value = '';
          resolve(input ? (ok ? value : null) : ok);
        },
        { once: true },
      );
      ask.dlg.returnValue = '';
      ask.dlg.showModal();
      if (input) ask.input.select();
      else ask.ok.focus();
    });
  askQueue = askQueue.then(run, run);
  return askQueue;
}

/** Resolves true if the person confirms. */
export const confirmDialog = (opts) => openAsk(opts);

/** Resolves to the entered text, or null if cancelled. */
export const promptDialog = ({ input, ...opts }) => openAsk({ ...opts, input: input ?? {} });

// ---- Context menu ----

const menuEl = $('#ctx-menu');

/** items: [{ label, icon, shortcut, action, disabled, danger } | '-' | { heading }] */
export function showMenu(x, y, items) {
  menuEl.innerHTML = '';
  for (const item of items) {
    if (item === '-') {
      menuEl.append(document.createElement('hr'));
      continue;
    }
    if (item.heading) {
      const h = document.createElement('div');
      h.className = 'menu-label';
      h.textContent = item.heading;
      menuEl.append(h);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.disabled = Boolean(item.disabled);
    if (item.danger) b.classList.add('danger');
    b.innerHTML = `${item.icon ? icon(item.icon) : '<span class="icon"></span>'}<span></span>${
      item.shortcut ? `<span class="shortcut">${escapeHtml(item.shortcut)}</span>` : ''
    }`;
    b.children[1].textContent = item.label;
    b.addEventListener('click', () => {
      hideMenu();
      item.action();
    });
    menuEl.append(b);
  }
  menuEl.hidden = false;
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  menuEl.style.top = `${y + r.height > innerHeight - 8 ? Math.max(8, y - r.height) : y}px`;
  menuEl.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}

export function hideMenu() {
  menuEl.hidden = true;
}

menuEl.addEventListener('keydown', (e) => {
  const buttons = [...menuEl.querySelectorAll('button:not(:disabled)')];
  const i = buttons.indexOf(document.activeElement);
  if (e.key === 'Escape') hideMenu();
  else if (e.key === 'ArrowDown') buttons[(i + 1) % buttons.length]?.focus();
  else if (e.key === 'ArrowUp') buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
  else return;
  e.preventDefault();
  e.stopPropagation();
});
document.addEventListener('pointerdown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target)) hideMenu();
}, true);
window.addEventListener('blur', hideMenu);
window.addEventListener('resize', hideMenu);
document.addEventListener('scroll', hideMenu, true);

// Cancel / close buttons in every dialog close it without submitting the form,
// so pressing Enter in a field always triggers the dialog's main action.
for (const btn of document.querySelectorAll('dialog [data-close]')) {
  btn.addEventListener('click', () => btn.closest('dialog').close('cancel'));
}
