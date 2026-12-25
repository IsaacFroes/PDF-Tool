// PDF Tool as a program of its own, on Windows, macOS and Linux. Electron supplies the
// engine that draws the window, so nothing else has to be installed: no browser, no
// Python. This file opens the windows, gives them the app's files (the app folder) and
// the files the person opens with PDF Tool, saves where they choose, and passes signing
// requests on to the Windows helper (packaging/helper.cs).
//
// The page runs in Chromium's sandbox, without Node, and can't reach the network: it
// only gets what answer() gives it, and only writes to places chosen in the system's dialogs.
// Looking for new versions is done here, apart from it (updates.js).

'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, protocol, screen, session, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { Helper } = require('./helper.js');
const { Printing } = require('./print.js');
const { Recovery } = require('./recovery.js');
const { texts } = require('./texts.js');
const { Updates } = require('./updates.js');

const ORIGIN = 'app://pdftool';
const PACKAGED = path.join(__dirname, 'www');
const WWW = fs.existsSync(PACKAGED) ? PACKAGED : path.join(__dirname, '..', 'app'); // packaged, or run from source

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
};

// Windows groups windows, shortcuts and pinned buttons by this (see packaging/installer.cs).
app.setAppUserModelId('PDFTool.App');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
// The engine's own background requests (updates of its parts): PDF Tool makes none.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

// ---- One PDF Tool at a time: started again, it opens a window in the one that runs ----

