// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// T7 (docs/design-t7-flasher.md §2.2): the app reaches a printer Pi as root over SSH (ssh2, MIT), so flashing no longer
// needs the old fork on the Pi.
//   Login: this PC's SSH agent / keys first, then the Pi password saved with its build (~/Raven 3D Tech Backups/builds/
//   <hostname>.json), then one saved after asking, then our own password box (asked once, kept in the OS keychain).
//   Root: sudo -S with that password (never sent anywhere else, never logged).
//   Host key: remembered the first time (userData/pi-hosts.json); a different key later is refused, unless it's the
//   key this app made for a drive it wrote (Q324, userData/pi-hosts-expected.json, fingerprints only).
// The renderer never sends a command: callers pass fixed commands whose arguments were checked.
'use strict';

const { app, safeStorage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client, utils } = require('ssh2');
const { askPiPassword } = require('./sudo.cjs');

const IDLE_MS = 90_000;
const sessions = new Map(); // ip → Promise<Session>

/** Single-quoted for the remote shell. */
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const hostsFile = () => path.join(app.getPath('userData'), 'pi-hosts.json');
const expectedFile = () => path.join(app.getPath('userData'), 'pi-hosts-expected.json');
const pwFile = () => path.join(app.getPath('userData'), 'pi-passwords.json');
const readJson = (f) => fs.promises.readFile(f, 'utf-8').then(JSON.parse, () => ({}));
async function writeJson(f, v) {
  await fs.promises.mkdir(path.dirname(f), { recursive: true });
  await fs.promises.writeFile(f, JSON.stringify(v, null, 2), { mode: 0o600 });
}

/** SHA256 fingerprint of a raw SSH public key blob, as OpenSSH shows it. */
const fingerprint = (blob) => 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');

/**
 * Q324 = 1: a new host key for a drive about to be written. Only its fingerprint is kept here; the private half goes
 * onto the drive and nowhere else. Returns { privateKey, publicKey } for bootFiles.
 */
async function newHostKey(hostname) {
  const k = utils.generateKeyPairSync('ed25519', { comment: `ravenos-${hostname}` });
  const blob = Buffer.from(k.public.split(' ')[1], 'base64');
  const expected = await readJson(expectedFile());
  // keep it small: newest 20 builds
  const keep = Object.entries(expected).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 19);
  await writeJson(expectedFile(), { ...Object.fromEntries(keep), [fingerprint(blob)]: { hostname, at: new Date().toISOString() } });
  return { privateKey: k.private, publicKey: k.public };
}

/** This PC's private keys (~/.ssh/id_* without .pub), skipping ones with a passphrase. */
function privateKeys() {
  const dir = path.join(os.homedir(), '.ssh');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^id_[A-Za-z0-9_.-]+$/.test(n) && !n.endsWith('.pub'));
  } catch {
    return [];
  }
  names.sort((a, b) => +b.includes('ed25519') - +a.includes('ed25519') || a.localeCompare(b));
  const out = [];
  for (const n of names) {
    try {
      const key = fs.readFileSync(path.join(dir, n));
      const parsed = utils.parseKey(key);
      if (!(parsed instanceof Error)) out.push(key);
    } catch {
      /* unreadable: skipped */
    }
  }
  return out;
}

const decrypt = (b64) => {
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(b64, 'base64')) : null;
  } catch {
    return null;
  }
};

/** The user and password saved with this printer's build (step 3–4), or the one saved after asking. */
async function knownLogin(hostname) {
  const out = { user: 'pi', password: null };
  if (!hostname || !/^[A-Za-z0-9-]{1,63}$/.test(hostname)) return out;
  try {
    const r = JSON.parse(await fs.promises.readFile(path.join(os.homedir(), 'Raven 3D Tech Backups', 'builds', `${hostname}.json`), 'utf-8'));
    if (typeof r?.settings?.username === 'string' && /^[a-z_][a-z0-9_-]{0,31}$/.test(r.settings.username)) out.user = r.settings.username;
    if (typeof r?.secrets?.password === 'string') out.password = decrypt(r.secrets.password);
  } catch {
    /* no build on this PC */
  }
  if (!out.password) {
    const saved = (await readJson(pwFile()))[hostname];
    if (saved?.user === out.user && typeof saved.password === 'string') out.password = decrypt(saved.password);
  }
  return out;
}

