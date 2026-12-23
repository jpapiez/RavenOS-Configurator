// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Steps 3–4 (DESIGN §2.3–§2.4): this PC's defaults, the drive list, profiles, and Build & write:
// download → verify → unpack → settings into the FAT boot partition (mtools, no root) → write (admin password) →
// read back → eject → delete the working copy. Every input from the page is checked here again.
const { app, dialog, ipcMain, safeStorage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../lib/core.cjs');
const { state, run, unpack, writeBootFiles, checkBootFiles, putBootDir, uasTrouble, writeLinux, ejectLinux } = require('./image-tools.cjs');
const { toAbLayout } = require('./ab-layout.cjs');
const win = require('./win-write.cjs');
const { getPassword, closeBox } = require('./sudo.cjs');
const { newHostKey } = require('./pi-ssh.cjs');
const { progressFile } = require('./progress-file.cjs');

const WINDOWS = process.platform === 'win32';

const SHA = /^[0-9a-f]{64}$/;
const LINUX_DEV = /^\/dev\/(sd[a-z]{1,2}|mmcblk\d+|nvme\d+n\d+|vd[a-z])$/;

// ---- this PC's defaults ------------------------------------------------------------

async function sshKeys() {
  const dir = path.join(os.homedir(), '.ssh');
  let names = [];
  try {
    names = (await fs.promises.readdir(dir)).filter((n) => /^id_[a-z0-9_-]+\.pub$/.test(n));
  } catch {
    return [];
  }
  // ed25519 first (the key the printers use), then the rest
  names.sort((a, b) => +b.includes('ed25519') - +a.includes('ed25519') || a.localeCompare(b));
  const out = [];
  for (const n of names) {
    const line = (await fs.promises.readFile(path.join(dir, n), 'utf-8')).trim().split('\n')[0];
    if (core.sshKeyOk(line)) out.push({ path: `~/.ssh/${n}`, line });
  }
  return out;
}

ipcMain.handle('img-pc-defaults', async () => ({
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  // The system's own locale (en-AU): app.getLocale() is Chromium's UI language, which turns en-AU into en-GB (no en-AU translation),
  // so a fresh install defaulted the Wi-Fi country to GB in Australia (found in the Q295 run).
  locale: app.getSystemLocale?.() || app.getLocale(),
  sshKeys: await sshKeys(),
}));

/**
 * Q18 (user, 2026-12-06): "Make a new key for this printer", no passphrase. No ~/.ssh/id_ed25519 yet: that one is made
 * (ssh uses it by itself). Otherwise ~/.ssh/id_ed25519_<printer> plus a Host block in ~/.ssh/config, so
 * `ssh pi@<printer>.local` just works. Never overwrites a key; an existing printer key is simply picked.
 */
ipcMain.handle('img-make-ssh-key', async (_e, hostname) => {
  const dir = path.join(os.homedir(), '.ssh');
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const host = typeof hostname === 'string' && core.hostnameOk(hostname) ? hostname : null;
  const def = path.join(dir, 'id_ed25519');
  let file = def;
  if (fs.existsSync(def)) {
    if (!host) throw new Error('Give the printer a name first (Printer name, above).');
    file = path.join(dir, `id_ed25519_${host}`);
  }
  if (!fs.existsSync(file)) {
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `${host || os.userInfo().username}@${os.hostname()} (RavenOS app)`, '-f', file]);
  }
  if (file !== def) {
    const cfg = path.join(dir, 'config');
    const now = await fs.promises.readFile(cfg, 'utf-8').catch(() => '');
    if (!now.includes(`IdentityFile ~/.ssh/id_ed25519_${host}`)) {
      const block = `${now && !now.endsWith('\n') ? '\n' : ''}\n# RavenOS app: login key for the printer ${host}\nHost ${host} ${host}.local\n    IdentityFile ~/.ssh/id_ed25519_${host}\n`;
      await fs.promises.appendFile(cfg, block, { mode: 0o600 });
    }
  }
  const keys = await sshKeys();
  const made = keys.find((k) => k.path === `~/.ssh/${path.basename(file)}.pub`);
  return { keys, line: made?.line ?? '' };
});

