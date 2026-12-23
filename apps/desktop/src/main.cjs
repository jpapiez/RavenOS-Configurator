// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Electron main process: the window plus the few things a web page can't do itself.
// The renderer is sandboxed (no Node); everything it may ask for goes through preload.cjs.
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
// The app is called RavenOS (2026-12-15), but its storage keeps the first name: the settings folder and the keyring entry
// that unlocks saved Wi-Fi and Pi passwords both belong to the app's internal name, so a new name would lose them.
app.setName('Raven 3D Tech Tools');
const jobs = require('./jobs.cjs');
jobs.watch(ipcMain); // before the first ipcMain.handle
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Node tries each server address (IPv6 + IPv4) for only 250 ms. On a home network without IPv6 and a
// connect that takes ~1 s, every download then fails with "fetch failed / ETIMEDOUT" while a browser works.
// 2 s per address fixes that (measured 2026-12-06 on downloads.raspberrypi.com).
require('node:net').setDefaultAutoSelectFamilyAttemptTimeout(2000);

const APP_DIR = 'r3dtech-tools';

/** Download cache (DESIGN §4): ~/.cache on Linux, %LOCALAPPDATA% on Windows, ~/Library/Caches on macOS. */
function imageCacheDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), APP_DIR, 'images');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', APP_DIR, 'images');
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), APP_DIR, 'images');
}

ipcMain.handle('is-cached', async (_event, sha256) => {
  // Input comes from the renderer: only accept a plain SHA-256 so it can't become a path.
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return false;
  try {
    await fs.promises.access(path.join(imageCacheDir(), `${sha256}.img.xz`));
    return true;
  } catch {
    return false;
  }
});

// Steps 3–4: PC defaults, drives, profiles, Build & write (image.cjs)
require('./image.cjs').init(imageCacheDir);

// ---- Step 5 on: talking to the Pi (PLAN A3) ------------------------------------
// Runs here, not in the page: the page is sandboxed and Moonraker's CORS rules
// would block it. Every input from the page is checked before it touches the network.
const core = require('../lib/core.cjs');
const dns = require('node:dns');
require('./updater.cjs').init({ app, ipcMain, shell, core, jobs, sudo: require('./sudo.cjs') });

/** Only "ip", "name.local", "host:port" (or the same with http://) reach the network. */
function checkedHost(input) {
  if (typeof input !== 'string' || input.length > 300) throw new Error('Bad address');
  const why = core.checkAddress(input);
  if (why) throw new Error(why);
  const { ip, port } = core.splitHostPort(input);
  return port ? `${ip}:${port}` : ip;
}

ipcMain.handle('pi-resolve', async (_e, name) => {
  const host = checkedHost(name);
  const lookup = dns.promises.lookup(host, { all: true, family: 4 }).then((r) => r.map((a) => a.address));
  const timeout = new Promise((resolve) => setTimeout(() => resolve([]), 4000));
  return Promise.race([lookup.catch(() => []), timeout]);
});

ipcMain.handle('pi-probe', async (_e, host) => core.probeHost(checkedHost(host)));

// Q298: is something already at the static IP typed in step 5? A ping, or any TCP answer (a refused connection
// also means a device is there). Some devices ignore pings, so a quiet address is "probably free", not proof.
function tcpKnock(ip, port) {
  return new Promise((res) => {
    const s = require('node:net').connect({ host: ip, port, timeout: 1200 });
    const done = (v) => {
      s.destroy();
      res(v);
    };
    s.on('connect', () => done(true));
    s.on('error', (e) => done(e.code === 'ECONNREFUSED'));
    s.on('timeout', () => done(false));
  });
}
function pingOnce(ip) {
  const win = process.platform === 'win32';
  const args = win ? ['-n', '1', '-w', '1000', ip] : process.platform === 'darwin' ? ['-c', '1', '-t', '1', ip] : ['-c', '1', '-W', '1', ip];
  return new Promise((res) =>
    // Windows' ping exits 0 on "Destination host unreachable" too: only a reply has TTL=
    require('node:child_process').execFile('ping', args, { timeout: 3000, windowsHide: true }, (err, out) => res(win ? /TTL=/i.test(String(out)) : !err)),
  );
}
ipcMain.handle('pi-ip-in-use', async (_e, input) => {
  const { ip } = core.splitHostPort(checkedHost(input));
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('Not an IPv4 address');
  const hits = await Promise.all([pingOnce(ip), tcpKnock(ip, 22), tcpKnock(ip, 80), tcpKnock(ip, 443)]);
  if (!hits.some(Boolean)) return { inUse: false };
  const p = await core.probeHost(ip).catch(() => null);
  return { inUse: true, hostname: p?.hostname };
});