async function savePassword(hostname, user, password) {
  if (!safeStorage.isEncryptionAvailable()) return;
  const all = await readJson(pwFile());
  all[hostname] = { user, password: safeStorage.encryptString(password).toString('base64') };
  await writeJson(pwFile(), all);
}

/** One SSH connection. Resolves once logged in; rejects with 'auth' when every way in was refused. */
function open(ip, user, { password, keys, hostKeys, expected }) {
  return new Promise((resolve, reject) => {
    const c = new Client();
    const methods = [];
    if (process.env.SSH_AUTH_SOCK) methods.push({ type: 'agent', username: user, agent: process.env.SSH_AUTH_SOCK });
    for (const key of keys) methods.push({ type: 'publickey', username: user, key });
    if (password) methods.push({ type: 'password', username: user, password });
    let hostProblem = null;
    c.on('ready', () => resolve(c));
    c.on('error', (e) => {
      if (hostProblem) return reject(new Error(hostProblem));
      if (/authentication methods failed/i.test(e.message)) return reject(Object.assign(new Error('auth'), { auth: true }));
      reject(new Error(`Can’t reach the Pi over SSH (${e.message}).`));
    });
    c.connect({
      host: ip,
      port: 22,
      username: user,
      readyTimeout: 15000,
      keepaliveInterval: 15000,
      authHandler: (_left, _partial, next) => next(methods.length ? methods.shift() : false),
      hostVerifier: (key) => {
        const fp = fingerprint(key);
        const known = hostKeys[ip];
        if (known === fp) return true;
        // Q324: the key this app made for a drive it wrote replaces whatever was known for this address.
        if (!known || expected[fp]) {
          hostKeys[ip] = fp;
          void writeJson(hostsFile(), hostKeys);
          if (expected[fp]) {
            delete expected[fp];
            void writeJson(expectedFile(), expected);
          }
          return true;
        }
        hostProblem = `The Pi at ${ip} has a different SSH key than last time. If it was rebuilt, remove ${ip} from ${hostsFile()} and try again; otherwise something else answers at this address.`;
        return false;
      },
    });
  });
}

/** Runs one command; stdout/stderr lines go to onLine. Resolves { code, out, err }. */
function exec(c, cmd, { stdin, onLine } = {}) {
  return new Promise((resolve, reject) => {
    c.exec(cmd, (e, ch) => {
      if (e) return reject(e);
      let out = '';
      let err = '';
      const lines = (add) => {
        let rest = '';
        return (d) => {
          const t = d.toString('utf-8');
          add(t);
          if (!onLine) return;
          rest += t;
          const parts = rest.split('\n');
          rest = parts.pop();
          for (const l of parts) {
            // Progress bars redraw with \r: only their last state is a line worth showing.
            const last = l.split('\r').filter((x) => x.trim()).pop();
            if (last) onLine(last);
          }
        };
      };
      ch.on('data', lines((t) => (out += t)));
      ch.stderr.on('data', lines((t) => (err += t)));
      ch.on('close', (code) => resolve({ code: code ?? -1, out, err }));
      if (stdin !== undefined) ch.end(stdin);
      else ch.end();
    });
  });
}

/**
 * The Pi at `ip` (hostname from Moonraker, for the saved build). `sender` shows our password box when nothing else works.
 * `purpose` finishes the password box's sentence ("…to log in to <Pi> to <purpose>.").
 * Returns { run, sudo, put, get, user, home }.
 */
const DEFAULT_PURPOSE = 'flash its boards';