// ---- drives ------------------------------------------------------------------------

async function listDrives() {
  if (process.platform === 'linux') {
    const out = await run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,SIZE,TYPE,TRAN,RM,HOTPLUG,MODEL,VENDOR,MOUNTPOINTS,LABEL,FSTYPE,PARTLABEL']);
    return core.fromLsblk(JSON.parse(out));
  }
  if (process.platform === 'win32') {
    const ps =
      'Get-Disk | ForEach-Object { $p = Get-Partition -DiskNumber $_.Number -ErrorAction SilentlyContinue; ' +
      '[pscustomobject]@{ Number=$_.Number; FriendlyName=$_.FriendlyName; Size=$_.Size; BusType=[string]$_.BusType; IsSystem=$_.IsSystem; IsBoot=$_.IsBoot; ' +
      'Letters=@($p | Where-Object DriveLetter | ForEach-Object { [string]$_.DriveLetter }); Labels=@($p | Get-Volume -ErrorAction SilentlyContinue | ForEach-Object FileSystemLabel) } } | ConvertTo-Json -Depth 3';
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    return core.fromWindowsDisks(out.trim() ? JSON.parse(out) : []);
  }
  return [];
}
ipcMain.handle('img-drives', () => listDrives());
// Q12/Q13: the Backup button in the Erase dialog
require('./drive-backup.cjs').register(ipcMain, listDrives, () => !!state.current, LINUX_DEV);
// Step 6 · eMMC: opens a Compute Module's eMMC as a drive (rpiboot)
require('./rpiboot.cjs').register(ipcMain, listDrives, () => cacheDirOf());

// ---- profiles (Wi-Fi password and login password encrypted with the OS keyring) ----

const profilesFile = () => path.join(app.getPath('userData'), 'profiles.json');
async function readProfiles() {
  try {
    const f = JSON.parse(await fs.promises.readFile(profilesFile(), 'utf-8'));
    return Array.isArray(f.profiles) ? f.profiles : [];
  } catch {
    return [];
  }
}
const SECRET_KEYS = ['wifiPassword', 'password'];
ipcMain.handle('img-profiles', async () => {
  const list = await readProfiles();
  const canDecrypt = safeStorage.isEncryptionAvailable();
  return list.map((p) => {
    const settings = { ...p.settings };
    for (const k of SECRET_KEYS) {
      settings[k] = '';
      if (canDecrypt && p.secrets?.[k]) {
        try {
          settings[k] = safeStorage.decryptString(Buffer.from(p.secrets[k], 'base64'));
        } catch {
          // keyring changed: the secret has to be typed again
        }
      }
    }
    return { name: p.name, settings };
  });
});
ipcMain.handle('img-profile-save', async (_e, name, settings) => {
  if (typeof name !== 'string' || !name.trim() || name.length > 60 || typeof settings !== 'object' || !settings) throw new Error('Bad profile.');
  const plain = { ...settings };
  delete plain.hostname;
  const secrets = {};
  const keyring = safeStorage.isEncryptionAvailable();
  for (const k of SECRET_KEYS) {
    const v = typeof plain[k] === 'string' ? plain[k] : '';
    delete plain[k];
    if (v && keyring) secrets[k] = safeStorage.encryptString(v).toString('base64');
  }
  const list = (await readProfiles()).filter((p) => p.name !== name.trim());
  list.unshift({ name: name.trim(), settings: plain, secrets });
  await fs.promises.mkdir(path.dirname(profilesFile()), { recursive: true });
  await fs.promises.writeFile(profilesFile(), JSON.stringify({ profiles: list }, null, 2), { mode: 0o600 });
  return { keyring };
});

// ---- the saved build (Q15) ---------------------------------------------------------
// ~/Raven 3D Tech Backups/builds/<printer>.json after every step; _unnamed.json until step 5 names the printer.
// Passwords encrypted with the OS keyring, like the profiles; without a keyring they're left out and asked again.

