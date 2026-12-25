// The Watermark dialog: words across pages, such as "Copy for the rental application only"
// on the copy of an ID card. What a watermark is, and how it's drawn, is in added.js.

import { state } from './store.js';
import * as actions from './actions.js';
import { missingCharacters, paintAddedNow, writingFont } from './added.js';
import { setScopeControls } from './dialogs.js';
import { renderPage } from './render.js';
import { visualSize } from './geometry.js';
import { t, tn } from './i18n.js';
import { toast } from './ui.js';
import { $, prefs } from './util.js';

const dlg = $('#dlg-watermark');
const form = dlg.querySelector('form');
const DEFAULTS = { text: '', layout: 'tile', color: 'grey', opacity: 0.45 };
const stage = dlg.querySelector('.wm-stage');
const MARGIN = 20; // around the page it's shown on, in CSS pixels

const isWatermark = (item) => item.kind === 'watermark';
const watermarkOf = (page) => page.added?.find(isWatermark) ?? null;

let plain = null; // { page, room, canvas, scale, size }: the page it's shown on, drawn without one
let token = 0;

export function openWatermarkDialog() {
  if (!state.pages.length) return;
  setScopeControls('wm');
  // What the pages have, to change it; or else what was used last.
  const start = { ...DEFAULTS, ...(state.pages.map(watermarkOf).find(Boolean) ?? prefs.get('watermark', DEFAULTS)) };
  $('#wm-text').value = start.text;
  form.elements['wm-layout'].value = start.layout;
  form.elements['wm-color'].value = start.color;
  $('#wm-opacity').value = Math.round(start.opacity * 100);
  plain = null;
  dlg.showModal();
  sync();
  // To know which characters it can write, and to draw them.
  writingFont().then(sync, () => {});
}

/** The pages it goes on. */
const targets = () => (form.elements['wm-scope'].value === 'selected' ? state.pages.filter((p) => state.selection.has(p.id)) : state.pages);

/** The watermark as chosen, without what the font can't write. */
function chosen() {
  const typed = $('#wm-text').value;
  const missing = new Set(missingCharacters(typed));
  return {
    text: [...typed].filter((c) => !missing.has(c)).join('').replace(/\s+/g, ' ').trim(),
    layout: form.elements['wm-layout'].value,
    color: form.elements['wm-color'].value,
    opacity: Number($('#wm-opacity').value) / 100,
  };
}

function sync() {
  $('#wm-opacity-out').textContent = `${$('#wm-opacity').value}%`;
  const missing = missingCharacters($('#wm-text').value).filter((c) => !/\s/.test(c));
  $('#wm-missing').hidden = !missing.length;
  $('#wm-missing').textContent = missing.length ? t('PDF Tool’s font can’t write these characters, so they’re left out: {chars}', { chars: missing.join(' ') }) : '';
  const pages = targets();
  const has = pages.some(watermarkOf);
  $('#wm-remove').hidden = !has;
  $('#wm-ok-label').textContent = has ? t('Change watermark') : t('Add watermark');
  $('#wm-ok').disabled = !chosen().text || !pages.length;
  drawLook(pages[0]);
}

/** Show the watermark on the first page it goes on. */
async function drawLook(page) {
  const mine = ++token;
  const canvas = $('#wm-canvas');
  if (!page) return;
  $('#wm-which').textContent = t('Page {n}', { n: state.pages.indexOf(page) + 1 });
  try {
    const room = [stage.clientWidth - MARGIN, stage.clientHeight - MARGIN];
    if (plain?.page !== page || plain.room.join() !== room.join()) {
      const [vw, vh] = visualSize(page);
      const fit = Math.max(0.05, Math.min(room[0] / vw, room[1] / vh));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const items = page.added?.filter((item) => !isWatermark(item));
      const { added, ...rest } = page;
      const drawn = await renderPage(items?.length ? { ...rest, added: items } : rest, { scale: fit * dpr, rotation: page.rotation });
      if (mine !== token) return;
      plain = { page, room, canvas: drawn, scale: drawn.width / vw, size: [vw * fit, vh * fit] };
    }
    const look = chosen();
    if (look.text) await writingFont();
    if (mine !== token) return;
    canvas.width = plain.canvas.width;
    canvas.height = plain.canvas.height;
    canvas.style.width = `${plain.size[0]}px`;
    canvas.style.height = `${plain.size[1]}px`;
    canvas.getContext('2d').drawImage(plain.canvas, 0, 0);
    if (look.text) paintAddedNow(canvas, page, [{ kind: 'watermark', ...look, turn: page.rotation }], plain.scale, page.rotation);
  } catch (err) {
    console.error(err);
  }
}

// The room for the page changes with the window.
new ResizeObserver(() => dlg.open && drawLook(targets()[0])).observe(stage);

form.addEventListener('input', sync);
form.addEventListener('change', sync);

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const look = chosen();
  const pages = targets();
  if (!look.text || !pages.length) return;
  prefs.set('watermark', look);
  actions.setWatermark(pages.map((p) => p.id), look);
  dlg.close('ok');
  toast(tn(pages.length, 'Watermark on {n} page', 'Watermark on {n} pages'), { type: 'success' });
});

$('#wm-remove').addEventListener('click', () => {
  const pages = targets().filter(watermarkOf);
  actions.setWatermark(pages.map((p) => p.id), null);
  dlg.close();
  toast(tn(pages.length, 'Watermark taken off {n} page', 'Watermark taken off {n} pages'), { type: 'success' });
});
