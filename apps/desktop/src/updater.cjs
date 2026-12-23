// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// App updater (L6, docs/design-l6-app-updater.md): looks for a newer release, downloads it, checks it, installs it.
// What a release says is read by core's app-update.ts. Nothing is installed before the user presses Install.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO = 'Raven3DTech/RavenOS-Configurator';
const FEED = { latest: `https://api.github.com/repos/${REPO}/releases/latest`, files: `https://github.com/${REPO}/releases/download/` };
const PAGE = `https://github.com/${REPO}/releases`;

/** Tests only: a made-up release on this computer. Any other address is ignored. */
function feed(env = process.env) {
  const t = env.R3DTECH_UPDATE_FEED;
  return t && /^http:\/\/127\.0\.0\.1:\d{2,5}\/$/.test(t) ? { latest: t + 'latest', files: t } : FEED;
}

/** How this app was installed: decides the file and the way to install it. */
function installKind({ platform = process.platform, env = process.env, packaged, exe = process.execPath } = {}) {
  if (!packaged) return 'source';
  if (platform === 'win32') return 'nsis';
  if (platform === 'linux') return env.APPIMAGE ? 'appimage' : exe.startsWith('/opt/') ? 'deb' : 'source';
  return 'source';
}

/** { state: 'newest' | 'newer' | 'none' | 'offline' }: 'none' = no release published yet. */
async function check(core, { version, kind, arch = process.arch, from = feed(), timeoutMs = 10000 }) {
  let r;
  try {
    r = await fetch(from.latest, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'RavenOS' }, signal: AbortSignal.timeout(timeoutMs) });
    if (r.status === 404) return { state: 'none' };
    if (!r.ok) return { state: 'offline' };
    r = await r.json();
  } catch {
    return { state: 'offline' };
  }
  const release = core.readRelease(r, kind, arch, from.files);
  if (!release) return { state: 'none' };
  return core.isNewerRelease(release.version, version) ? { state: 'newer', release } : { state: 'newest' };
}

/** Downloads `file` into `dir` and checks size and SHA-256. A wrong or broken file is deleted. Returns its path. */
async function download(file, dir, onProgress = () => {}, signal) {
  await fs.promises.rm(dir, { recursive: true, force: true });
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const to = path.join(dir, file.name);
  const out = await fs.promises.open(to, 'wx', 0o600);
  let ok = false;
  try {
    const r = await fetch(file.url, { headers: { 'user-agent': 'RavenOS' }, signal });
    if (!r.ok || !r.body) throw new Error(`The download didn’t start (${r.status}).`);
    const hash = crypto.createHash('sha256');
    let got = 0;
    for await (const part of r.body) {
      got += part.length;
      if (got > file.size) break;
      hash.update(part);
      await out.writeFile(part);
      onProgress(Math.min(99, Math.floor((got / file.size) * 100)));
    }
    if (got !== file.size || hash.digest('hex') !== file.sha256) throw new Error('The downloaded file is damaged or not the right one, so it was deleted. Nothing was installed.');
    ok = true;
    return to;
  } catch (e) {
    if (signal?.aborted) throw new Error('Download stopped. Nothing was installed.');
    if (e instanceof TypeError || e?.name === 'TimeoutError') throw new Error('The connection broke during the download. Nothing was installed.');
    throw e;
  } finally {
    await out.close();
    if (!ok) await fs.promises.rm(to, { force: true });
  }
}

/** AppImage: the new file takes the old one's place under the same name, in one step. */
async function replaceAppImage(file, appImage) {
  const next = appImage + '.new';
  try {
    await fs.promises.copyFile(file, next);
    await fs.promises.chmod(next, 0o755);
    await fs.promises.rename(next, appImage);
  } catch (e) {
    await fs.promises.rm(next, { force: true }).catch(() => {});
    if (['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw new Error(`RavenOS may not change its own file in ${path.dirname(appImage)}. Download the new version from the release page instead.`);
    throw e;
  }
}

function installDeb(spawnRoot, pw, file) {
  return new Promise((resolve, reject) => {
    const p = spawnRoot(pw, 'apt-get', ['install', '-y', '--no-remove', file], { env: { ...process.env, LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' } });
    let log = '';
    const add = (d) => (log = (log + d).slice(-4000));
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`The package could not be installed: ${log.trim().split('\n').filter((l) => /^E:|error/i.test(l)).slice(-2).join(' ') || `apt-get ended with ${code}`}`))));
  });
}

function init({ app, ipcMain, shell, core, jobs, sudo }) {
  const kind = installKind({ packaged: app.isPackaged });
  const dir = path.join(app.getPath('userData'), 'app-update');
  let found = null;
  let stop = null;
  let installing = false;
  void fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); // the last update's download

  ipcMain.handle('app-version', () => app.getVersion());
  ipcMain.handle('app-update-check', async () => {
    const r = await check(core, { version: app.getVersion(), kind });
    if (!installing) found = r.state === 'newer' ? r.release : null;
    return r;
  });
  /** Why Install can't run now, or null. */
  const blocked = () => {
    if (kind === 'source') return 'Started from source: update with git';
    const job = jobs.current();
    return job ? `Wait until ${job}` : null;
  };
  ipcMain.handle('app-update-blocked', blocked);
  ipcMain.handle('app-update-page', () => shell.openExternal(PAGE));
  ipcMain.handle('app-update-cancel', () => stop?.abort());
  ipcMain.handle('app-update-install', async (e) => {
    if (installing) throw new Error('The update is already running.');
    const why = blocked();
    if (why) throw new Error(why + '.');
    if (!found?.file) throw new Error('This release has no file for your kind of install. Open the release page instead.');
    installing = true;
    stop = new AbortController();
    const say = (s) => !e.sender.isDestroyed() && e.sender.send('app-update-event', s);
    try {
      const file = await download(found.file, dir, (pct) => say({ step: 'download', pct }), stop.signal);
      stop = null;
      const late = blocked(); // something may have started meanwhile
      if (late) throw new Error(late + ', then press Install again.');
      say({ step: 'install' });
      const { spawn } = require('node:child_process');
      if (kind === 'deb') {
        const pw = await sudo.getPassword(e.sender, `Install RavenOS ${found.version}`, 'installed');
        await installDeb(sudo.spawnRoot, pw, file);
        app.relaunch({ args: [] });
      } else if (kind === 'appimage') {
        await replaceAppImage(file, process.env.APPIMAGE);
        app.releaseSingleInstanceLock();
        const env = { ...process.env };
        for (const k of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete env[k];
        spawn(process.env.APPIMAGE, [], { detached: true, stdio: 'ignore', env }).unref();
      } else {
        // the setup waits until the app is closed, installs over the old version and starts it again
        spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      }
      setTimeout(() => app.quit(), 300);
    } catch (err) {
      installing = false;
      stop = null;
      throw err;
    }
  });
}

module.exports = { init, check, download, installKind, feed, replaceAppImage };
