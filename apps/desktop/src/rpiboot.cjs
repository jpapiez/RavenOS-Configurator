// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Step 6 · eMMC (docs/design-emmc.md, Q395/Q398/Q399): opens a Compute Module's eMMC as a USB drive with Raspberry Pi's
// rpiboot + its mass-storage-gadget64 files. Then the eMMC is written like any other drive (image.cjs).
//   Linux (Q399 = 1): our CI build of raspberrypi/usbboot (Apache-2.0) in lib/rpiboot/, run as root through our password box.
//   Windows (Q398 = 1): Raspberry Pi's official rpiboot_setup.exe (tool + USB driver), downloaded and started once (one admin prompt).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const core = require('../lib/core.cjs');
const { run, spawnRoot } = require('./image-tools.cjs');
const { getPassword, closeBox } = require('./sudo.cjs');

const WINDOWS = process.platform === 'win32';
const LIB = path.join(__dirname, '..', 'rpiboot'); // scripts/build-rpiboot.sh (Linux only)
const SETUP_RELEASES = 'https://api.github.com/repos/raspberrypi/usbboot/releases?per_page=20';

/** One eMMC job at a time: { cancelled, child, done }. */
let job = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const psq = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });

// ---- the tool -------------------------------------------------------------------------

/** Linux: the bundled binary for this computer + the gadget files, or null when this build has none. */
function linuxTool() {
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : null;
  if (!arch) return null;
  const exe = path.join(LIB, `linux-${arch}`, 'rpiboot');
  const gadget = path.join(LIB, 'mass-storage-gadget64');
  return fs.existsSync(exe) && fs.existsSync(path.join(gadget, 'boot.img')) ? { exe, gadget, cwd: path.dirname(exe) } : null;
}

/** Windows: where rpiboot_setup.exe installed it (its registry key, else the default folder), or null. */
async function windowsTool() {
  const dirs = [];
  const reg = await ps(`(Get-ItemProperty -Path 'HKCU:\\Software\\Raspberry Pi' -ErrorAction SilentlyContinue).'(default)'`).catch(() => '');
  if (reg.trim()) dirs.push(reg.trim());
  for (const v of ['ProgramFiles(x86)', 'ProgramFiles']) if (process.env[v]) dirs.push(path.join(process.env[v], 'Raspberry Pi'));
  for (const d of dirs) {
    const exe = path.join(d, 'rpiboot.exe');
    const gadget = path.join(d, 'mass-storage-gadget64');
    if (fs.existsSync(exe) && fs.existsSync(path.join(gadget, 'boot.img'))) return { exe, gadget, cwd: d };
  }
  return null;
}