const buildsDir = () => path.join(os.homedir(), 'Raven 3D Tech Backups', 'builds');
const UNNAMED = '_unnamed.json';

ipcMain.handle('build-save', async (_e, r) => {
  if (!r || typeof r !== 'object' || r.v !== 1 || typeof r.screen !== 'string') throw new Error('Bad build.');
  const json = JSON.stringify(r);
  if (json.length > 500_000) throw new Error('Build too big.');
  const rec = JSON.parse(json);
  const host = rec.settings?.hostname;
  const file = typeof host === 'string' && core.hostnameOk(host) ? `${host}.json` : UNNAMED;
  rec.secrets = {};
  if (rec.settings) {
    const keyring = safeStorage.isEncryptionAvailable();
    for (const k of SECRET_KEYS) {
      const v = typeof rec.settings[k] === 'string' ? rec.settings[k] : '';
      rec.settings[k] = '';
      if (v && keyring) rec.secrets[k] = safeStorage.encryptString(v).toString('base64');
    }
  }
  rec.savedAt = new Date().toISOString();
  await fs.promises.mkdir(buildsDir(), { recursive: true });
  const tmpFile = path.join(buildsDir(), `.${file}.tmp`);
  await fs.promises.writeFile(tmpFile, JSON.stringify(rec, null, 2), { mode: 0o600 });
  await fs.promises.rename(tmpFile, path.join(buildsDir(), file));
  if (file !== UNNAMED) await fs.promises.rm(path.join(buildsDir(), UNNAMED), { force: true });
});

ipcMain.handle('build-latest', async () => {
  let names = [];
  try {
    names = (await fs.promises.readdir(buildsDir())).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
  } catch {
    return null;
  }
  let best = null;
  for (const n of names) {
    try {
      const r = JSON.parse(await fs.promises.readFile(path.join(buildsDir(), n), 'utf-8'));
      if (r && r.v === 1 && (!best || String(r.savedAt) > String(best.savedAt))) best = r;
    } catch {
      // a damaged file is skipped
    }
  }
  if (!best || best.finished) return null;
  if (best.settings) {
    const canDecrypt = safeStorage.isEncryptionAvailable();
    for (const k of SECRET_KEYS) {
      if (canDecrypt && best.secrets?.[k]) {
        try {
          best.settings[k] = safeStorage.decryptString(Buffer.from(best.secrets[k], 'base64'));
        } catch {
          // keyring changed: typed again
        }
      }
    }
  }
  delete best.secrets;
  return best;
});

// ---- the image list ----------------------------------------------------------------

/** images.json from the app's data folder (or R3DTECH_MANIFEST), until the release one exists. null = use the sample. */
ipcMain.handle('img-manifest', async () => {
  const file = process.env.R3DTECH_MANIFEST || path.join(app.getPath('userData'), 'images.json');
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf-8'));
  } catch {
    return null;
  }
});

/**
 * Q323 = 1: the newest Klipper / Moonraker / Kalico version tags from GitHub, looked up each start
 * (public repos only, nothing about the user is sent). No internet or rate-limited: the last ones found.
 */
let upstreamOnce = null;
ipcMain.handle('img-upstream-versions', () => (upstreamOnce ??= upstreamVersions()));