async function connect(ip, hostname, sender, purpose = DEFAULT_PURPOSE) {
  const hostKeys = await readJson(hostsFile());
  const expected = await readJson(expectedFile());
  const login = await knownLogin(hostname);
  const keys = privateKeys();
  let password = login.password;
  let c;
  try {
    c = await open(ip, login.user, { password, keys, hostKeys, expected });
  } catch (e) {
    if (!e.auth) throw e;
    // Nothing worked: ask (the password is checked by logging in with it).
    password = await askPiPassword(sender, `The app needs to log in to ${hostname || ip} to ${purpose}.`, { user: login.user, host: hostname || ip }, async (pw) => {
      try {
        c = await open(ip, login.user, { password: pw, keys: [], hostKeys, expected });
        return 'ok';
      } catch (err) {
        return err.auth ? 'wrong' : err.message;
      }
    });
    if (password === null) throw new Error(`No printer password was given, so the app couldn’t ${purpose}.`);
    if (hostname) await savePassword(hostname, login.user, password);
  }
  const run = (cmd, opts) => exec(c, cmd, opts);
  // Logged in by key without knowing the printer's name (Moonraker didn't say): its build password is found by the Pi's own name.
  if (!hostname) {
    const h = (await run('hostname')).out.trim();
    if (/^[A-Za-z0-9-]{1,63}$/.test(h)) {
      hostname = h;
      if (!password) password = (await knownLogin(h)).password;
    }
  }
  const home = (await run('printf %s "$HOME"')).out.trim();
  if (!/^\/[A-Za-z0-9_./-]+$/.test(home)) throw new Error('The Pi didn’t tell its home folder.');

  // Root, worked out the first time it's needed (read-only checks never ask): no password needed (some images), else
  // the login password, else ask (checked with sudo -k).
  let root = null;
  const rootPw = () =>
    (root ??= (async () => {
      if ((await run('sudo -n true')).code === 0) return null;
      const works = async (pw) => (await run("sudo -S -k -p '' true", { stdin: pw + '\n' })).code === 0;
      if (password && (await works(password))) return password;
      const pw = await askPiPassword(sender, `The app needs the Pi’s password (admin rights on ${hostname || ip}) to ${api.purpose}.`, { user: login.user, host: hostname || ip }, async (p) =>
        (await works(p)) ? 'ok' : 'wrong',
      );
      if (pw === null) throw new Error(`No printer password was given, so the app couldn’t ${api.purpose}.`);
      if (hostname) await savePassword(hostname, login.user, pw);
      return pw;
    })().catch((e) => {
      root = null;
      throw e;
    }));
  const sudo = async (cmd, opts = {}) => {
    const pw = await rootPw();
    return pw === null ? run(`sudo -n -- ${cmd}`, opts) : run(`sudo -S -k -p '' -- ${cmd}`, { ...opts, stdin: pw + '\n' });
  };

  const sftp = () => new Promise((resolve, reject) => c.sftp((e, s) => (e ? reject(e) : resolve(s))));
  const put = async (remote, text) => {
    const s = await sftp();
    try {
      await new Promise((resolve, reject) => s.writeFile(remote, text, { mode: 0o644 }, (e) => (e ? reject(e) : resolve())));
    } finally {
      s.end();
    }
  };
  const get = async (remote) => {
    const s = await sftp();
    try {
      return await new Promise((resolve, reject) => s.readFile(remote, (e, b) => (e ? reject(e) : resolve(b))));
    } finally {
      s.end();
    }
  };
  // The session is reused for 90 s: session() sets the current caller's purpose, so a later root password box says why.
  const api = { conn: c, run, sudo, put, get, user: login.user, home, purpose };
  return api;
}

/** A logged-in session for this Pi, reused while in use and closed after 90 s idle. */
async function session(ip, hostname, sender, purpose) {
  let entry = sessions.get(ip);
  if (entry) {
    try {
      const s = await entry.p;
      if (!s.conn._sock || s.conn._sock.destroyed) throw new Error('closed');
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => close(ip), IDLE_MS);
      s.purpose = purpose || DEFAULT_PURPOSE;
      return s;
    } catch {
      sessions.delete(ip);
    }
  }
  entry = { p: connect(ip, hostname, sender, purpose), timer: null };
  sessions.set(ip, entry);
  try {
    const s = await entry.p;
    entry.timer = setTimeout(() => close(ip), IDLE_MS);
    s.conn.on('close', () => sessions.get(ip) === entry && sessions.delete(ip));
    return s;
  } catch (e) {
    sessions.delete(ip);
    throw e;
  }
}

function close(ip) {
  const entry = sessions.get(ip);
  if (!entry) return;
  sessions.delete(ip);
  clearTimeout(entry.timer);
  entry.p.then((s) => s.conn.end(), () => {});
}

module.exports = { session, close, q, newHostKey };