/** Windows: downloads the newest official rpiboot_setup.exe and runs it silently with admin rights (one prompt). */
async function installWindows(cacheDir) {
  const res = await fetch(SETUP_RELEASES, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Raspberry Pi’s download list didn’t answer (${res.status}).`);
  const asset = (await res.json()).flatMap((r) => (r.draft || r.prerelease ? [] : r.assets)).find((a) => a.name === 'rpiboot_setup.exe');
  if (!asset || !/^https:\/\/github\.com\/raspberrypi\/usbboot\/releases\/download\//.test(asset.browser_download_url)) throw new Error('Raspberry Pi’s rpiboot installer wasn’t found.');
  const file = path.join(cacheDir, 'rpiboot_setup.exe');
  const bin = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(300000) });
  if (!bin.ok) throw new Error(`Downloading the rpiboot installer failed (${bin.status}).`);
  await fs.promises.mkdir(cacheDir, { recursive: true });
  await fs.promises.writeFile(file, Buffer.from(await bin.arrayBuffer()));
  // The installer asks for admin itself (RequestExecutionLevel admin); /S = no wizard pages. Cancelled prompt → exit 5.
  const code = await ps(`try { $p = Start-Process -FilePath ${psq(file)} -ArgumentList '/S' -Verb RunAs -Wait -PassThru; $p.ExitCode } catch { 5 }`).catch(() => '5');
  await fs.promises.rm(file, { force: true });
  if (code.trim() !== '0') throw Object.assign(new Error('The installer was cancelled.'), { stage: 'nodriver' });
}

// ---- the module in USB boot mode ------------------------------------------------------

/** 'cm4' | 'cm5' when a module in USB boot mode is plugged in, else null. */
async function findModule() {
  if (WINDOWS) {
    const ids = await ps(`Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match 'VID_0A5C&PID_271[12]' } | ForEach-Object { $_.InstanceId }`).catch(() => '');
    for (const id of ids.split(/\r?\n/)) if (core.moduleFromPnpId(id)) return core.moduleFromPnpId(id);
    return null;
  }
  const base = '/sys/bus/usb/devices';
  for (const d of await fs.promises.readdir(base).catch(() => [])) {
    const read = (n) => fs.promises.readFile(path.join(base, d, n), 'utf-8').catch(() => '');
    const m = core.moduleFromUsbId(await read('idVendor'), await read('idProduct'));
    if (m) return m;
  }
  return null;
}

// ---- the whole job ----------------------------------------------------------------------

/**
 * Tool ready → wait for the module → rpiboot → wait for its RPi-MSD drive. Sends core EmmcStatus events on 'emmc-event';
 * resolves { module, device } when the eMMC is a drive. Throws with a plain message (err.stage = the EmmcStage).
 */
async function openEmmc(sender, listDrives, cacheDir) {
  const send = (s) => !sender.isDestroyed() && sender.send('emmc-event', s);
  const fail = (stage, error) => Object.assign(new Error(error ?? core.emmcMessage({ stage })), { stage });
  const stop = () => {
    if (job?.cancelled) throw fail('failed', 'Stopped.');
  };

  send({ stage: 'starting' });
  let tool = WINDOWS ? await windowsTool() : process.platform === 'linux' ? linuxTool() : null;
  if (!tool && WINDOWS) {
    send({ stage: 'installing' });
    try {
      await installWindows(cacheDir);
    } catch (e) {
      throw fail('nodriver', `${core.emmcMessage({ stage: 'nodriver' })} (${e.message})`);
    }
    tool = await windowsTool();
    if (!tool) throw fail('nodriver');
  }
  if (!tool) throw fail('failed', process.platform === 'linux' ? 'this copy of the app has no rpiboot built in (scripts/build-rpiboot.sh)' : 'writing an eMMC works on Linux and Windows');
  stop();

  // The eMMC may already be open (rpiboot ran before, module still on).
  const already = core.driveRows(await listDrives(), 'emmc', 'standard')[0];
  if (already) {
    send({ stage: 'ready', device: already.drive.device });
    return { module: null, device: already.drive.device };
  }

  send({ stage: 'waiting' });
  const t0 = Date.now();
  let module = null;
  let slow = false;
  while (!(module = await findModule())) {
    stop();
    if (!slow && Date.now() - t0 > core.EMMC_NO_MODULE_SECS * 1000) {
      slow = true;
      send({ stage: 'slow' });
    }
    await sleep(1000);
  }
  send({ stage: 'found', module });

  const args = ['-d', tool.gadget];
  let child;
  if (WINDOWS) child = spawn(tool.exe, args, { cwd: tool.cwd, windowsHide: true });
  else {
    const pw = await getPassword(sender, 'Opening the module’s eMMC needs admin rights (USB access).', 'opened', () => !!job?.cancelled).catch((e) => {
      throw fail('failed', e.message);
    });
    stop();
    child = spawnRoot(pw, tool.exe, args, { cwd: tool.cwd });
  }
  job.child = child;
  const tail = [];
  const onData = (d) => {
    for (const line of d.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      tail.push(line);
      if (tail.length > 6) tail.shift();
      send({ stage: 'opening', module, line });
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const code = await new Promise((resolve) => {
    child.on('error', (e) => (tail.push(e.message), resolve(-1)));
    child.on('exit', (c) => resolve(c));
  });
  job.child = null;
  stop();
  if (code !== 0) throw fail('failed', tail.slice(-3).join(' · ') || `rpiboot stopped (${code})`);

  const t1 = Date.now();
  while (Date.now() - t1 < core.EMMC_NO_DRIVE_SECS * 1000) {
    stop();
    const row = core.driveRows(await listDrives(), 'emmc', 'standard')[0];
    if (row) {
      send({ stage: 'ready', module, device: row.drive.device });
      return { module, device: row.drive.device };
    }
    await sleep(1000);
  }
  throw fail('nodrive');
}

function register(ipcMain, listDrives, cacheDirOf) {
  ipcMain.handle('emmc-open', async (e) => {
    // Try again = cancel + open at once: let the cancelled job wind down first (its 1 s poll).
    if (job?.cancelled) await job.done.catch(() => {});
    if (job) throw new Error('failed|The eMMC is already being opened.');
    const me = { cancelled: false, child: null, done: null };
    job = me;
    me.done = openEmmc(e.sender, listDrives, cacheDirOf());
    try {
      return await me.done;
    } catch (err) {
      // stage travels in the message (Electron only passes the message to the page)
      throw new Error(`${err.stage ?? 'failed'}|${err.message}`);
    } finally {
      if (job === me) job = null;
    }
  });
  ipcMain.handle('emmc-cancel', (e) => {
    if (!job) return false;
    job.cancelled = true;
    closeBox(e.sender);
    job.child?.kill('SIGTERM');
    return true;
  });
}

module.exports = { register, findModule, linuxTool };