async function upstreamVersions() {
  const file = path.join(app.getPath('userData'), 'upstream-versions.json');
  let saved = {};
  try {
    saved = JSON.parse(await fs.promises.readFile(file, 'utf-8')) || {};
  } catch {
    /* first start */
  }
  const found = {};
  await Promise.all(
    Object.entries(core.UPSTREAM_REPOS).map(async ([name, repo]) => {
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/tags?per_page=100`, {
          headers: { 'User-Agent': 'Raven-3D-Tech-Tools', Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return;
        const list = await res.json();
        const tag = Array.isArray(list) ? core.newestTag(list.map((t) => String(t?.name ?? ''))) : undefined;
        if (tag) found[name] = tag;
      } catch {
        /* offline: keep the saved one */
      }
    }),
  );
  const merged = { ...saved, ...found };
  if (Object.keys(found).length) await fs.promises.writeFile(file, JSON.stringify(merged, null, 2)).catch(() => {});
  return merged;
}

// ---- Option B: the official Raspberry Pi OS (PROCESS.md "Option B in the app") ----------

const IMAGER_LIST = 'https://downloads.raspberrypi.com/os_list_imagingutility_v4.json';
const OFFICIAL_NAME = 'Raspberry Pi OS Lite (64-bit)';
const OFFICIAL_URL = /^https:\/\/downloads\.raspberrypi\.com\/[\w./-]+\.img\.xz$/;

/** The same file Raspberry Pi Imager offers, with the checksum Raspberry Pi publishes next to it. */
ipcMain.handle('img-official-os', async () => {
  const res = await fetch(IMAGER_LIST, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Raspberry Pi's image list didn't answer (${res.status}).`);
  const list = await res.json();
  const find = (items) => {
    for (const o of items || []) {
      if (o.subitems) {
        const f = find(o.subitems);
        if (f) return f;
      } else if (o.name === OFFICIAL_NAME) return o;
    }
    return null;
  };
  const o = find(list.os_list);
  if (!o || !OFFICIAL_URL.test(o.url) || !(o.image_download_size > 0)) throw new Error(`${OFFICIAL_NAME} isn't in Raspberry Pi's image list.`);
  const sumRes = await fetch(`${o.url}.sha256`, { signal: AbortSignal.timeout(15000) });
  if (!sumRes.ok) throw new Error(`No checksum published for ${o.url.split('/').pop()}.`);
  const sha256 = (await sumRes.text()).trim().split(/\s+/)[0].toLowerCase();
  if (!SHA.test(sha256)) throw new Error('Raspberry Pi’s checksum file is unreadable.');
  return { name: o.name, version: o.release_date, url: o.url, sha256, size: o.image_download_size, devices: o.devices || [] };
});

/** Our private RavenOS folder repo, copied from this PC (user, 2026-12-06: repos stay private; "use whatever is needed for local use"). */
const { sourceDir: SRC_DIR } = require('./source-dir.cjs');
const LOCAL_REPOS = { ravenos: 'RavenOS' };

/** One fork as a shallow .git copy (with the nearest version tag, so Klipper knows its version), as .tgz in dir. */
async function packSource(dir, key) {
  {
    const ref = core.INSTALL_SOURCES[key];
    const repo = path.join(SRC_DIR(), LOCAL_REPOS[key]);
    if (!fs.existsSync(path.join(repo, '.git'))) throw new Error(`${LOCAL_REPOS[key]} isn't on this computer (looked in ${SRC_DIR()}).`);
    const clone = path.join(dir, `src-${key}`);
    await run('git', ['clone', '-q', '--depth', '30', '--branch', ref.branch, `file://${repo}`, clone]);
    const tag = await run('git', ['-C', repo, 'describe', '--tags', '--abbrev=0', ref.branch]).then((t) => t.trim(), () => '');
    if (tag) await run('git', ['-C', clone, 'fetch', '-q', '--depth', '30', 'origin', `refs/tags/${tag}:refs/tags/${tag}`]).catch(() => {});
    const head = (await run('git', ['-C', clone, 'describe', '--tags', '--always'])).trim();
    await run('tar', ['-C', clone, '-czf', path.join(dir, ref.file), '.git']);
    await fs.promises.rm(clone, { recursive: true, force: true });
    return `${LOCAL_REPOS[key]} · branch ${ref.branch} @ ${head}`;
  }
}

// ---- Build & write -----------------------------------------------------------------



function cacheFile(imageCacheDir, sha) {
  return path.join(imageCacheDir, `${sha}.img.xz`);
}

async function download(url, file, size, send) {
  const part = file + '.part';
  let have = 0;
  try {
    have = (await fs.promises.stat(part)).size;
  } catch {
    have = 0;
  }
  const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {} });
  if (!res.ok && res.status !== 206) throw new Error(`Download failed: HTTP ${res.status}`);
  if (have && res.status !== 206) have = 0; // server ignored the resume: start again
  const total = Number(res.headers.get('content-length') || 0) + have || size;
  const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
  let done = have;
  let t0 = Date.now();
  let b0 = done;
  for await (const chunk of res.body) {
    if (state.current?.cancelled) throw new Error('Cancelled.');
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    done += chunk.length;
    const dt = (Date.now() - t0) / 1000;
    if (dt > 0.5) {
      send({ type: 'progress', task: 'download', done, total, bytesPerSec: (done - b0) / dt });
      t0 = Date.now();
      b0 = done;
    }
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  await fs.promises.rename(part, file);
}

