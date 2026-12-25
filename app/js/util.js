import { t, tn } from './i18n.js';
import { savesFiles, chooseFile, chooseFolder } from './desktop.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const normAngle = (deg) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
export const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function stripExt(name) {
  return name.replace(/\.[^./\\]+$/, '');
}

export function sanitizeFileName(name, fallback = 'document') {
  const clean = String(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return clean || fallback;
}

export function withExt(name, ext) {
  const clean = sanitizeFileName(name);
  return clean.toLowerCase().endsWith(ext) ? clean : clean + ext;
}

/** Collapse sorted-or-not 0-based indices into a human label like "1-3, 7". */
export function describePages(indices) {
  const parts = [];
  let i = 0;
  while (i < indices.length) {
    let j = i;
    while (j + 1 < indices.length && indices[j + 1] === indices[j] + 1) j++;
    parts.push(j > i ? `${indices[i] + 1}-${indices[j] + 1}` : `${indices[i] + 1}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/**
 * Parse "1-3, 5, 8-" into a list of page-index groups (0-based), one per range.
 * A reversed range such as "5-3" yields pages in descending order.
 */
export function parseRanges(text, total) {
  const groups = [];
  const tokens = text.split(/[,;]+/).map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return { error: t('Enter at least one page range.') };
  for (const token of tokens) {
    const m = token.match(/^(\d+)?\s*(?:(-|–|to)\s*(\d+)?)?$/i);
    if (!m || (!m[1] && !m[3])) return { error: t('“{text}” isn’t a page or a range.', { text: token }) };
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[2] ? (m[3] ? Number(m[3]) : total) : from;
    for (const n of [from, to]) {
      if (n < 1 || n > total) {
        return { error: tn(total, 'Page {page} doesn’t exist (there is {n} page).', 'Page {page} doesn’t exist (there are {n} pages).', { page: n }) };
      }
    }
    const group = [];
    const step = from <= to ? 1 : -1;
    for (let n = from; n !== to + step; n += step) group.push(n - 1);
    groups.push(group);
  }
  return { groups };
}

const scripts = new Map();

/** Load a script of app/vendor, once, which sets window[global]. failure: what to say if it can't be. */
export function loadScript(file, global, failure = t('Part of PDF Tool couldn’t be loaded. Try again, or install it again.')) {
  if (window[global]) return Promise.resolve();
  if (!scripts.has(file)) {
    scripts.set(file, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL(`../vendor/${file}`, import.meta.url).href;
      script.onload = resolve;
      script.onerror = () => {
        scripts.delete(file);
        script.remove();
        reject(new Error(failure));
      };
      document.head.append(script);
    }));
  }
  return scripts.get(file);
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t('The image couldn’t be encoded.')))), type, quality);
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const supportsSavePicker = typeof window.showSaveFilePicker === 'function';
export const supportsFolderPicker = typeof window.showDirectoryPicker === 'function';

/**
 * Ask where to save a single file. Must be called directly from a user gesture.
 * Resolves to { name, write(blob) }, or null in a browser that can't show a picker
 * (the caller then falls back to a normal download). Rejects with AbortError if the
 * person cancels.
 */
export async function pickSaveLocation(suggestedName, description, mime, ext) {
  if (!supportsSavePicker) return null;
  if (savesFiles) return chooseFile(suggestedName, description, ext);
  try {
    const handle = await window.showSaveFilePicker({ suggestedName, types: [{ description, accept: { [mime]: [ext] } }] });
    return { name: handle.name, write: (blob) => writeToHandle(handle, blob) };
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return null;
  }
}

/**
 * Ask for a folder to write several files into. Must be called from a user gesture.
 * Resolves to { name, write(blob, fileName) }, which doesn't overwrite anything.
 */
export async function pickFolder() {
  if (savesFiles) return chooseFolder();
  const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'pdftool-output' });
  return {
    name: dir.name,
    write: async (blob, fileName) => writeToHandle(await dir.getFileHandle(await freeName(dir, fileName), { create: true }), blob),
  };
}

async function writeToHandle(handle, blob) {
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

/** Write files into a folder (from pickFolder) without overwriting anything already there. */
export async function writeFilesToFolder(dir, files, onProgress) {
  for (let i = 0; i < files.length; i++) {
    await dir.write(files[i].blob, files[i].name);
    onProgress?.((i + 1) / files.length);
  }
}

async function freeName(dir, name) {
  const base = stripExt(name);
  const ext = name.slice(base.length);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${base} (${n})${ext}`;
    try {
      await dir.getFileHandle(candidate);
    } catch {
      return candidate;
    }
  }
}

export async function zipFiles(files, onProgress) {
  const zip = new window.JSZip();
  for (const f of files) zip.file(f.name, f.blob);
  // PDFs and images are already compressed, so storing is fast and nearly as small.
  return zip.generateAsync({ type: 'blob', compression: 'STORE' }, (meta) => onProgress?.(meta.percent / 100));
}

/** Make every name in the list unique by appending (2), (3)… to repeats. */
export function uniqueNames(files) {
  const seen = new Map();
  for (const f of files) {
    const key = f.name.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1) {
      const base = stripExt(f.name);
      f.name = `${base} (${count})${f.name.slice(base.length)}`;
    }
  }
  return files;
}

export const prefs = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`pdftool.${key}`);
      return raw === null ? fallback : { ...fallback, ...JSON.parse(raw) };
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`pdftool.${key}`, JSON.stringify(value));
    } catch {
      /* storage unavailable; preferences just won't persist */
    }
  },
};