// Option B: the Pi's install progress (r3dtech-status.py, port 7130) while it installs on first start.
const installUrl = (host, p) => `http://${core.splitHostPort(checkedHost(host)).ip}:${core.INSTALL_STATUS_PORT}/r3dtech/${p}`;
ipcMain.handle('pi-install-status', async (_e, host) => {
  try {
    const res = await fetch(installUrl(host, 'status'), { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const j = await res.json();
    if (!j || !['running', 'failed', 'done'].includes(j.state) || !Array.isArray(j.pieces)) return null;
    return {
      state: j.state,
      now: Number(j.now) || 0,
      log: (Array.isArray(j.log) ? j.log : []).slice(-40).map(String),
      current: j.current && Array.isArray(j.current.lines) ? { id: String(j.current.id), lines: j.current.lines.slice(-300).map(String) } : undefined,
      pieces: j.pieces.slice(0, 30).map((p) => ({
        id: String(p.id),
        label: String(p.label),
        state: ['wait', 'run', 'done', 'fail'].includes(p.state) ? p.state : 'wait',
        start: Number.isFinite(p.start) ? p.start : null,
        end: Number.isFinite(p.end) ? p.end : null,
      })),
    };
  } catch {
    return null;
  }
});
// Q365: one finished piece's lines, when it is clicked open again
ipcMain.handle('pi-install-log', async (_e, host, piece) => {
  try {
    const res = await fetch(`${installUrl(host, 'log')}?piece=${encodeURIComponent(String(piece))}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const j = await res.json();
    return Array.isArray(j?.lines) ? j.lines.slice(-3000).map(String) : null;
  } catch {
    return null;
  }
});
ipcMain.handle('pi-install-retry', async (_e, host) => {
  const res = await fetch(installUrl(host, 'retry'), { method: 'POST', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(res.status === 409 ? 'Nothing to retry: the Pi isn’t stopped on a failed piece.' : `The Pi said ${res.status}.`);
  return true;
});

function scanTargets() {
  const locals = Object.entries(os.networkInterfaces()).flatMap(([iface, list]) => (list || []).map((a) => ({ ...a, iface })));
  // Dev/test only: R3DTECH_SCAN_SKIP=192.168.0.61,192.168.0.62 keeps the scan away from those hosts.
  const skip = new Set((process.env.R3DTECH_SCAN_SKIP || '').split(',').map((x) => x.trim()).filter(Boolean));
  return core.scanTargets(locals).filter((t) => !skip.has(t));
}
ipcMain.handle('pi-scan', async () => core.scanHosts(scanTargets(), { timeoutMs: 1200, concurrency: 128 }));
// Q189: Pis still installing (install page on port 7130, no Moonraker yet) and the name they give
ipcMain.handle('pi-scan-installing', async () => core.scanInstallPages(scanTargets(), { timeoutMs: 1200, concurrency: 128 }));

ipcMain.handle('pi-connect', async (_e, address) => {
  const host = checkedHost(address);
  const mr = new core.MoonrakerClient({ baseUrl: `http://${host}`, timeoutMs: 8000 });
  const summary = await mr.connectionSummary();
  const clockOffsetMs = await mr.clockOffsetMs().catch(() => undefined);
  return { summary, clockOffsetMs };
});

// ---- Step 6: Updates check (PLAN A4) ----------------------------------------------
const mrFor = (address, timeoutMs = 10000) => new core.MoonrakerClient({ baseUrl: `http://${checkedHost(address)}`, timeoutMs });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** managed_services per [update_manager <name>] in moonraker.conf: what each update restarts. */
async function managedServices(mr) {
  const out = {};
  try {
    for (const [section, opts] of Object.entries(await mr.serverConfig())) {
      const m = section.match(/^update_manager (.+)$/);
      if (!m) continue;
      const ms = opts.managed_services;
      out[m[1]] = Array.isArray(ms) ? ms.map(String) : typeof ms === 'string' ? ms.split(/[\s,]+/).filter(Boolean) : [];
    }
  } catch {
    /* older Moonraker: rows just don't show restarts for add-ons */
  }
  return out;
}

async function printState(mr) {
  return mr.queryObjects({ print_stats: ['state'] }).then((r) => r.status.print_stats?.state ?? undefined, () => undefined);
}

/** Cached status (refresh=false) or a fresh check with GitHub (refresh=true) */
/** Q190 = 2: the app updates RavenOS itself while Moonraker can't (no entry, or one that can't reach the private repo). */
const ravenosByApp = (status) => {
  const e = status.version_info[piRavenos.NAME];
  return !e || e.is_valid === false;
};

ipcMain.handle('updates-status', async (_e, address, refresh) => {
  const mr = mrFor(address, refresh ? 120000 : 10000);
  const status = refresh === true ? await mr.updateRefresh() : await mr.updateStatus();
  const byApp = ravenosByApp(status);
  if (byApp) status.version_info[piRavenos.NAME] = await piRavenos.entry(address, _e.sender);
  // Klipper's version from Klipper itself, for a copy Moonraker's update manager can't read.
  const klipperVersion = await mr.printerInfo().then((p) => p.software_version, () => undefined);
  // A copy Moonraker can't follow: the app asks GitHub itself (public upstreams only, no user data sent).
  const github = {};
  if (refresh === true) {
    for (const [name, e] of Object.entries(status.version_info)) {
      const repo = core.KNOWN_REPOS[name];
      if (!repo || !core.describeProblem(e)) continue;
      const sha = core.versionSha(name === 'klipper' ? klipperVersion : e.full_version_string);
      if (!sha) continue;
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/compare/${sha}...master`, {
          headers: { 'User-Agent': 'Raven-3D-Tech-Tools', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(10000),
        });
        const parsed = res.ok ? core.parseGithubCompare(await res.json()) : null;
        if (parsed) github[name] = parsed;
      } catch {
        /* offline or rate-limited: the row just stays "can't check" */
      }
    }
  }
  return {
    status,
    klipperVersion,
    github,
    managedServices: { ...(await managedServices(mr)), ...(byApp ? { [piRavenos.NAME]: ['klipper'] } : {}) },
    printState: await printState(mr),
  };
});

let updateRunning = false;
ipcMain.handle('updates-run', async (e, address, names) => {
  if (updateRunning) throw new Error('An update is already running');
  const mr = mrFor(address);
  // Only names Moonraker itself lists reach upgrade(), and only when it isn't busy.
  const status = await mr.updateStatus();
  if (status.busy) throw new Error('Moonraker is already updating something; try again when it’s finished');
  if (!Array.isArray(names) || names.length === 0 || names.length > 50) throw new Error('Nothing to update');
  // RavenOS by the app (Q190 = 2): listed even when Moonraker has no entry for it.
  const byApp = ravenosByApp(status);
  if (byApp) status.version_info[piRavenos.NAME] = { configured_type: 'git_repo' };
  for (const n of names) if (typeof n !== 'string' || !Object.hasOwn(status.version_info, n)) throw new Error(`Unknown update: ${String(n).slice(0, 64)}`);
  // Never update while a print runs: Klipper and Moonraker restarts would stop it.
  if (core.printBlocksUpdates(await printState(mr))) throw new Error('A print is running: updates wait until it has finished');
  const managed = { ...(await managedServices(mr)), ...(byApp ? { [piRavenos.NAME]: ['klipper'] } : {}) };
  const restarts = Object.fromEntries(names.map((n) => [n, core.restartsFor(n, status.version_info[n].configured_type, managed[n])]));

  updateRunning = true;
  const send = (ev) => {
    if (!e.sender.isDestroyed()) e.sender.send('updates-event', ev);
  };
  // Live log lines come over the websocket; the HTTP upgrade call itself waits until each one is finished.
  let socket;
  const openSocket = async () => {
    try {
      socket?.close();
      socket = new core.MoonrakerSocket({ url: mr.websocketUrl, timeoutMs: 8000 });
      await socket.connect();
      socket.on('notify_update_response', (p) => {
        const n = core.parseUpdateNotice(p);
        if (n && n.message) send({ type: 'line', name: n.application, text: n.message });
      });
    } catch {
      send({ type: 'line', text: '(live log not available; the update still runs)' });
    }
  };
  await openSocket();
  try {
    const deps = {
      upgrade: (n) =>
        byApp && n === piRavenos.NAME
          ? piRavenos.update(address, e.sender, { mr, waitForServer: (ms) => deps.waitForServer(ms), onLine: (text) => send({ type: 'line', name: n, text }) })
          : mrFor(address, 30 * 60000).upgrade(n),
      status: () => mr.updateStatus(),
      async waitForServer(timeoutMs) {
        await sleep(3000); // give it time to actually go down first
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
          const up = await mrFor(address, 2000).serverInfo().then(() => true, () => false);
          if (up) {
            await openSocket();
            return true;
          }
          await sleep(2000);
        }
        return false;
      },
      async waitForKlipper(timeoutMs) {
        await sleep(2000); // the restart was just issued
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
          const st = await mrFor(address, 2000).printerInfo().then((p) => p.state, () => undefined);
          if (st && st !== 'startup') return st;
          await sleep(1500);
        }
        return undefined;
      },
      async waitForService(service, timeoutMs) {
        await sleep(2000);
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
          const si = await mrFor(address, 3000).systemInfo().catch(() => undefined);
          const svc = si?.service_state?.[service];
          // not in Moonraker's allowed-services list: it can't tell us, so don't claim a failure
          if (si && !svc) return true;
          if (svc?.active_state === 'active') return true;
          await sleep(2000);
        }
        return false;
      },
    };
    return await core.runUpdates(deps, names, send, restarts);
  } finally {
    updateRunning = false;
    socket?.close();
  }
});

// ---- Step 8: Reboot, check, backup & done (PLAN A6) ------------------------------------
// Backups go to the PC (rule: printer Pis stay clean): ~/Raven 3D Tech Backups/<printer>/backup-<date>/
// or a folder picked in the system dialog. The page can only name a folder it got from here.
const defaultBackupRoot = () => path.join(os.homedir(), 'Raven 3D Tech Backups');
const pickedRoots = new Set();
function allowedRoot(root) {
  if (root === defaultBackupRoot() || pickedRoots.has(root)) return root;
  throw new Error('Pick the backup folder with “Change…” first');
}
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

ipcMain.handle('done-default-folder', () => defaultBackupRoot());
ipcMain.handle('done-choose-folder', async (e) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Where should the printer backups go?',
    defaultPath: defaultBackupRoot(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  pickedRoots.add(r.filePaths[0]);
  return r.filePaths[0];
});
ipcMain.handle('done-open-folder', async (_e, p) => {
  if (typeof p !== 'string' || ![defaultBackupRoot(), ...pickedRoots].some((r) => p === r || inside(p, r))) throw new Error('Not a backup folder');
  const err = await shell.openPath(p);
  if (err) throw new Error(err);
});

const piUp = (address) => mrFor(address, 2000).serverInfo().then(() => true, () => false);
let rebooting = false;

/** ⛔ The UI asks first. Reboot, then wait: Pi off the network → back → Klipper finished starting. */
ipcMain.handle('done-reboot', async (e, address) => {
  if (rebooting) throw new Error('Already rebooting');
  const mr = mrFor(address);
  if (core.printBlocksUpdates(await printState(mr))) throw new Error('A print is running: the reboot waits until it has finished');
  rebooting = true;
  const send = (ev) => {
    if (!e.sender.isDestroyed()) e.sender.send('done-event', ev);
  };
  const t0 = Date.now();
  const secs = () => Math.round((Date.now() - t0) / 1000);
  try {
    try {
      await mr.reboot();
    } catch (err) {
      // The Pi may drop the request while it goes down; anything else is a real error.
      if (!(err instanceof core.MoonrakerError && err.unreachable)) throw err;
    }
    send({ type: 'stage', stage: 'down', secs: secs() });
    let end = Date.now() + 60000;
    let gone = false;
    while (Date.now() < end) {
      if (!(await piUp(address))) {
        gone = true;
        break;
      }
      await sleep(1500);
    }
    if (!gone) throw new Error('The Pi was still answering after a minute, so the reboot probably didn’t start');
    send({ type: 'stage', stage: 'gone', secs: secs() });
    end = Date.now() + 240000;
    let back = false;
    while (Date.now() < end) {
      await sleep(2000);
      if (await piUp(address)) {
        back = true;
        break;
      }
    }
    if (!back) throw new Error('The Pi didn’t come back within 4 minutes. Check its power and network cable.');
    send({ type: 'stage', stage: 'back', secs: secs() });
    end = Date.now() + 120000;
    let state;
    while (Date.now() < end) {
      state = await mrFor(address, 2000).printerInfo().then((p) => p.state, () => undefined);
      if (state && state !== 'startup') break;
      await sleep(1500);
    }
    send({ type: 'stage', stage: 'klipper', secs: secs(), state });
    return { secs: secs(), klippyState: state };
  } finally {
    rebooting = false;
  }
});

/** Klipper ready, every board connected, klippy.log clean since the last start. */
ipcMain.handle('done-check', async (_e, address) => core.readHealth(mrFor(address), mrFor(address, 20000)));

/** The whole config folder, the Moonraker database and an info file, into a new dated folder. */
ipcMain.handle('done-backup', async (e, address, printerName, root) => {
  const base = allowedRoot(root);
  if (typeof printerName !== 'string') throw new Error('Bad printer name');
  const parent = path.join(base, core.folderName(printerName));
  const stamp = core.backupStamp(new Date());
  let dir = path.join(parent, `backup-${stamp}`);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(parent, `backup-${stamp}-${i}`);
  await fs.promises.mkdir(dir, { recursive: true });
  const r = await core.collectBackup(
    mrFor(address, 20000),
    async (rel, data) => {
      const out = path.join(dir, ...rel.split('/'));
      if (!inside(out, dir)) throw new Error(`Unsafe file name: ${rel.slice(0, 80)}`);
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      await fs.promises.writeFile(out, data);
    },
    { app: 'RavenOS', appVersion: app.getVersion(), printer: printerName, address: `http://${checkedHost(address)}` },
    (n, total, what) => {
      if (!e.sender.isDestroyed()) e.sender.send('done-event', { type: 'backup', n, total, what });
    },
  );
  return { folder: dir, ...r };
});

// ---- Step 7 (decision 54): our configurator screens. T9: no engine on the Pi any more; the hardware
// library is in the app, flashing and saving go over SSH / Moonraker.

// Q523 L5: our own library is the only source; Moonraker only marks "found on this Pi" (Q56).
const libraryData = require('./library-data.cjs');
app.whenReady().then(() => libraryData.removeOldCache());
// T7: our own flasher (SSH + RavenOS/scripts/ravenos-flash.sh), no fork calls.
const piFlash = require('./pi-flash.cjs').create({ mrFor, ipOf: (address) => core.splitHostPort(checkedHost(address)).ip });
const { createVersions } = require('./mcu-versions.cjs');
// A5: a unit's boards for the Pi's installer: Klipper name + the maker's USB name from the library board profile.
function unitBoards(mmu) {
  const root = libraryData.libraryRoot();
  return mmu.boards.flatMap((r) => {
    try {
      const def = JSON.parse(fs.readFileSync(path.join(root, 'boards', r.board, 'board-definition.json'), 'utf8'));
      return typeof def.usbName === 'string' ? [{ mcu: r.mcu, usbName: def.usbName }] : [];
    } catch {
      return [];
    }
  });
}
const piAddons = require('./pi-addons.cjs').create({ sessionFor: piFlash.sessionFor, unitBoards });
const piRavenos = require('./pi-ravenos.cjs').create({ sessionFor: piFlash.sessionFor });
ipcMain.handle('library-status', () => libraryData.status());

/** The printer library. */
ipcMain.handle('engine-printers', async () => {
  return (await libraryData.lists()).printers;
});

/** A printer's picture as a data: URL (the page may only show its own images). Cached per Pi + printer. */
const imageCache = new Map();
ipcMain.handle('engine-printer-image', async (_e, address, id) => {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)) return null;
  const key = `${checkedHost(address)}|${id}`;
  if (!imageCache.has(key)) imageCache.set(key, await libraryData.picture('printer', id));
  return imageCache.get(key);
});
/** Step 7 · Main controller: our board library with "found on this Pi" from Moonraker (T7, Q56 ends). */
ipcMain.handle('engine-boards', async (_e, address) => {
  const [l, serial] = await Promise.all([libraryData.lists(), mrFor(address, 15000).get('/machine/peripherals/serial').catch(() => null)]);
  return { ...core.foundOnPi(l.boards, serial), at: new Date().toISOString() };
});

/** A board's photo as a data: URL. Cached per Pi + board. */
ipcMain.handle('engine-board-image', async (_e, address, id) => {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)) return null;
  const key = `board|${checkedHost(address)}|${id}`;
  if (!imageCache.has(key)) imageCache.set(key, await libraryData.picture('board', id));
  return imageCache.get(key);
});
/** An MMU/MCU unit's photo (Add-ons) as a data: URL. */
ipcMain.handle('engine-unit-image', (_e, id) => libraryData.unitPicture(String(id)));
/**
 * A board's manual (PDF) or wiring drawing from our library, saved to the app's temp
 * folder and opened in the system viewer.
 */
ipcMain.handle('engine-board-file', async (_e, address, id, kind) => {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(id) || (kind !== 'manual' && kind !== 'wiring')) throw new Error('Bad request.');
  const doc = await libraryData.boardDoc(kind, id);
  if (!doc) return 'missing';
  const dir = path.join(app.getPath('temp'), 'r3dtech-board-files');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}-${kind}.${doc.ext}`);
  fs.writeFileSync(file, doc.buf);
  const err = await shell.openPath(file);
  if (err) throw new Error(err);
  return 'opened';
});

/**
 * Step 7 · Toolboards & connection: what Moonraker sees on USB and CAN (the engine has no CAN scan).
 * No CAN interface (no adapter, or not set up yet) is a normal answer, not an error.
 */
ipcMain.handle('pi-toolboards', async (_e, address, iface) => {
  const can = typeof iface === 'string' && /^[a-z0-9]{1,15}$/.test(iface) ? iface : 'can0';
  const mr = mrFor(address, 15000);
  const serial = await mr.get('/machine/peripherals/serial');
  let canRes = null;
  let canState = 'ok';
  try {
    canRes = await mr.get(`/machine/peripherals/canbus?interface=${can}`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    canState = /bind socket|No such device|not found|404/i.test(m) ? 'none' : { error: m };
  }
  return { usb: core.fromMoonrakerSerial(serial), can: core.fromMoonrakerCan(canRes), canState, canInterface: can, at: new Date().toISOString() };
});

// ---- Step 7 · Board preparation: flashing with our own flasher (T7, pi-flash.cjs) ----
const boardPathOk = (p) => typeof p === 'string' && /^\/[A-Za-z0-9_./-]{1,200}\/$/.test(p) && !p.includes('..');

/** Klipper versions: the Pi's (printer.info) and every MCU Klipper is connected to (mcu, mcu toolboard_t0 …). Empty when Klipper isn't ready. */
const mcuVersions = createVersions({
  get: (address, p) => mrFor(address, 10000).get(p),
  probe: async (address, sender) => {
    const s = await piFlash.sessionFor(address, sender);
    const script = await fs.promises.readFile(path.join(__dirname, '..', 'pi', 'ravenos-mcu-version.py'), 'utf-8');
    const r = await s.run('ls /dev/serial/by-id/usb-Klipper_* >/dev/null 2>&1 && exec ~/klippy-env/bin/python - /dev/serial/by-id/usb-Klipper_*', { stdin: script });
    return r.code === 0 && r.out.trim() ? JSON.parse(r.out.trim().split('\n').pop()) : {};
  },
  piVersion: async (address, sender) => {
    const r = await (await piFlash.sessionFor(address, sender)).run('git -C ~/klipper describe --always --tags --long');
    return r.code === 0 && /^v\d/.test(r.out.trim()) ? r.out.trim() : undefined;
  },
});
ipcMain.handle('pi-klipper-versions', (e, address) => mcuVersions.read(address, e.sender));

/** Never flash while a print runs (the engine doesn't check this for flashViaPath). */
async function assertIdle(address) {
  try {
    const q = await mrFor(address, 8000).get('/printer/objects/query?print_stats=state');
    const st = q?.status?.print_stats?.state;
    if (st === 'printing' || st === 'paused') throw new Error(`The printer is ${st}. Flashing waits until the print is finished.`);
  } catch (e) {
    if (e instanceof Error && /printing|paused/.test(e.message)) throw e;
  }
}

/**
 * Flash one board (T7: our flasher, pi-flash.cjs → RavenOS/scripts/ravenos-flash.sh over SSH). "auto" = it runs Klipper
 * and is flashed over its USB name; "dfu" = it's in DFU/BOOT mode; "can" = over the CAN cable through Katapult. Builds
 * first (minutes); the script's lines go to the log. `device` is no longer used (the board is found by its USB name).
 */
const devOk = (d) => typeof d === 'string' && /^\/dev\/(serial\/by-id|r3dtech)\/[A-Za-z0-9_.:-]{1,120}$/.test(d);
const toolOk = (t) => t === undefined || t === null || t === 0 || t === 1;
const boardNoOk = (n) => n === undefined || n === null || n === 2 || n === 3 || n === 4;
/** core BoardWho: a toolboard by tool number (<id>-t<n>) or main board 2–4 by board number (<id>-b<n>), never both. */
/** Add-on boards (ViViD): Klipper's section name, e.g. vivid, buffer_2 (never the main board's "mcu"). */
const mcuNameOk = (m) => m === undefined || m === null || (typeof m === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(m) && m !== 'mcu');
const whoOk = (w) =>
  w == null ||
  (typeof w === 'object' && toolOk(w.toolNumber) && boardNoOk(w.boardNumber) && mcuNameOk(w.mcuName) && [w.toolNumber, w.boardNumber, w.mcuName].filter((x) => x != null).length <= 1);
const whoOf = (w) =>
  w?.toolNumber === 0 || w?.toolNumber === 1
    ? { toolNumber: w.toolNumber }
    : w?.boardNumber >= 2 && w?.boardNumber <= 4
      ? { boardNumber: w.boardNumber }
      : typeof w?.mcuName === 'string'
        ? { mcuName: w.mcuName }
        : {};
const BITRATES = [125000, 250000, 500000, 1000000];
const uuidOk = (u) => typeof u === 'string' && /^[0-9a-f]{12}$/.test(u);
const ifaceOk = (i) => i === undefined || (typeof i === 'string' && /^can[0-9]$/.test(i));
/**
 * opts (core FlashRequest): toolNumber (0 / 1) = a toolboard, named <id>-t<n>. boardNumber (2–4) = main board 2–4, named <id>-b<n>. canBitrate = build for CAN: method "can" flashes over the CAN cable through Katapult (uuid),
 * "dfu" with canBitrate puts Katapult + Klipper for CAN on in DFU mode; findUuid = then look on the bus for its UUID.
 * Resolves to { uuid } when a new CAN node showed up.
 */
ipcMain.handle('engine-flash', async (e, address, boardPath, method, device, opts = {}) => {
  const { toolNumber, boardNumber, mcuName, canBitrate, uuid, findUuid, iface, bridge, skip = [] } = opts || {};
  const ok =
    boardPathOk(boardPath) && ['auto', 'dfu', 'can'].includes(method) && (device == null || devOk(device)) && whoOk({ toolNumber, boardNumber, mcuName }) && ifaceOk(iface) &&
    (bridge === undefined || typeof bridge === 'boolean') && Array.isArray(skip) && skip.every(uuidOk) &&
    (canBitrate === undefined || BITRATES.includes(canBitrate)) && (method !== 'can' || ((uuidOk(uuid) || (uuid === undefined && findUuid === true)) && canBitrate !== undefined));
  if (!ok) throw new Error('Bad flash request.');
  await assertIdle(address);
  await mcuVersions.idle(address);
  const say = (line) => !e.sender.isDestroyed() && e.sender.send('flash-event', { line });
  const job = { method, who: whoOf({ toolNumber, boardNumber, mcuName }), ...(canBitrate ? { canBitrate } : {}), ...(bridge ? { bridge: true } : {}), ...(uuid ? { uuid } : {}), ...(iface ? { iface } : {}) };
  return piFlash.flash(e.sender, address, boardPath, job, { findUuid: findUuid === true, skip }, say);
});

/** The Pi's CAN interface and its bitrate (over SSH); null when the Pi can't be reached. */
ipcMain.handle('engine-can-interface', async (e, address, iface) => {
  if (!ifaceOk(iface)) return null;
  try {
    const r = await piFlash.canInterface(e.sender, address, iface || 'can0');
    return { exists: r.exists === true, up: r.up === true, bitrate: BITRATES.includes(r.bitrate) ? r.bitrate : null };
  } catch {
    return null;
  }
});

// ---- Step 9 · Hardware: the printer's defaults and every option list, worked out on the PC from our library (T9 §3b) ----
const idOk = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id);
ipcMain.handle('engine-hw-defaults', async (_e, _address, printerId) => {
  if (!idOk(printerId)) throw new Error('Bad printer id.');
  return core.hwDefaultsFromData(await libraryData.files(), printerId);
});
/** Motors & drivers: the default slot per motor on a board (our own lookup), e.g. { x: "MOTOR0", z2: "MOTOR7" }. */
const AXES = ['x', 'dual_carriage', 'x1', 'y', 'y1', 'y2', 'z', 'z1', 'z2', 'z3', 'extruder', 'extruder1'];
ipcMain.handle('engine-slot-lookup', async (_e, address, boardPath, axes, extruderless) => {
  if (!boardPathOk(boardPath) || !Array.isArray(axes) || axes.length > 12 || !axes.every((a) => AXES.includes(a))) throw new Error('Bad slot lookup.');
  // Our own lookup (T8) over our library.
  const folder = core.folderOfBoardPath(boardPath);
  if (!folder) throw new Error('Bad slot lookup.');
  const out = core.slotLookup(await libraryData.files(), folder, axes, extruderless === true);
  return out;
});
/** Motors & drivers: the socket per motor in the printer's running Klipper config ("none" = no steppers yet, null = no match). */
ipcMain.handle('engine-printer-sockets', async (_e, address, boardPath, axes, config) => {
  if (!boardPathOk(boardPath) || !Array.isArray(axes) || axes.length > 12 || !axes.every((a) => AXES.includes(a))) throw new Error('Bad socket lookup.');
  if (!config || typeof config !== 'object' || Array.isArray(config) || JSON.stringify(config).length > 2000000) throw new Error('Bad socket lookup.');
  const folder = core.folderOfBoardPath(boardPath);
  if (!folder) throw new Error('Bad socket lookup.');
  return core.printerSockets(await libraryData.files(), folder, config, axes);
});
const fileListOk = (L) => L === undefined || (Array.isArray(L) && L.length <= 50 && L.every((f) => typeof f === 'string' && f.length < 200 && !f.includes('..')));
const mergedOk = (L) => L === undefined || (Array.isArray(L) && L.length <= 10 && L.every((m) => m && typeof m.fileName === 'string' && m.fileName.length < 200 && !m.fileName.includes('..') && typeof m.content === 'string' && m.content.length < 500000));

// ---- T6 step 7: the save writes our own files (RavenOS.cfg + printer.cfg) through Moonraker, no engine ----
// ---- Driver tuning (docs/design-motor-tuning.md, Q152 = 1): TMC Autotune's motor list from the printer itself ----
const AUTOTUNE_DB = 'klipper_tmc_autotune/motor_database.cfg';
const autotuneCopy = (address) => path.join(app.getPath('userData'), 'autotune-motors', `${String(address).replace(/[^A-Za-z0-9.-]/g, '_')}.cfg`);
// Q593: TMC Autotune is on the Pi only while a motor uses it, so the list also comes from its GitHub (same file, main branch)
const AUTOTUNE_DB_WEB = 'https://raw.githubusercontent.com/andrewmcgr/klipper_tmc_autotune/main/motor_database.cfg';
const isMotorList = (text) => /^\[motor_constants /m.test(text) && text.length <= 2_000_000;
let autotuneWeb = null; // { text, at }: asked at most every 10 minutes
async function autotuneMotorsWeb() {
  if (autotuneWeb && Date.now() - autotuneWeb.at < 600_000) return autotuneWeb.text;
  const res = await fetch(AUTOTUNE_DB_WEB, { signal: AbortSignal.timeout(8000) });
  const text = res.ok ? await res.text() : '';
  if (!isMotorList(text)) throw new Error('not a motor list');
  autotuneWeb = { text, at: Date.now() };
  return text;
}
/**
 * Autotune's motor_database.cfg: the Pi's own over SSH (the flasher's session), else from its GitHub, else this PC's last copy.
 * { text, from: 'printer' | 'github' | 'copy' } or null (never read). Only section names and full steps are used from it.
 */
async function autotuneMotors(address, sender) {
  const copy = autotuneCopy(address);
  const keep = async (text, from) => {
    await fs.promises.mkdir(path.dirname(copy), { recursive: true });
    await fs.promises.writeFile(copy, text);
    return { text, from };
  };
  try {
    const s = await piFlash.sessionFor(address, sender, 'read its motor list');
    const text = (await s.get(`${s.home}/${AUTOTUNE_DB}`)).toString('utf-8');
    if (!isMotorList(text)) throw new Error('not a motor list');
    return await keep(text, 'printer');
  } catch {
    // not installed there, or the Pi is away
  }
  try {
    return await keep(await autotuneMotorsWeb(), 'github');
  } catch {
    try {
      return { text: await fs.promises.readFile(copy, 'utf-8'), from: 'copy' };
    } catch {
      return null;
    }
  }
}
ipcMain.handle('pi-autotune-motors', async (e, address) => autotuneMotors(checkedHost(address), e.sender));

const ravenStateOk = (st) =>
  st && typeof st === 'object' && st.printer && idOk(st.printer.id) && typeof st.printer.size === 'string' && st.hw && Array.isArray(st.hw.heads) && st.hw.heads.length <= 2 &&
  Array.isArray(st.motors) && st.motors.length <= 16 && st.main && idOk(st.main.id) && Array.isArray(st.toolboards) && st.toolboards.length <= 2 &&
  Array.isArray(st.ownIncludes) && JSON.stringify(st).length < 200000 &&
  // Q345 "Use Configurator's": section/key of printer.cfg's YOUR PRINTER lines
  (st.useOurs === undefined || (Array.isArray(st.useOurs) && st.useOurs.length <= 200 && st.useOurs.every((x) => typeof x === 'string' && /^[\w .-]{1,80}\/\w{1,80}$/.test(x)))) &&
  (st.confirmed === undefined || typeof st.confirmed === 'string') &&
  (st.motorMap === undefined || core.MOTOR_MAPS.includes(st.motorMap)) &&
  (st.guidePins === undefined || typeof st.guidePins === 'boolean') &&
  (st.hw.zHome === undefined || st.hw.zHome === 'probe' || st.hw.zHome === 'switch') &&
  (st.hw.zSwitchXY === undefined || (typeof st.hw.zSwitchXY === 'string' && st.hw.zSwitchXY.length <= 50));
/** Summary: the review rows (compare only) and what's missing (boards not found → the save is blocked). */
/** Your own files as the save writes them right after the config (the build checks include them); undefined = left out. */
const ownSaveOk = (own) => own === undefined || (!!own && addonsOk(own.addons) && ownPathsOk(own.useOurs ?? []));
const ownSave = (own) => (own ? { addons: own.addons, useOurs: own.useOurs ?? [] } : undefined);
ipcMain.handle('raven-files', async (e, address, st, lists, own) => {
  if (!ravenStateOk(st) || !ownSaveOk(own) || (lists !== undefined && !(lists && fileListOk(lists.overwriteFiles) && fileListOk(lists.skipFiles) && mergedOk(lists.mergedFiles)))) throw new Error('Bad configuration.');
  // Q562 same-output test: the choices as the app built them, for scripts/same-output.mjs (dev only, off by default).
  if (process.env.R3DTECH_DUMP_STATE) await fs.promises.writeFile(process.env.R3DTECH_DUMP_STATE, JSON.stringify(st, null, 1)).catch(() => {});
  const L = lists ? { overwriteFiles: lists.overwriteFiles ?? [], skipFiles: lists.skipFiles ?? [], mergedFiles: lists.mergedFiles ?? [] } : undefined;
  const { ownPlan: _plan, ...r } = await core.planRavenSave(mrFor(address, 15000), await libraryData.files(), st, (await autotuneMotors(checkedHost(address), e.sender))?.text ?? null, L, ownSave(own));
  return r;
});
/** Confirm and save: back up next to each file and write; works while printing (only the restart waits). */
ipcMain.handle('raven-save', async (e, address, st, overwriteFiles, skipFiles, mergedFiles, backups, own) => {
  if (!ravenStateOk(st) || !ownSaveOk(own) || !fileListOk(overwriteFiles) || !fileListOk(skipFiles) || !mergedOk(mergedFiles)) throw new Error('Bad configuration.');
  const mr = mrFor(address, 15000);
  // The motor names are checked against the Pi's own list again right before writing (Klipper refuses unknown ones).
  const lists = { overwriteFiles: overwriteFiles ?? [], skipFiles: skipFiles ?? [], mergedFiles: mergedFiles ?? [] };
  // The checks of the config as these choices leave it on the printer: the same plan the writer then writes.
  const plan = await core.planRavenSave(mr, await libraryData.files(), st, (await autotuneMotors(checkedHost(address), e.sender))?.text ?? null, lists, ownSave(own));
  if (plan.missing.length) throw new Error(`Not saved: ${plan.missing.join('; ')}.`);
  // Build checks (2026-12-23): nothing that can move or heat the printer is written before you confirmed these files' checks.
  const unconfirmed = core.unconfirmed(plan.checks, st.confirmed, st.hw);
  if (unconfirmed) throw new Error(unconfirmed);
  const written = await core.writeRavenFiles(mr, plan.rows, lists, plan.editable, new Date(), { backups: backups !== false });
  // Your own files right after, from the plan the checks were made of (not a fresh read of the Pi).
  const ownWritten = own ? await core.writeOwnFiles(mr, own.addons, own.useOurs ?? [], plan.ownPlan) : undefined;
  // Mainsail's sidebar: our VAOC page on an IDEX with a VAOC (hardware decides); a failure here never fails the save
  const vaoc = st.hw.heads.length > 1 && !!st.hw.toolheadAlignmentSystem;
  await core.updateVaocNav(mr, vaoc).catch(() => {});
  // Q329 = 1: crowsnest's [cam 1] = the VAOC camera on an IDEX (the install script did it if the camera was plugged in)
  await core.updateVaocCamera(mr, vaoc).catch(() => {});
  return { files: written, ...(ownWritten ? { own: ownWritten } : {}) };
});
ipcMain.handle('raven-set-editable', async (_e, address, editable) => {
  if (typeof editable !== 'boolean') throw new Error('Bad request.');
  return core.setRavenEditable(mrFor(address, 10000), editable);
});
/** Q31: restart Klipper (service) unless a print runs: 'restarted' | 'printing'. */
ipcMain.handle('raven-restart', async (_e, address) => core.restartKlipperIfIdle(mrFor(address, 20000)));
/** §2a: one add-on the picked hardware needs, installed on the Pi (ravenos-addon.sh); its lines go to 'addon-event'. */
ipcMain.handle('pi-install-addon', async (e, address, id) => {
  if (typeof id !== 'string' || !core.isPiAddonId(id)) throw new Error('Unknown add-on.');
  const say = (line) => !e.sender.isDestroyed() && e.sender.send('addon-event', { id, line });
  return piAddons.install(address, id, e.sender, say);
});
/** A4: an add-on the hardware no longer uses, removed from the Pi (ravenos-addon.sh remove); lines go to 'addon-event'. */
ipcMain.handle('pi-remove-addon', async (e, address, id) => {
  if (typeof id !== 'string' || !core.libraryAddonOf(id)) throw new Error('Unknown add-on.');
  const say = (line) => !e.sender.isDestroyed() && e.sender.send('addon-event', { id, line });
  // never during a print (design Q591): it stays until the next save
  const printing = core.isPrinting(await core.printState(mrFor(address, 5000)));
  return piAddons.remove(address, id, e.sender, say, printing);
});
/** Q596: add-ons by GitHub link. The renderer only sends the link; what it brings is read from GitHub here. */
const linkOk = (l) => typeof l === 'string' && l.length < 300 && !!core.githubName(l);
ipcMain.handle('github-addon-check', async (_e, link) => {
  if (!linkOk(link)) throw new Error('Not a GitHub repository link.');
  const { addon: _a, ...found } = await require('./github-addons.cjs').inspect(link);
  return found;
});
ipcMain.handle('pi-install-linked', async (e, address, link) => {
  if (!linkOk(link)) throw new Error('Not a GitHub repository link.');
  const say = (line) => !e.sender.isDestroyed() && e.sender.send('addon-event', { id: link, line });
  return piAddons.installLinked(address, link, mrFor(address, 10000), e.sender, say);
});
ipcMain.handle('pi-remove-unlinked', async (e, address, links) => {
  if (!Array.isArray(links) || links.length > 50 || !links.every(linkOk)) throw new Error('Bad request.');
  const mr = mrFor(address, 10000);
  return piAddons.removeUnlinked(address, links, mr, e.sender, () => {}, core.isPrinting(await core.printState(mr)));
});


/**
 * USB / CAN / Mix (docs/design-comms-mode.md): kept in Moonraker's database on the Pi and as this PC's copy (survives an SD card crash)
 * and Klipper's parsed config (the [mcu] sections, includes resolved) so the app can work it out on a plain RatOS Pi.
 */
const commsFile = () => path.join(app.getPath('userData'), 'comms.json');
const readCommsFile = async () => {
  try {
    return JSON.parse(await fs.promises.readFile(commsFile(), 'utf-8')) || {};
  } catch {
    return {};
  }
};
const { progressFile } = require('./progress-file.cjs');
// T3 (DESIGN-OWN-ENGINE §11): the same progress also lives on the Pi (Moonraker DB, namespace r3dtech, key progress),
// so the app on any PC opens step 9 with this printer's settings. The newer copy wins; the Pi being away never blocks.
const PI_NS = 'r3dtech';
const PI_KEY = 'progress';
const readLocalProgress = async (key) => {
  try {
    return JSON.parse(await fs.promises.readFile(progressFile(key), 'utf-8'));
  } catch {
    return null;
  }
};
const writeLocalProgress = async (key, data) => {
  const f = progressFile(key);
  await fs.promises.mkdir(path.dirname(f), { recursive: true });
  await fs.promises.writeFile(`${f}.tmp`, JSON.stringify(data));
  await fs.promises.rename(`${f}.tmp`, f);
};
const savedTime = (d) => (d && typeof d.savedAt === 'string' ? Date.parse(d.savedAt) || 0 : 0);
ipcMain.handle('progress-load', async (_e, key, address) => {
  const local = await readLocalProgress(key);
  if (typeof address !== 'string' || !address) return local;
  let onPi = null;
  try {
    const v = await mrFor(address, 5000).dbGet(PI_NS, PI_KEY);
    if (v && typeof v === 'object') onPi = v;
  } catch {
    // Pi away or an old Moonraker: this PC's copy.
  }
  if (onPi && savedTime(onPi) > savedTime(local)) {
    await writeLocalProgress(key, onPi).catch(() => {});
    return onPi;
  }
  return local;
});
ipcMain.handle('progress-save', async (_e, key, data, address) => {
  if (!data || typeof data !== 'object') throw new Error('Bad request.');
  await writeLocalProgress(key, data);
  if (typeof address === 'string' && address) {
    await mrFor(address, 5000).dbSet(PI_NS, PI_KEY, data).catch((e) => console.warn('progress not saved on the Pi:', e.message));
  }
});
ipcMain.handle('progress-clear', async (_e, key, address) => {
  await fs.promises.rm(progressFile(key), { force: true });
  if (typeof address === 'string' && address) await mrFor(address, 5000).dbDelete(PI_NS, PI_KEY).catch(() => {});
});
// T3: nothing saved yet → which printer is it? Read from its running config (printer.cfg + includes).
ipcMain.handle('pi-detect-printer', async (_e, address) => {
  const mr = mrFor(address, 8000);
  try {
    return await core.detectPrinter(async (p) => mr.downloadText('config', p).catch(() => null));
  } catch {
    return [];
  }
});
const COMMS = ['usb', 'can', 'mix'];
ipcMain.handle('pi-comms', async (_e, address) => {
  const out = { pi: null, pc: null, config: {} };
  const pc = (await readCommsFile())[address];
  if (COMMS.includes(pc)) out.pc = pc;
  try {
    // T9: the Pi's copy lives in Moonraker's database (namespace r3dtech, key comms), no engine
    const v = await mrFor(address, 5000).dbGet(PI_NS, 'comms');
    if (COMMS.includes(v)) out.pi = v;
  } catch {
    // nothing saved on the Pi yet, or Moonraker away
  }
  try {
    const q = await mrFor(address, 10000).get('/printer/objects/query?configfile=config');
    const config = q?.status?.configfile?.config;
    if (config && typeof config === 'object') {
      out.config = config;
      // Klipper reports {} when it couldn't read printer.cfg: that tells nothing about the wiring
      out.configRead = Object.keys(config).length > 0;
    }
  } catch {
    // Klipper not ready: nothing to read.
  }
  return out;
});
ipcMain.handle('pi-set-comms', async (_e, address, mode) => {
  if (typeof address !== 'string' || !COMMS.includes(mode)) throw new Error('Bad request.');
  const file = await readCommsFile();
  file[address] = mode;
  await fs.promises.mkdir(path.dirname(commsFile()), { recursive: true });
  await fs.promises.writeFile(commsFile(), JSON.stringify(file, null, 2));
  try {
    await mrFor(address, 5000).dbSet(PI_NS, 'comms', mode);
    return { onPi: true };
  } catch {
    return { onPi: false };
  }
});

/** What this app can flash on the Pi (our flasher, T7, design §2.5). */
const FLASH_CAPS = { canFlash: true, toolboardFlash: true, canBridge: true, extraBoards: true };
ipcMain.handle('engine-caps', async () => FLASH_CAPS);
/**
 * Q101: "Your boards need flashing" from the printer's RavenOS Moonraker part (GET /server/ravenos/flash; Start / Cancel /
 * Close = POST …/<what>). The flashing itself runs on the Pi, so the app can be closed meanwhile. null = no RavenOS part
 * on this printer (404): the app shows nothing. `beacon`: the printer has one (shown as "not touched").
 */
const beaconSeen = new Map();
ipcMain.handle('ravenos-flash', async (_e, address, what) => {
  if (what !== undefined && what !== 'start' && what !== 'cancel' && what !== 'close') throw new Error('Bad action.');
  const key = checkedHost(address);
  const mr = mrFor(address, what === 'start' ? 20000 : 6000);
  let st;
  try {
    st = what ? await mr.post(`/server/ravenos/flash/${what}`) : await mr.get('/server/ravenos/flash');
  } catch (e) {
    if (e && e.status === 404) return null;
    throw e;
  }
  if (!beaconSeen.has(key)) {
    try {
      beaconSeen.set(key, (await mr.objectsList()).includes('beacon'));
    } catch {
      /* Klipper not ready: ask again next time */
    }
  }
  return { st, beacon: !!beaconSeen.get(key) };
});
/** Summary · save stage "Write your own files": your macro folders (Q326) and single files (Q455), r3dtech-own.cfg and their include lines in printer.cfg (Moonraker; nothing restarts here). */
const addonsOk = (addons) =>
  !!addons &&
  typeof addons === 'object' &&
  typeof addons.configLines === 'string' &&
  Array.isArray(addons.macros) &&
  addons.macros.length <= 50 &&
  addons.macros.every((m) => m && typeof m === 'object' && typeof m.dir === 'string' && Array.isArray(m.files)) &&
  (addons.looseFiles === undefined || (Array.isArray(addons.looseFiles) && addons.looseFiles.length <= 200 && addons.looseFiles.every((f) => f && typeof f.name === 'string' && typeof f.text === 'string'))) &&
  JSON.stringify(addons).length <= 2_000_000;
// Q348 "Use Configurator's" per file of yours: config paths only.
const ownPathsOk = (L) => Array.isArray(L) && L.length <= 500 && L.every((p) => typeof p === 'string' && p.length <= 200 && /^[\w .+\/-]+\.cfg$/i.test(p) && !p.includes('..'));
ipcMain.handle('pi-write-own-files', async (_e, address, addons, useOurs) => {
  if (!addonsOk(addons)) throw new Error('Bad add-on state.');
  const u = useOurs ?? [];
  if (!ownPathsOk(u)) throw new Error('Bad file list.');
  // Config files only: allowed while printing (user 2026-12-08, as Mainsail's Save); the Klipper restart waits.
  return core.writeOwnFiles(mrFor(address, 15000), addons, u);
});
/** Q348: your files on the printer the save would leave alone (the Summary lists them with "Use Configurator's"). */
ipcMain.handle('pi-own-check', async (_e, address, addons) => {
  if (!addonsOk(addons)) throw new Error('Bad add-on state.');
  const plan = await core.planOwnFiles(mrFor(address, 15000), addons);
  return { notes: plan.notes, states: plan.states };
});
/** Mainsail UI restore (design-mainsail-restore): the printer's macros, kinematics and limits, for the card's checks. */
ipcMain.handle('pi-mainsail-info', async (_e, address) => core.mainsailPrinterInfo(mrFor(address, 15000)));
/** Step 10: the picked parts of the Mainsail UI file into Moonraker (mainsail namespace + webcams). */
ipcMain.handle('pi-mainsail-restore', async (_e, address, ui) => {
  if (!ui || typeof ui !== 'object' || typeof ui.name !== 'string' || !ui.data || typeof ui.data !== 'object' || Array.isArray(ui.data) || !Array.isArray(ui.off) || JSON.stringify(ui).length > 2_000_000)
    throw new Error('Bad Mainsail UI file.');
  return core.restoreMainsailOnPrinter(mrFor(address, 15000), ui);
});
ipcMain.handle('engine-hw-lists', async (_e, _address, config) => {
  if (!config || typeof config !== 'object' || JSON.stringify(config).length > 20000 || !Array.isArray(config.toolheads) || config.toolheads.length > 2) throw new Error('Bad configuration.');
  return core.hwListsFromData(await libraryData.files(), config);
});

/** A board in DFU mode (STM32 0483:df11) or BOOT mode (RP2040) on the Pi's USB. Throws when there is more than one. */
ipcMain.handle('engine-dfu-detect', async (e, address, boardPath) => {
  if (!boardPathOk(boardPath)) return false;
  return piFlash.dfuDetect(e.sender, address, boardPath);
});

/** The board shows up under its USB name again (after flashing, or after the SD card). */
ipcMain.handle('engine-board-detect', async (e, address, boardPath, who) => {
  if (!boardPathOk(boardPath) || !whoOk(who)) return false;
  return piFlash.boardDetect(address, boardPath, whoOf(who), e.sender);
});

/** SD card: build the firmware on the Pi, then save it as firmware.bin where the user picks (the SD card). Returns the path, or null when cancelled. */
ipcMain.handle('engine-sd-firmware', async (e, address, boardPath, canBitrate, canBridge, who) => {
  if (!boardPathOk(boardPath) || (canBitrate !== undefined && canBitrate !== null && !BITRATES.includes(canBitrate)) || (canBridge != null && typeof canBridge !== 'boolean') || !whoOk(who)) throw new Error('Bad request.');
  // The USB serial name (<id>-t<n> / <id>-b<n>) is built into the firmware, so the SD card build needs to know which board it is.
  const say = (line) => !e.sender.isDestroyed() && e.sender.send('flash-event', { line });
  const buf = await piFlash.sdFirmware(e.sender, address, boardPath, { method: 'sd', who: whoOf(who), ...(canBitrate ? { canBitrate } : {}), ...(canBridge ? { bridge: true } : {}) }, say);
  const win = BrowserWindow.fromWebContents(e.sender);
  const res = await dialog.showSaveDialog(win, { title: 'Save firmware.bin to the SD card', defaultPath: 'firmware.bin', filters: [{ name: 'Firmware', extensions: ['bin'] }] });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, buf);
  return res.filePath;
});

/** The board's BOOT picture (where BOOT / RESET / the BOOT0 jumper are) from our library, as a data: URL. */
ipcMain.handle('engine-dfu-image', async (_e, _address, boardPath) => {
  if (!boardPathOk(boardPath)) return null;
  try {
    return await libraryData.picture('dfu', (await piFlash.boardFor(boardPath)).id);
  } catch {
    return null;
  }
});

/** Config file dates (Pi clock): safety net that notices a saved configuration. */
ipcMain.handle('config-snapshot', async (_e, address) => core.readConfigSnapshot(mrFor(address)));

// Paired printers: <userData>/printers.json (no secrets in it; keys go to the OS keychain later).
const printersFile = () => path.join(app.getPath('userData'), 'printers.json');
async function readPrinters() {
  try {
    return core.parsePrinterFile(JSON.parse(await fs.promises.readFile(printersFile(), 'utf8')));
  } catch {
    return core.parsePrinterFile(null);
  }
}
ipcMain.handle('printers-list', async () => (await readPrinters()).printers);
ipcMain.handle('printers-save', async (_e, p) => {
  if (!p || typeof p.name !== 'string' || typeof p.address !== 'string') throw new Error('Bad printer');
  const address = `http://${checkedHost(p.address)}`;
  const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
  const { file, printer } = core.upsertPrinter(await readPrinters(), { name: p.name.slice(0, 63), address, piModel: str(p.piModel), os: str(p.os) });
  await fs.promises.mkdir(path.dirname(printersFile()), { recursive: true });
  const tmp = printersFile() + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(file, null, 2));
  await fs.promises.rename(tmp, printersFile());
  return printer;
});

