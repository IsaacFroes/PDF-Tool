// Talks to PDF Tool Helper.exe (packaging/helper.cs), which signs with the certificates
// in Windows and converts documents through Word when it's there. It starts with the
// first request and stays until PDF Tool closes, so a card's PIN isn't asked again for
// each document. Nothing listens on the network: requests go through its input, as
// "<id> <action> <bytes>\n" and the body, and answers come back through its output, as
// "<id> <status> <bytes>\n" and the JSON. On macOS and Linux, signer.js signs with
// certificate files instead.

'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { session } = require('electron');

const failure = (status, code, error) => ({ status, json: JSON.stringify({ error, code }) });

class Helper {
  #exe;
  #process = null;
  #pending = new Map(); // by request id: what to do with its answer
  #nextId = 1;
  #received = Buffer.alloc(0);
  #network = null; // signer.js's way to the authorities

  constructor(folder) {
    this.#exe = path.join(folder, 'PDF Tool Helper.exe');
  }

  /** Resolves to { status, json }, also when it fails. */
  ask(action, body) {
    if (process.platform !== 'win32') return this.askSigner(action, body);
    return new Promise((resolve) => {
      const child = this.#process ?? this.#start();
      const id = String(this.#nextId++);
      this.#pending.set(id, resolve);
      child.stdin.write(`${id} ${action} ${body.length}\n`);
      child.stdin.write(body);
    });
  }

  /** Signing with a certificate file, without the Windows helper (see signer.js). Word documents need it. */
  askSigner(action, body) {
    const signer = require('./signer.js');
    if (!signer.ACTIONS.includes(action)) return Promise.resolve(failure(501, 'unsupported', 'This needs PDF Tool for Windows.'));
    if (!this.#network) {
      // Apart from the page's session, which can't reach the network (see main.js), and forgotten afterwards.
      const signing = session.fromPartition('signing', { cache: false });
      signing.setUserAgent('PDF-Tool');
      this.#network = (url, options) => signing.fetch(url, options);
    }
    return signer.handle(action, body.toString('utf8'), this.#network);
  }

  stop() {
    this.#process?.kill();
  }

  #start() {
    const child = spawn(this.#exe, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const gone = (err) => {
      if (this.#process !== child) return;
      this.#process = null;
      this.#received = Buffer.alloc(0);
      const unanswered = [...this.#pending.values()];
      this.#pending.clear();
      for (const resolve of unanswered) resolve(failure(500, 'unavailable', `The signing helper stopped. ${err?.message ?? ''}`.trim()));
    };
    child.on('error', gone);
    child.on('exit', () => gone());
    child.stdin.on('error', () => {}); // it has stopped: 'exit' says so
    child.stdout.on('data', (chunk) => this.#receive(chunk));
    this.#process = child;
    return child;
  }

  #receive(chunk) {
    this.#received = this.#received.length ? Buffer.concat([this.#received, chunk]) : chunk;
    while (true) {
      const end = this.#received.indexOf(10);
      if (end < 0) return;
      const [id, status, length] = this.#received.subarray(0, end).toString('ascii').split(' ');
      const last = end + 1 + Number(length);
      if (this.#received.length < last) return;
      const json = this.#received.subarray(end + 1, last).toString('utf8');
      this.#received = this.#received.subarray(last);
      const resolve = this.#pending.get(id);
      this.#pending.delete(id);
      resolve?.({ status: Number(status), json });
    }
  }
}

module.exports = { Helper };
