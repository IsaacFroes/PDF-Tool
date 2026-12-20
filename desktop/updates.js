// New versions, from the releases on GitHub. Once a day PDF Tool asks for the latest one.
// Installed with its setup on Windows, it downloads the new setup and runs it when PDF
// Tool closes. Elsewhere (macOS, Linux, the portable version) it says there's a new
// version, and downloads it when asked to. GitHub gets no more than a visit to the page
// of releases would give it, and nothing is asked when updates are switched off.
//
// A download counts only with the checksum in the release's SHA256SUMS.txt.

'use strict';

const { app, session, shell } = require('electron');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const LATEST = 'https://api.github.com/repos/IsaacFroes/PDF-Tool/releases/latest';
const FILES = 'https://github.com/IsaacFroes/PDF-Tool/releases/download/';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = DAY / 24;
const TRIES = 2; // times setup may fail to install a version before it's left to the person

class Updates extends EventEmitter {
  #folder = path.join(app.getPath('userData'), 'updates');
  #file = path.join(app.getPath('userData'), 'updates.json');
  #saved = { automatic: true, checked: 0, latest: null, tried: null, ran: null };
  #session = null;
  #working = null;
  #setup = null; // the file to run when PDF Tool closes
  #state = { status: 'idle' };
  #reopen = false;
  #pause = 0; // until when it isn't tried again by itself, after something failed

