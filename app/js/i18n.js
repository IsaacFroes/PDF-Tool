// The language PDF Tool speaks: English, Spanish (Spain) or Portuguese (Brazil).
//
// Texts are written in English, in the code and in index.html. t() looks each
// one up, by its English text, in the dictionary of the language in use
// (locales/*.js) and falls back to the English; {name} placeholders are filled
// in from params. The page's own texts are translated here, when PDF Tool
// starts, before the other modules run: changing the language reloads the page.

import es from './locales/es.js';
import ptBR from './locales/pt-BR.js';

export const LANGUAGES = [
  { code: 'en', name: 'English', short: 'English', locale: 'en-GB' },
  { code: 'es', name: 'Español (España)', short: 'Español', locale: 'es-ES' },
  { code: 'pt-BR', name: 'Português (Brasil)', short: 'Português', locale: 'pt-BR' },
];
const DICTIONARIES = { es, 'pt-BR': ptBR };
const KEY = 'pdftool.language';

/** The language chosen in PDF Tool: 'auto' (the system's) or a code from LANGUAGES. */
export function languageSetting() {
  try {
    const saved = localStorage.getItem(KEY);
    return LANGUAGES.some((l) => l.code === saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

export function setLanguageSetting(value) {
  try {
    if (value === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, value);
  } catch {
    /* storage unavailable: the choice lasts until PDF Tool closes */
  }
}

/** The first of the system's languages (as the browser reports them) that PDF Tool speaks. */
export function systemLanguage() {
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const l = String(tag).toLowerCase();
    if (l.startsWith('es')) return 'es';
    if (l.startsWith('pt')) return 'pt-BR';
    if (l.startsWith('en')) return 'en';
  }
  return 'en';
}

/** The language in use: 'en', 'es' or 'pt-BR'. */
export const lang = languageSetting() === 'auto' ? systemLanguage() : languageSetting();
const dict = DICTIONARIES[lang] ?? {};

/** The locale dates and numbers are written in. English follows the system's variety of it. */
export const locale =
  lang === 'en'
    ? (navigator.languages ?? []).find((tag) => /^en\b/i.test(tag)) ?? 'en-GB'
    : LANGUAGES.find((l) => l.code === lang).locale;

const fill = (text, params) =>
  params ? text.replace(/\{(\w+)\}/g, (match, name) => (params[name] ?? match)) : text;

/** text in the language in use, with its {placeholders} filled in from params. */
export function t(text, params) {
  const found = dict[text];
  return fill(typeof found === 'string' ? found : text, params);
}

/** t() for a text that depends on a count n: one when n is 1, other otherwise ({n} is the count). */
export function tn(n, one, other, params) {
  const found = dict[one];
  const [single, many] = Array.isArray(found) ? found : [one, other];
  return fill(n === 1 ? single : many, { n: formatNumber(n), ...params });
}

/** A key or shortcut, such as "Shift+R", with the key names used in the language in use. */
export const keys = (text) =>
  text
    .split('+')
    .map((key) => (typeof dict[`kbd:${key}`] === 'string' ? dict[`kbd:${key}`] : key))
    .join('+');

export const formatNumber = (n, options) => Number(n).toLocaleString(locale, options);

export const formatBytes = (n) =>
  n < 1024 * 1024
    ? `${formatNumber(Math.max(1, Math.round(n / 1024)))} KB`
    : `${formatNumber(n / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

/** A day, such as "3 Dec 2026". */
export const formatDay = (date) => new Date(date).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });

/** A day and time, with the time zone. */
/** A date and time, as "25 Dec 2026, 12:13 GMT". zone: false leaves the time zone out, for a time on this computer. */
export const formatDateTime = (date, { zone = true } = {}) =>
  new Date(date).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(zone && { timeZoneName: 'short' }) });

// ---- The page's own texts ----

const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt'];

function lookup(text) {
  const found = dict[text];
  return typeof found === 'string' ? found : null;
}

/** Translate the texts and labels of the page (index.html) in place. */
function translatePage(root) {
  for (const el of root.querySelectorAll('*')) {
    for (const name of ATTRIBUTES) {
      const value = el.getAttribute(name);
      const found = value && lookup(value);
      if (found) el.setAttribute(name, found);
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('code, svg, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // Key names (in <kbd>) have their own entries: "Delete" the key isn't "Delete" the command.
    const found = lookup(node.parentElement.tagName === 'KBD' ? `kbd:${text}` : text);
    if (found) node.data = node.data.match(/^\s*/)[0] + found + node.data.match(/\s*$/)[0];
  }
}

document.documentElement.lang = lang;
if (lang !== 'en') translatePage(document.body);