// Q42: "Configurator" in Mainsail's sidebar → the Pi's /r3dtech/open/ page → r3dtech://configure?host=<pi>&name=<hostname>.
// This app opens on step 9 with that printer. One window only: a second start hands its link over and quits.
const LINK_SCHEME = 'r3dtech';
const screenshotRun = !!process.env.R3DTECH_SCREENSHOT;
let mainWin = null;
let pendingLink = null;
function linkFrom(argv) {
  const raw = (argv || []).find((a) => typeof a === 'string' && a.startsWith(`${LINK_SCHEME}://`));
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.hostname !== 'configure') return null;
    const host = checkedHost(u.searchParams.get('host') ?? '');
    const name = (u.searchParams.get('name') ?? '').replace(/[^A-Za-z0-9.-]/g, '').slice(0, 63);
    return { host, name };
  } catch {
    return null;
  }
}
function deliverLink(link) {
  if (!link) return;
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
    mainWin.webContents.send('open-link', link);
  } else pendingLink = link;
}
ipcMain.handle('open-link-initial', () => {
  const l = pendingLink;
  pendingLink = null;
  return l;
});
/** Makes this app the handler for r3dtech:// links (Windows: registry; Linux: a .desktop file + xdg-mime). */
async function registerLinkScheme() {
  const dev = process.defaultApp ? [app.getAppPath()] : [];
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setAsDefaultProtocolClient(LINK_SCHEME, process.execPath, dev);
    return;
  }
  if (process.platform !== 'linux') return;
  const q = (x) => `"${String(x).replace(/(["`$\\])/g, '\\$1')}"`;
  const file = path.join(os.homedir(), '.local', 'share', 'applications', 'raven-3d-tech-tools-link.desktop');
  const body = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=RavenOS',
    'Comment=Opens the configurator from Mainsail',
    `Exec=${[process.execPath, ...dev].map(q).join(' ')} %u`,
    `Icon=${path.join(__dirname, '..', 'assets', 'icon.png')}`,
    'NoDisplay=true',
    'Terminal=false',
    `MimeType=x-scheme-handler/${LINK_SCHEME};`,
    '',
  ].join('\n');
  try {
    const old = await fs.promises.readFile(file, 'utf8').catch(() => '');
    if (old !== body) {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, body);
    }
    require('node:child_process').execFile('xdg-mime', ['default', path.basename(file), `x-scheme-handler/${LINK_SCHEME}`], () => {});
  } catch {
    /* links from Mainsail just won't open the app; everything else works */
  }
}
if (!screenshotRun) {
  if (!app.requestSingleInstanceLock()) app.exit(0);
  pendingLink = linkFrom(process.argv);
  app.on('second-instance', (_e, argv) => deliverLink(linkFrom(argv) ?? { focus: true }));
  app.on('open-url', (e, url) => {
    e.preventDefault();
    deliverLink(linkFrom([url]));
  });
}

