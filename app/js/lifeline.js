// The desktop launcher (PDF Tool.exe) shuts itself down once no window is using
// it. This tells it that this window is open, still alive, and when it closes.

import { t } from './i18n.js';
import { toast } from './ui.js';

const id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).replace(/[^\w-]/g, '');
const url = (what) => `/__pdftool_${what}?id=${id}`;
let warned = false;

function checkIn(what) {
  fetch(url(what), { method: 'POST', cache: 'no-store', keepalive: true }).catch(() => {
    if (warned) return;
    warned = true;
    toast(t('PDF Tool’s background helper has stopped, so some files may not open. Save your work, then open PDF Tool again.'), {
      type: 'error',
      timeout: 0,
    });
  });
}

checkIn('hello');
setInterval(() => checkIn('alive'), 60_000);
addEventListener('pagehide', () => navigator.sendBeacon(url('bye')));
addEventListener('pageshow', (e) => {
  if (e.persisted) checkIn('hello');
});