async function sha256Of(file, task, send) {
  const total = (await fs.promises.stat(file)).size;
  const h = crypto.createHash('sha256');
  let done = 0;
  let last = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 << 20 })) {
    if (state.current?.cancelled) throw new Error('Cancelled.');
    h.update(chunk);
    done += chunk.length;
    if (task && Date.now() - last > 300) {
      send({ type: 'progress', task, done, total });
      last = Date.now();
    }
  }
  return h.digest('hex');
}

async function unmountAll(drive) {
  if (process.platform !== 'linux') return;
  const out = JSON.parse(await run('lsblk', ['-J', '-o', 'PATH,MOUNTPOINTS', drive.device]));
  const walk = (d) => [d, ...(d.children || []).flatMap(walk)];
  for (const d of (out.blockdevices || []).flatMap(walk)) {
    if ((d.mountpoints || []).some(Boolean)) await run('udisksctl', ['unmount', '-b', d.path]);
  }
}

function pcAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

ipcMain.handle('img-save-path', async (e, suggested) => {
  const r = await dialog.showSaveDialog(require('electron').BrowserWindow.fromWebContents(e.sender), {
    title: 'Save image file',
    defaultPath: path.join(app.getPath('downloads'), String(suggested || 'ravenos.img').replace(/[^\w.-]/g, '_')),
    filters: [{ name: 'Disk image', extensions: ['img'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('img-cancel', (e) => {
  if (!state.current) return false;
  state.current.cancelled = true;
  closeBox(e.sender);
  for (const c of state.current.children) c.kill('SIGTERM');
  return true;
});

/**
 * job = { osName, version, url, sha256, size, device, driveName, settings, comms, saveTo? }. The boot files are made here
 * (core.bootFiles) from the settings, so the page can't put anything else on the drive.
 */
ipcMain.handle('img-build', async (e, job) => {
  const imageCacheDir = cacheDirOf();
  if (state.current) throw new Error('A build is already running.');
  if (!job || typeof job !== 'object' || !SHA.test(job.sha256) || !/^https:\/\//.test(job.url) || !(job.size > 0)) throw new Error('Bad image.');
  const errs = core.builderErrors(job.settings);
  if (Object.keys(errs).length) throw new Error(`Settings: ${Object.values(errs)[0]}`);
  if (core.commsBlocker(job.comms)) throw new Error(core.commsBlocker(job.comms));
  const send = (ev) => !e.sender.isDestroyed() && e.sender.send('img-event', ev);

  let drive = null;
  if (!job.saveTo) {
    if (process.platform !== 'linux' && !WINDOWS) throw new Error('Writing a drive from this app works on Linux and Windows. Use Save image file… and write it with Raspberry Pi Imager.');
    if (!(WINDOWS ? win.WIN_DEV : LINUX_DEV).test(job.device)) throw new Error('Bad drive.');
    // Checked again against the drive list right now: removable, not a system disk, big enough.
    const rows = core.driveRows(await listDrives(), job.settings.boot, job.settings.layout);
    drive = rows.find((r) => r.drive.device === job.device);
    if (!drive) throw new Error('The drive is gone or isn’t allowed. Go back to Build & write and pick it again.');
    if (!drive.fits) throw new Error(`${drive.drive.name}: ${drive.reason}`);
    drive = drive.drive;
  } else if (typeof job.saveTo !== 'string' || !path.isAbsolute(job.saveTo)) throw new Error('Bad file name.');

  state.current = { children: new Set(), cancelled: false };
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'r3dtech-work-'));
  const work = path.join(tmp, 'image.img');
  try {
    // 1 download
    await fs.promises.mkdir(imageCacheDir, { recursive: true });
    const file = cacheFile(imageCacheDir, job.sha256);
    if (fs.existsSync(file)) send({ type: 'skip', task: 'download', detail: 'Already in the cache' });
    else {
      send({ type: 'start', task: 'download' });
      await download(job.url, file, job.size, send);
      send({ type: 'done', task: 'download', detail: 'Downloaded' });
    }
    // 2 verify
    send({ type: 'start', task: 'verify' });
    let t = Date.now();
    let written = null; // Linux write result: { poweredOff }
    const got = await sha256Of(file, 'verify', send);
    if (got !== job.sha256) {
      await fs.promises.rm(file, { force: true });
      throw new Error('The download is damaged (SHA-256 doesn’t match the release). It was deleted; press Try again to download it again.');
    }
    send({ type: 'done', task: 'verify', detail: 'SHA-256 matches Raspberry Pi’s published checksum', secs: Math.round((Date.now() - t) / 1000) });
    // 2b option B: the RavenOS folder, copied from this PC (later: downloaded, once public). T9: no configurator fork.
    // Klipper isn't copied: the Pi clones mainline from GitHub (Q21).
    const pieceDir = path.join(tmp, 'r3dtech');
    await fs.promises.mkdir(pieceDir);
    // Without our repo next to the app (every installed app) nothing is copied: the Pi clones RavenOS from GitHub.
    for (const key of ['ravenos']) {
      if (!fs.existsSync(path.join(SRC_DIR(), LOCAL_REPOS[key], '.git'))) {
        send({ type: 'skip', task: key, detail: 'The Pi downloads it from GitHub at its first start' });
        continue;
      }
      send({ type: 'start', task: key, detail: 'Copying from this computer' });
      t = Date.now();
      const label = await packSource(pieceDir, key);
      send({ type: 'done', task: key, detail: label, secs: Math.round((Date.now() - t) / 1000) });
    }
    // 3 unpack
    send({ type: 'start', task: 'unpack' });
    t = Date.now();
    await unpack(file, work, send);
    send({ type: 'done', task: 'unpack', secs: Math.round((Date.now() - t) / 1000) });
    // 4 settings
    send({ type: 'start', task: 'settings' });
    const ip = pcAddress();
    const picks = { webUi: 'mainsail', piModel: typeof job.picks?.piModel === 'string' ? job.picks.piModel : undefined };
    // Q324: the Pi's SSH key is made here, so the first connection to the rebuilt Pi is checked against it.
    const hostKey = await newHostKey(job.settings.hostname);
    const files = core.bootFiles(job.settings, job.comms, {
      appVersion: app.getVersion(),
      hostKey,
      picks,
      pairing: job.settings.pairing && ip ? { app: `http://${ip}:7800`, token: crypto.randomBytes(16).toString('hex') } : undefined,
    });
    const uasId = drive ? await (WINDOWS ? win.uasTrouble : uasTrouble)(drive.device) : null;
    const wrote = await writeBootFiles(work, files, uasId);
    send({ type: 'done', task: 'settings', detail: ['user-data', 'network-config', files.configTxt.length && 'config.txt', uasId && 'cmdline.txt (plain USB mode for this SSD adapter)', files.pairing && 'pairing token'].filter(Boolean).join(' · ') });
    // 4b option B: choices + install script + the two copies into the boot partition's r3dtech/ folder
    send({ type: 'start', task: 'pieces' });
    t = Date.now();
    await fs.promises.writeFile(path.join(pieceDir, 'choices.json'), files.choices);
    // T9: the first printer.cfg (our layout, RavenOS's starter include) until step 9 writes the real one
    await fs.promises.writeFile(path.join(pieceDir, 'printer.cfg'), core.starterPrinterCfg());
    for (const f of ['r3dtech-install.sh', 'r3dtech-status.py']) await fs.promises.copyFile(path.join(__dirname, '..', 'pi', f), path.join(pieceDir, f));
    // Q16: our green Mainsail theme goes along (installed as config/.theme by the web page piece)
    await fs.promises.cp(path.join(__dirname, '..', 'pi', 'theme'), path.join(pieceDir, 'theme'), { recursive: true });
    await putBootDir(work, pieceDir);
    const ab = job.settings.layout === 'ab';
    if (ab) Object.assign(wrote, await toAbLayout(work, tmp)); // last: it moves the boot partition
    await checkBootFiles(work, wrote, ab); // Q302: before the drive is touched
    send({ type: 'done', task: 'pieces', detail: 'choices.json · install script · starter printer.cfg · Raven 3D Tech theme', secs: Math.round((Date.now() - t) / 1000) });

    if (job.saveTo) {
      send({ type: 'start', task: 'write', detail: job.saveTo });
      await fs.promises.copyFile(work, job.saveTo);
      send({ type: 'done', task: 'write', detail: `Saved: ${job.saveTo}` });
      send({ type: 'skip', task: 'readback', detail: 'Not needed for a file' });
    } else {
      // 5 write + 6 read back
      const size = (await fs.promises.stat(work)).size;
      if (size > drive.size) throw new Error(`${drive.name} is smaller than the image.`);
      if (WINDOWS) {
        const sum = await sha256Of(work, null, send);
        send({ type: 'start', task: 'write', detail: 'Windows asks if the app may make changes: choose Yes' });
        await win.writeWindows(work, drive.device, drive.size, size, sum, send, tmp);
      } else {
        send({ type: 'start', task: 'write', detail: 'Type this computer’s admin password in the box' });
        const expected = sha256Of(work, null, send); // runs while the password box is open
        const pw = await getPassword(e.sender, `Writing ${drive.name} (${drive.device}) needs this computer’s admin password.`, 'written', () => !!state.current?.cancelled);
        send({ type: 'start', task: 'write', detail: 'Password accepted · getting the drive ready' });
        await unmountAll(drive);
        written = await writeLinux(work, drive.device, size, await expected, send, pw);
      }
    }
    // 7 eject + delete (Q299: never left mounted, already ejected at the end)
    send({ type: 'start', task: 'eject' });
    await fs.promises.rm(tmp, { recursive: true, force: true });
    let ejected = 'Working copy deleted';
    if (drive && WINDOWS) ejected = 'Working copy deleted · if Windows offers to format the drive, choose Cancel. Eject it, then unplug it';
    else if (drive) {
      const how = written?.poweredOff ? 'off' : await ejectLinux(drive.device);
      ejected = how === 'off' ? 'Ejected · safe to unplug the drive' : 'Unmounted · safe to unplug the drive (this reader can’t switch it off)';
    }
    send({ type: 'done', task: 'eject', detail: ejected });
    // A new drive = a new printer setup: step 9 must not open on an old build's Summary with its old boards
    // (500, 2026-12-12). The old Pi's copy in Moonraker's database went with the old drive.
    if (!job.saveTo) await fs.promises.rm(progressFile(job.settings.hostname), { force: true }).catch(() => {});
    return { ok: true };
  } finally {
    // Never leave the working copy with the Wi-Fi password behind (DESIGN §2.4 step 6).
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    state.current = null;
  }
});

let cacheDirOf = () => {
  throw new Error('image.cjs: init() not called');
};
/** main.cjs hands over its download-cache folder (never taken from the page). */
module.exports = {
  init(imageCacheDir) {
    cacheDirOf = imageCacheDir;
  },
};
