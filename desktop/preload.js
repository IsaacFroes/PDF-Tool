// What the page can ask of the program around it (see main.js), and nothing else.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pdftoolDesktop', {
  /** The files this window was opened with: [{ name, modified, url }]. */
  openedFiles: () => ipcRenderer.invoke('opened-files'),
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
});
