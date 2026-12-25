// What the page can ask of the program around it (see main.js), and nothing else.

'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('pdftoolDesktop', {
  /** The files this window was opened with: [{ name, modified, url, token }]. */
  openedFiles: () => ipcRenderer.invoke('opened-files'),
  /**
   * A token by which the program can find a file picked or dropped again (see recovery.js):
   * resolves to null for one that isn't on this computer's disk. The page never sees where it is.
   */
  fileToken: (file) => {
    let path = '';
    try {
      path = webUtils.getPathForFile(file);
    } catch {
      /* not a file */
    }
    return path ? ipcRenderer.invoke('file-token', path) : Promise.resolve(null);
  },
  /** Ask where to save a file: { name, description, ext } to { id, name }, or null if cancelled. */
  chooseFile: (file) => ipcRenderer.invoke('choose-file', file),
  /** Ask for a folder to save files in: { id, name }, or null if cancelled. */
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  /** Tell it the app's language and appearance: { language, theme }. */
  setLook: (look) => ipcRenderer.send('look', look),
  /** New versions of PDF Tool (see updates.js for the state). */
  updates: {
    state: () => ipcRenderer.invoke('updates-state'),
    onChange: (listener) => void ipcRenderer.on('updates', (event, state) => listener(state)),
    check: () => ipcRenderer.send('updates-do', 'check'),
    download: () => ipcRenderer.send('updates-do', 'download'),
    restart: () => ipcRenderer.send('updates-do', 'restart'),
    setAutomatic: (on) => ipcRenderer.send('updates-do', 'automatic', on),
  },
  /** Unsaved work, kept to get it back after a crash (see recovery.js). */
  recovery: {
    save: (snapshot) => ipcRenderer.send('recovery-save', snapshot),
    clear: () => ipcRenderer.send('recovery-clear'),
    pending: () => ipcRenderer.invoke('recovery-pending'),
    take: (id) => ipcRenderer.invoke('recovery-take', id),
    discard: (id) => ipcRenderer.send('recovery-discard', id),
    openWindow: (id) => ipcRenderer.send('recovery-window', id),
  },
  /** Printing (see print.js): begin() to a job, addPage(job, { bytes, type, width, height }), run(job) to { printed, error }. */
  print: {
    begin: () => ipcRenderer.invoke('print-begin'),
    addPage: (job, page) => ipcRenderer.invoke('print-page', job, page),
    run: (job) => ipcRenderer.invoke('print-run', job),
    cancel: (job) => ipcRenderer.send('print-cancel', job),
  },
});