function createWindow() {
  // Screenshots at other sizes (DESIGN §5.1): R3DTECH_WINDOW=820x1180
  const [w, h] = (process.env.R3DTECH_WINDOW || '1440x940').split('x').map(Number);
  const win = new BrowserWindow({
    width: w || 1440,
    height: h || 940,
    // Small minimum on purpose: the UI adapts down to phone width (DESIGN §5.1).
    minWidth: 480,
    minHeight: 480,
    title: 'RavenOS',
    // Raven "R" from our wordmark (taskbar, window switcher, title bar).
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  mainWin = win;

  // Smoke test / CI: R3DTECH_SCREENSHOT=out.png saves the first screen and quits.
  const shot = process.env.R3DTECH_SCREENSHOT;
  if (shot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // R3DTECH_SCREENSHOT_DELAY=ms waits longer (e.g. for step 5 to find the Pi).
        // R3DTECH_SCROLL_TO=<css selector> scrolls that element to the top first (parts below the window).
        const sel = process.env.R3DTECH_SCROLL_TO;
        if (sel) {
          await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({block:'start'})`).catch(() => {});
          await new Promise((r) => setTimeout(r, 400));
        }
        const img = await win.webContents.capturePage();
        await fs.promises.writeFile(shot, img.toPNG());
        app.quit();
      }, Number(process.env.R3DTECH_SCREENSHOT_DELAY) || 1500);
    });
  }

  // The app never navigates away; external links open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Screenshots/reviews: R3DTECH_SCREEN=boot opens that screen, R3DTECH_NAME=<hostname> fills step 5's name.
  const query = {};
  if (process.env.R3DTECH_SCREEN) query.screen = process.env.R3DTECH_SCREEN;
  if (process.env.R3DTECH_NAME) query.name = process.env.R3DTECH_NAME;
  // R3DTECH_QUERY="pick=v-core-4-1-idex:500": more preview settings for screenshots.
  for (const [k, v] of new URLSearchParams(process.env.R3DTECH_QUERY || '')) if (/^[a-z]{1,12}$/.test(k)) query[k] = v;
  const devUrl = process.env.R3DTECH_DEV_URL;
  if (devUrl) void win.loadURL(devUrl + (Object.keys(query).length ? '?' + new URLSearchParams(query) : ''));
  else void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { query });
}

app.whenReady().then(() => {
  if (!screenshotRun) void registerLinkScheme();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
