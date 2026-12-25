// PDF Tool's own window (see desktop/main.js): the files it was opened with, and what it
// shows around the page, and where it saves. Run from source in a browser (server.py),
// there's none of this.

import { lang, t } from './i18n.js';

const desktop = window.pdftoolDesktop;
const tokens = new WeakMap(); // file -> its token (see fileToken), for the files fetched here, which have no place of their own

/** Have the window's frame, menus and messages match the page. theme: 'auto', 'light' or 'dark'. */
export function setWindowLook(theme) {
  desktop?.setLook({ language: lang, theme });
}

/** The files PDF Tool was opened with (right-click › Open in PDF Tool, or dropped on its icon). */
export async function openedFiles(onError) {
  const files = [];
  for (const opened of (await desktop?.openedFiles()) ?? []) {
    try {
      files.push(await fetchFile(opened));
    } catch {
      onError(new Error(t('“{name}” couldn’t be opened: it may have been moved, or be in use by another program.', { name: opened.name })));
    }
  }
  return files;
}

/** A file the program around the page sends: { url, name, modified, token }. */
export async function fetchFile({ url, name, modified, token }) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}`);
  const file = new File([await response.blob()], name, { lastModified: modified });
  if (token) tokens.set(file, token);
  return file;
}

/**
 * A token by which the program around the page can find a file again, to get unsaved work
 * back after a crash (see recovery.js); null for one that isn't on this computer's disk.
 */
export async function fileToken(file) {
  if (tokens.has(file)) return tokens.get(file);
  return (await desktop?.fileToken?.(file).catch(() => null)) ?? null;
}

// ---- Saving ----
// The system asks where; the program around the page writes there. A place to save in is
// { name, write(blob) } for a file and { name, write(blob, fileName) } for a folder.

export const savesFiles = Boolean(desktop);

/** Ask where to save a file. ext: such as '.pdf'. Rejects with AbortError if the person cancels. */
export const chooseFile = async (name, description, ext) => placeFor(await desktop.chooseFile({ name, description, ext }));

/** Ask for a folder to save several files in. */
export const chooseFolder = async () => placeFor(await desktop.chooseFolder());

function placeFor(chosen) {
  if (!chosen) throw new DOMException('Cancelled', 'AbortError');
  return {
    name: chosen.name,
    async write(blob, fileName = '') {
      const response = await fetch(`/__pdftool_save/${chosen.id}?name=${encodeURIComponent(fileName)}`, { method: 'POST', body: blob });
      if (!response.ok) throw new Error(saveProblem((await response.text()).trim(), fileName || chosen.name));
    },
  };
}

/** code: the system's, such as ENOSPC. */
function saveProblem(code, name) {
  if (code === 'ENOSPC') return t('There isn’t enough free space to save “{name}” there.', { name });
  if (['EBUSY', 'EPERM', 'EACCES', 'EROFS'].includes(code)) return t('“{name}” can’t be saved there. It may be open in another program, or the folder may not let you save in it.', { name });
  return t('“{name}” couldn’t be saved there ({code}).', { name, code });
}
