// New versions of PDF Tool: what the sidebar says about them, and a message the first
// time there's one. The program around the page looks for them (see desktop/updates.js).

import { formatNumber, t } from './i18n.js';
import { toast } from './ui.js';
import { $, prefs } from './util.js';

const updates = window.pdftoolDesktop?.updates;
const status = $('#update-status');
const button = $('#update-do');
const select = $('#update-select');

const CHECK = () => [t('Check now'), updates.check];
const SHOW = {
  idle: ({ current }) => [t('Version {version}', { version: current }), ...CHECK()],
  checking: () => [t('Looking for a new version…')],
  current: ({ current }) => [t('Version {version}, the latest', { version: current }), ...CHECK()],
  downloading: ({ version, progress }) => [t('Downloading {version}… {percent}', { version, percent: formatNumber(progress, { style: 'percent', maximumFractionDigits: 0 }) })],
  ready: ({ version }) => [t('{version} is ready to install', { version }), t('Restart now'), updates.restart],
  available: ({ version, problem }) => [problem ? problemText(problem) : t('{version} is available', { version }), t('Download'), updates.download],
  saved: ({ version }) => [t('{version} is in your downloads', { version }), t('Show it'), updates.download],
  failed: ({ problem }) => [problemText(problem), t('Try again'), updates.check],
};

function problemText(problem) {
  if (problem === 'offline') return t('GitHub can’t be reached. Is there internet?');
  if (problem === 'space') return t('There isn’t enough free space to download it.');
  return t('Something went wrong with the download.');
}

let run = null;

function show(state) {
  const [text, label, action] = SHOW[state.status](state);
  status.textContent = text;
  button.hidden = !action;
  button.textContent = label ?? '';
  run = action;
  select.value = state.automatic ? 'auto' : 'off';
  $('#update-auto').textContent = state.installs ? t('Automatic') : t('Tell me about new versions');
  announce(state);
}

/** Say it once for each version: it's in the sidebar from then on. */
function announce({ status, version, updated, current }) {
  const once = (key, value, message, action) => {
    const told = prefs.get('updates', {});
    if (told[key] === value) return;
    prefs.set('updates', { ...told, [key]: value });
    toast(message, { timeout: 15000, action });
  };
  if (updated) {
    const notes = `https://github.com/IsaacFroes/PDF-Tool/releases/tag/v${current}`;
    once('updated', current, t('PDF Tool is now version {version}.', { version: current }), { label: t('What’s new'), run: () => window.open(notes) });
  }
  if (status === 'ready') once('ready', version, t('PDF Tool {version} is ready. It’s installed when you close PDF Tool.', { version }), { label: t('Restart now'), run: updates.restart });
  if (status === 'available') once('available', version, t('PDF Tool {version} is available.', { version }), { label: t('Download'), run: updates.download });
}

button.addEventListener('click', () => run?.());
select.addEventListener('change', () => updates.setAutomatic(select.value === 'auto'));

updates?.onChange(show);
updates?.state().then((state) => {
  if (!state) return; // run from source
  show(state);
  $('#updates').hidden = false;
});