const given = filesIn(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
if (!app.requestSingleInstanceLock({ files: given })) {
  app.exit(0);
} else {
  app.on('second-instance', (event, argv, cwd, data) => {
    app.whenReady().then(() => (data?.files?.length ? openFiles(data.files) : openWindow()));
  });
  app.on('open-file', (event, file) => { // macOS: opened from the Finder, or dropped on the icon
    event.preventDefault();
    if (app.isReady()) openFiles([file]);
    else given.push(file);
  });
  app.on('activate', () => {
    if (app.isReady() && !BrowserWindow.getAllWindows().length) openWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start);
}

function start() {
  setMenu();
  protocol.handle('app', answer);
  const ses = session.defaultSession;
  // What the page may do beyond showing itself: copy text.
  const allowed = new Set(['clipboard-sanitized-write']);
  ses.setPermissionRequestHandler((contents, permission, callback) => callback(allowed.has(permission)));
  ses.setPermissionCheckHandler((contents, permission) => allowed.has(permission));
  // Nothing the page does reaches the network.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(app|blob|data|devtools):/.test(details.url) }));
  recovery.start(isOurs);
  printing.start(isOurs);
  if (given.length) openFiles(given);
  else openWindow();
  updates.start();
}

/** The files named in a command line. --files=<list> names a text file with one path a line. */
function filesIn(args, cwd) {
  const files = [];
  for (const arg of args) {
    if (arg.startsWith('--files=')) {
      const list = arg.slice('--files='.length);
      try {
        files.push(...fs.readFileSync(list, 'utf8').split('\n').filter(Boolean));
        fs.unlinkSync(list);
      } catch (err) {
        console.error(err);
      }
    } else if (!arg.startsWith('-')) {
      files.push(path.resolve(cwd, arg));
    }
  }
  return files.filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

// ---- Files opened with PDF Tool: each selection goes to a window of its own ----

const batches = new Map(); // by id: { id, files, last, taken }
let latest = null;
const QUIET = 400; // ms without another file: they've all arrived

function openFiles(files) {
  if (latest && !latest.taken) {
    latest.files.push(...files);
    latest.last = Date.now();
    return;
  }
  latest = { id: randomUUID(), files: [...files], last: Date.now(), taken: false };
  batches.set(latest.id, latest);
  openWindow(latest);
}

const waiting = new Map(); // by web contents id: the batch its page will ask for

ipcMain.handle('opened-files', async (event) => {
  if (!isOurs(event)) return [];
  const batch = waiting.get(event.sender.id);
  if (!batch) return [];
  waiting.delete(event.sender.id);
  while (Date.now() - batch.last < QUIET) await new Promise((resolve) => setTimeout(resolve, 50));
  batch.taken = true;
  return batch.files.map((file, n) => ({
    name: path.basename(file),
    modified: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0,
    url: `/__pdftool_opened/${batch.id}/${n}`,
    token: recovery.token(file), // to open it again after a crash
  }));
});

// ---- What the page gets ----

async function answer(request) {
  const url = new URL(request.url);
  if (url.host !== 'pdftool') return new Response(null, { status: 404 });
  const [, what, ...rest] = url.pathname.split('/');
  if (what === '__pdftool_sign') return sign(request, rest[0]);
  if (what === '__pdftool_save') return save(request, rest[0], url.searchParams.get('name'));
  if (request.method !== 'GET') return new Response(null, { status: 405 });
  if (what === '__pdftool_opened') return send(batches.get(rest[0])?.files[Number(rest[1])], 'application/octet-stream');
  if (what === '__pdftool_recovered') return send(recovery.served(rest[0]), 'application/octet-stream');
  if (what === '__pdftool_print') return printing.answer(rest);

  const file = path.join(WWW, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(WWW + path.sep)) return new Response(null, { status: 404 });
  return send(file, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
}

async function send(file, type) {
  const stat = file && (await fs.promises.stat(file).catch(() => null));
  if (!stat?.isFile()) return new Response(null, { status: 404 });
  try {
    await fs.promises.access(file, fs.constants.R_OK);
  } catch {
    return new Response(null, { status: 403 });
  }
  return new Response(Readable.toWeb(createReadStream(file)), {
    headers: { 'Content-Type': type, 'Content-Length': String(stat.size), 'X-Content-Type-Options': 'nosniff' },
  });
}

// ---- Saving where the person chooses ----

const places = new Map(); // by id: { file } or { folder }

function remember(place) {
  const id = randomUUID();
  places.set(id, place);
  return { id, name: path.basename(place.file ?? place.folder) };
}

ipcMain.handle('choose-file', async (event, { name, description, ext }) => {
  if (!isOurs(event)) return null;
  const suggested = path.basename(String(name));
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    // Windows and macOS start in the folder used last.
    defaultPath: process.platform === 'linux' ? path.join(app.getPath('documents'), suggested) : suggested,
    filters: [{ name: String(description), extensions: [String(ext).slice(1)] }],
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (canceled || !filePath) return null;
  // Linux doesn't add the extension to a name typed without it.
  const full = path.extname(filePath) ? filePath : filePath + ext;
  return remember({ file: fs.existsSync(full) ? filePath : full });
});

ipcMain.handle('choose-folder', async (event) => {
  if (!isOurs(event)) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: texts(language).folder,
    message: texts(language).folder, // macOS shows this one
    properties: ['openDirectory', 'createDirectory'],
  });
  return canceled || !filePaths.length ? null : remember({ folder: filePaths[0] });
});

/** Write what the page sends to a place chosen before. name: the file's, when that's a folder. */
async function save(request, id, name) {
  const place = places.get(id);
  if (!place || request.method !== 'POST' || !request.body) return new Response(null, { status: 404 });
  let part = null;
  let reserved = null;
  try {
    let file = place.file && (await fs.promises.realpath(place.file).catch(() => place.file));
    if (place.folder) file = reserved = await newFile(place.folder, path.basename(name));
    // Under another name until it's whole: if this fails, a file being replaced is still there.
    part = `${file}.${randomUUID().slice(0, 8)}.part`;
    await pipeline(Readable.fromWeb(request.body), createWriteStream(part, { flags: 'wx' }));
    await replace(part, file);
    return new Response(null, { status: 204 });
  } catch (err) {
    console.error(err);
    for (const left of [part, reserved]) if (left) await fs.promises.rm(left, { force: true }).catch(() => {});
    return new Response(err.code ?? err.message, { status: 500 });
  }
}

/** Make an empty file in a folder, with a number after its name if there's one called that. */
async function newFile(folder, name) {
  const { name: base, ext } = path.parse(name);
  for (let n = 1; ; n++) {
    const file = path.join(folder, n === 1 ? name : `${base} (${n})${ext}`);
    try {
      await (await fs.promises.open(file, 'wx')).close();
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

/** Antivirus programs hold new files for a moment, so it's tried for a second. */
async function replace(from, to) {
  for (let tries = 0; ; tries++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (err) {
      if (tries === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

// ---- Signing, through the Windows helper ----

const helper = new Helper(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build'));
app.on('will-quit', () => helper.stop());

async function sign(request, action) {
  if (request.method !== 'POST' || !/^[a-z]+$/.test(action ?? '')) return new Response(null, { status: 405 });
  const { status, json } = await helper.ask(action, Buffer.from(await request.arrayBuffer()));
  return new Response(json, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

// ---- New versions ----

const updates = new Updates();
updates.on('change', (state) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('updates', state);
});
app.on('will-quit', () => updates.install());

ipcMain.handle('updates-state', (event) => (isOurs(event) && updates.possible ? updates.state : null));
ipcMain.on('updates-do', (event, action, value) => {
  if (!isOurs(event) || !updates.possible) return;
  if (action === 'check') updates.check(true);
  else if (action === 'download') updates.saveToDownloads();
  else if (action === 'restart') updates.restart();
  else if (action === 'automatic') updates.setAutomatic(value === true);
});

// ---- Unsaved work, to get it back after a crash; printing ----

const recovery = new Recovery({ openWindow: () => openWindow() });
const printing = new Printing(ORIGIN);

// ---- Windows ----

const PLACE_FILE = path.join(app.getPath('userData'), 'window.json');
let language = 'en'; // the app's, which each page tells

function savedPlace() {
  try {
    const { x, y, width, height, maximized } = JSON.parse(fs.readFileSync(PLACE_FILE, 'utf8'));
    if (![x, y, width, height].every(Number.isInteger)) return {};
    const { workArea } = screen.getDisplayMatching({ x, y, width, height });
    // Only where its title bar can still be reached: screens come and go.
    const reachable = x < workArea.x + workArea.width - 100 && x + width > workArea.x + 100 && y >= workArea.y - 10 && y < workArea.y + workArea.height - 60;
    return { width, height, ...(reachable ? { x, y } : {}), maximized: maximized === true };
  } catch {
    return {};
  }
}

function savePlace(win) {
  try {
    fs.writeFileSync(PLACE_FILE, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch (err) {
    console.error(err); // it opens at the usual size next time
  }
}

const sameBounds = (a, b) => ['x', 'y', 'width', 'height'].every((k) => a[k] === b[k]);

/** A little down and to the right of another window, back to the corner when it wouldn't fit. */
function placeBeside(other) {
  const { x, y, width, height } = other.getNormalBounds();
  const { workArea } = screen.getDisplayMatching({ x, y, width, height });
  const fits = x + 28 + width <= workArea.x + workArea.width && y + 28 + height <= workArea.y + workArea.height;
  return { width, height, x: fits ? x + 28 : workArea.x, y: fits ? y + 28 : workArea.y };
}

function openWindow(batch = null) {
  const { maximized, ...place } = savedPlace();
  const size = screen.getPrimaryDisplay().workAreaSize;
  const options = { width: Math.min(1400, size.width), height: Math.min(900, size.height), ...place };
  const beside = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().at(-1);
  if (beside) Object.assign(options, placeBeside(beside));
  const win = new BrowserWindow({
    ...options,
    minWidth: 360,
    minHeight: 420,
    show: false,
    title: 'PDF Tool',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#2c3037' : '#e8e7e2', // --bg in styles.css
    ...(process.platform === 'linux' ? { icon: path.join(__dirname, 'icon.png') } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false, // it would download dictionaries
    },
  });
  const contents = win.webContents;
  if (batch) waiting.set(contents.id, batch);
  recovery.attach(win);
  const start = win.getNormalBounds();
  if (maximized && !beside) win.maximize();
  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });
  win.on('close', () => {
    // A window put beside another and left there says nothing about where the next one goes.
    if (!beside || win.isMaximized() || !sameBounds(win.getNormalBounds(), start)) savePlace(win);
  });
  win.on('session-end', () => updates.leave());
  const { id } = contents;
  win.on('closed', () => {
    const left = waiting.get(id);
    if (left) left.taken = true; // closed before it asked: the next files open another
    waiting.delete(id);
  });

  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-prevent-unload', (event) => {
    const t = texts(language);
    const answer = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'PDF Tool',
      message: t.leave,
      detail: t.leaveDetail,
      buttons: [t.close, t.cancel],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (answer === 0) event.preventDefault(); // close it all the same
    else updates.stay();
  });
  contents.on('context-menu', (event, params) => {
    const t = texts(language);
    const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags;
    if (params.isEditable) {
      Menu.buildFromTemplate([
        { label: t.cut, role: 'cut', enabled: canCut },
        { label: t.copy, role: 'copy', enabled: canCopy },
        { label: t.paste, role: 'paste', enabled: canPaste },
        { type: 'separator' },
        { label: t.selectAll, role: 'selectAll', enabled: canSelectAll },
      ]).popup({ window: win });
    } else if (params.selectionText.trim()) {
      Menu.buildFromTemplate([{ label: t.copy, role: 'copy', enabled: canCopy }]).popup({ window: win });
    }
  });
  win.loadURL(`${ORIGIN}/`);
  return win;
}

const isOurs = (event) => event.senderFrame?.url.startsWith(`${ORIGIN}/`) ?? false;

// The page's language and appearance, for what's drawn around it (title bar, menus, messages).
ipcMain.on('look', (event, look) => {
  if (!isOurs(event)) return;
  if (typeof look?.language === 'string') language = look.language;
  nativeTheme.themeSource = look?.theme === 'light' || look?.theme === 'dark' ? look.theme : 'system';
});

/** PDF Tool has its own buttons; macOS still needs a menu bar, for its shortcuts too. */
function setMenu() {
  Menu.setApplicationMenu(
    process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null,
  );
}