  constructor() {
    super();
    try {
      Object.assign(this.#saved, JSON.parse(fs.readFileSync(this.#file, 'utf8')));
    } catch {
      /* the first time */
    }
  }

  /** Whether this copy can be updated: not when run from source. */
  get possible() {
    return app.isPackaged;
  }

  /** Whether it installs new versions itself. If not, it only says there is one. */
  get installs() {
    const folder = path.dirname(process.execPath);
    if (process.platform !== 'win32' || !fs.existsSync(path.join(folder, 'install-manifest.txt'))) return false;
    try {
      fs.accessSync(path.join(folder, 'install-manifest.txt'), fs.constants.W_OK);
      return true;
    } catch {
      return false; // in a folder only administrators can change
    }
  }

  /**
   * What the page shows: { current, automatic, installs, updated, status, version, page, progress, problem }.
   * status: 'idle', 'checking', 'current', 'downloading', 'ready' (it's installed when PDF
   * Tool closes), 'available' (to be downloaded), 'saved' (downloaded where the person
   * asked) or 'failed'. updated: this is the first time this version runs, after another.
   */
  get state() {
    const { automatic } = this.#saved;
    return { current: app.getVersion(), automatic, installs: this.installs, updated: this.updated, ...this.#state };
  }

  start() {
    if (!this.possible) return;
    const current = app.getVersion();
    this.updated = Boolean(this.#saved.ran && newer(current, this.#saved.ran));
    if (this.#saved.ran !== current) this.#save({ ran: current });
    // Left alone for a moment: PDF Tool was started to do something else.
    const look = () => this.#saved.automatic && Date.now() > this.#pause && this.check().catch(() => {});
    setTimeout(look, 8000).unref();
    setInterval(look, HOUR).unref();
  }

  setAutomatic(automatic) {
    this.#save({ automatic });
    if (!automatic) this.#setup = null;
    if (!automatic && this.#state.status === 'ready') this.#show({ ...this.#state, status: 'available' });
    else this.#show(this.#state);
    if (automatic) this.check().catch(() => {});
  }

  /** Look for a new version. now: even if it was done less than a day ago. */
  check(now = false) {
    this.#working ??= this.#check(now).finally(() => (this.#working = null));
    return this.#working;
  }

  async #check(now) {
    if (!this.possible || this.#setup) return;
    const before = this.#state;
    try {
      if (now || !this.#saved.latest || Math.abs(Date.now() - this.#saved.checked) > DAY) {
        if (now) this.#show({ status: 'checking' });
        this.#save({ latest: await this.#latest(), checked: Date.now() });
      }
      const { latest, tried } = this.#saved;
      if (!newer(latest.version, app.getVersion())) {
        // The setup that installed this version may still be closing: next time, then.
        await fs.promises.rm(this.#folder, { recursive: true, force: true }).catch(() => {});
        this.#show({ status: 'current' });
        return;
      }
      const about = { version: latest.version, page: latest.page };
      const failed = tried?.version === latest.version && tried.times >= TRIES;
      if (!this.installs || failed || !this.#saved.automatic) {
        if (before.status === 'saved' && before.version === latest.version) this.#show(before);
        else this.#show({ ...about, status: 'available' });
        return;
      }
      this.#setup = await this.#download(this.#folder, about);
      this.#show({ ...about, status: 'ready' });
    } catch (err) {
      console.error(err);
      if (problemOf(err) !== 'offline') this.#pause = Date.now() + DAY;
      // Without internet, for one. It only matters to someone who asked.
      this.#show(now ? { status: 'failed', problem: problemOf(err) } : before.status === 'downloading' ? { status: 'idle' } : before);
    }
  }

  /** The latest release: { version, page, name, size, sha256 } of the file for this computer. */
  async #latest() {
    const release = await (await this.#get(LATEST, { Accept: 'application/vnd.github+json' })).json();
    const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
    if (!version) throw new Error(`Unexpected release: ${release.tag_name}`);
    const page = `https://github.com/IsaacFroes/PDF-Tool/releases/tag/v${version}`;
    const name = fileName(version);
    const size = release.assets.find((asset) => asset.name === name)?.size;
    if (!newer(version, app.getVersion())) return { version, page };
    const sums = await (await this.#get(`${FILES}v${version}/SHA256SUMS.txt`)).text();
    const sha256 = sums.split(/\r?\n/).map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line)).find((m) => m?.[2] === name)?.[1];
    if (!size || !sha256) throw new Error(`${name} isn't in the release.`);
    return { version, page, name, size, sha256 };
  }

  /** Get the new version's file into a folder, unless it's there already. */
  async #download(folder, about) {
    const { version, name, size, sha256 } = this.#saved.latest;
    const file = path.join(folder, name);
    if ((await checksum(file).catch(() => null)) === sha256) return file;
    this.#show({ ...about, status: 'downloading', progress: 0 });
    if (folder === this.#folder) await fs.promises.rm(folder, { recursive: true, force: true });
    await fs.promises.mkdir(folder, { recursive: true });
    const part = `${file}.part`;
    const hash = createHash('sha256');
    let received = 0;
    let shown = Date.now();
    const count = new Transform({
      transform: (chunk, _, done) => {
        received += chunk.length;
        hash.update(chunk);
        if (received > size) return done(new Error('The file is larger than it should be.'));
        if (Date.now() - shown > 500) {
          shown = Date.now();
          this.#show({ ...about, status: 'downloading', progress: received / size });
        }
        return done(null, chunk);
      },
    });
    try {
      const response = await this.#get(`${FILES}v${version}/${name}`);
      await pipeline(Readable.fromWeb(response.body), count, fs.createWriteStream(part));
      if (hash.digest('hex') !== sha256) throw new Error('The file doesn’t have the checksum it should.');
      await fs.promises.rename(part, file);
      return file;
    } catch (err) {
      await fs.promises.rm(part, { force: true });
      throw err;
    }
  }

  /** Download the new version to the person's downloads, and show it there. */
  async saveToDownloads() {
    const { version, page } = this.#state;
    if (!['available', 'saved'].includes(this.#state.status) || this.#working) return;
    this.#working = (async () => {
      const about = { version, page };
      try {
        shell.showItemInFolder(await this.#download(app.getPath('downloads'), about));
        this.#show({ ...about, status: 'saved' });
      } catch (err) {
        console.error(err);
        this.#show({ ...about, status: 'available', problem: problemOf(err) });
      }
    })().finally(() => (this.#working = null));
    await this.#working;
  }

  /** Close PDF Tool to install the new version, and open it again. */
  restart() {
    if (!this.#setup) return;
    this.#reopen = true;
    app.quit();
  }

  /** The person chose not to close a window after all. */
  stay() {
    this.#reopen = false;
  }

  /** Windows is shutting down, which isn't the moment. */
  leave() {
    this.#setup = null;
  }

  /** PDF Tool is closing: have the setup install the new version once it has. */
  install() {
    if (!this.#setup) return;
    const { version } = this.#saved.latest;
    const { tried } = this.#saved;
    this.#save({ tried: { version, times: tried?.version === version ? tried.times + 1 : 1 } });
    const args = ['/quiet', '/update', `/dir=${path.dirname(process.execPath)}`];
    if (this.#reopen) args.push('/open');
    const setup = spawn(this.#setup, args, { detached: true, stdio: 'ignore', cwd: app.getPath('temp') });
    setup.on('error', (err) => console.error(err));
    setup.unref();
  }

  // Apart from the page's session, which can't reach the network (see main.js), and forgotten afterwards.
  async #get(url, headers = {}) {
    if (!this.#session) {
      this.#session = session.fromPartition('updates', { cache: false });
      this.#session.setUserAgent('PDF-Tool');
    }
    const response = await this.#session.fetch(url, { headers, credentials: 'omit' });
    if (!response.ok) throw new Error(`${response.status} ${new URL(url).host}`);
    return response;
  }

  #show(state) {
    this.#state = state;
    this.emit('change', this.state);
  }

  #save(changes) {
    Object.assign(this.#saved, changes);
    try {
      fs.writeFileSync(this.#file, JSON.stringify(this.#saved));
    } catch (err) {
      console.error(err); // asked again next time
    }
  }
}

/** The release's file for this computer, as build.ps1 and build-unix.sh name it. */
function fileName(version) {
  const kind =
    process.platform === 'win32' ? (fs.existsSync(path.join(path.dirname(process.execPath), 'install-manifest.txt')) ? 'Setup.exe' : 'portable.zip') :
    process.platform === 'darwin' ? (process.arch === 'arm64' || app.runningUnderARM64Translation ? 'mac-arm64.zip' : 'mac-x64.zip') :
    process.execPath.startsWith('/opt/') ? 'linux-x64.deb' : 'linux-x64.tar.gz';
  return `PDF-Tool-${version}-${kind}`;
}

/** Whether version a (1.2.3) comes after b. */
function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

async function checksum(file) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

/** 'offline', 'space' or 'other', for the page to say it in its language. */
function problemOf(err) {
  if (/net::ERR_(INTERNET|NAME|ADDRESS|CONNECTION|NETWORK|TIMED|PROXY)/.test(String(err?.message))) return 'offline';
  return err?.code === 'ENOSPC' ? 'space' : 'other';
}

module.exports = { Updates };
