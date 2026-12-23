// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Build & write file work without Electron (testable with plain node): unpack, boot offset, mtools settings, the
// root write + read-back (sudo, password from our own box). image.cjs wires these to the page.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { withFat32 } = require('./fat32.cjs');
const core = require('../lib/core.cjs');

/** The running build's child processes and cancel flag (set by image.cjs). */
const state = { current: null };

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error((stderr || err.message).toString().trim()), { code: err.code }));
      else resolve(stdout.toString());
    });
  });
}

function track(child) {
  state.current?.children.add(child);
  child.on('exit', () => state.current?.children.delete(child));
  return child;
}

/** Unpacks the .xz with the xz program when this computer has it (5× faster), else with the built-in one (Windows). */
async function unpack(file, work, send) {
  const xz = process.platform !== 'win32' && (await run('xz', ['--version']).then(() => true, () => false));
  return xz ? unpackXz(file, work, send) : unpackBuiltIn(file, work, send);
}

function unpackBuiltIn(file, work, send) {
  return new Promise((resolve, reject) => {
    const total = fs.statSync(file).size;
    const t0 = Date.now();
    const w = new Worker(path.join(__dirname, 'unxz-worker.cjs'), { workerData: { file, work } });
    const job = { kill: () => w.terminate() }; // Cancel stops it like a program
    state.current?.children.add(job);
    let ok = false;
    w.on('message', (m) => {
      if (m.ok) ok = true;
      else send({ type: 'progress', task: 'unpack', done: m.done, total, bytesPerSec: m.done / ((Date.now() - t0) / 1000) });
    });
    w.on('error', reject);
    w.on('exit', () => {
      state.current?.children.delete(job);
      if (ok) resolve();
      else reject(new Error(state.current?.cancelled ? 'Cancelled.' : 'The image could not be unpacked.'));
    });
  });
}

/** xz -dc file > work, with progress by compressed bytes read. */
function unpackXz(file, work, send) {
  return new Promise((resolve, reject) => {
    const total = fs.statSync(file).size;
    const xz = track(spawn('xz', ['-dc', '-T0'], { stdio: ['pipe', 'pipe', 'pipe'] }));
    const input = fs.createReadStream(file, { highWaterMark: 4 << 20 });
    const out = fs.createWriteStream(work, { mode: 0o600 });
    let done = 0;
    let last = 0;
    let t0 = Date.now();
    let err = '';
    input.on('data', (c) => {
      done += c.length;
      if (Date.now() - last > 400) {
        send({ type: 'progress', task: 'unpack', done, total, bytesPerSec: done / ((Date.now() - t0) / 1000) });
        last = Date.now();
      }
    });
    input.pipe(xz.stdin);
    xz.stdout.pipe(out);
    xz.stderr.on('data', (d) => (err += d));
    xz.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('xz is missing on this computer (sudo apt install xz-utils).') : e));
    // Done only when xz exited cleanly AND the working copy is fully on disk.
    let left = 2;
    const one = () => --left === 0 && resolve();
    out.on('finish', one);
    out.on('error', reject);
    xz.on('exit', (code) => {
      if (code !== 0) reject(new Error(state.current?.cancelled ? 'Cancelled.' : err.trim() || `xz stopped (${code}).`));
      else one();
    });
  });
}

/** Byte offset of the first (FAT boot) partition, from the MBR. */
async function bootOffset(work) {
  const fd = await fs.promises.open(work, 'r');
  try {
    const b = Buffer.alloc(512);
    await fd.read(b, 0, 512, 0);
    if (b[510] !== 0x55 || b[511] !== 0xaa) throw new Error('The image has no partition table.');
    const type = b[446 + 4];
    if (![0x0b, 0x0c, 0x0e, 0x06].includes(type)) throw new Error(`The first partition isn't FAT (type 0x${type.toString(16)}).`);
    return b.readUInt32LE(446 + 8) * 512;
  } finally {
    await fd.close();
  }
}

/** Settings into the FAT boot partition: no root, no mounting (bench method, 2026-12-04). Returns what it wrote (Q302 check). */
async function writeBootFiles(work, files, uasId) {
  const wrote = {};
  await withFat32(work, await bootOffset(work), async (fat) => {
    const text = async (name) => (await fat.read(name)).toString('utf-8');
    const put = async (name, content) => {
      await fat.write(name, content);
      wrote[name] = content;
    };
    await put('user-data', files['user-data']);
    await put('network-config', files['network-config']);
    if (files.configTxt.length) await put('config.txt', core.patchConfigTxt(await text('config.txt'), files.configTxt));
    if (uasId) await put('cmdline.txt', core.patchCmdline(await text('cmdline.txt'), uasId));
    if (files.pairing) await put('r3dtech-pairing.json', files.pairing);
  });
  return wrote;
}

/** Byte offset of primary partition n (1–4), from the MBR. */
async function partOffset(work, n) {
  const fd = await fs.promises.open(work, 'r');
  try {
    const b = Buffer.alloc(512);
    await fd.read(b, 0, 512, 0);
    if (b[510] !== 0x55 || b[511] !== 0xaa) throw new Error('The image has no partition table.');
    return b.readUInt32LE(446 + 16 * (n - 1) + 8) * 512;
  } finally {
    await fd.close();
  }
}

/**
 * Q302: the finished image's boot files, checked before the drive is touched. The read-back after writing only proves
 * the drive matches the image, so a broken file in the image itself would pass it (2026-12-11: cmdline.txt = 112 zero
 * bytes twice, the Pi then can't find its system). Every file must be there, not empty, not zeros, and the ones we wrote
 * must be byte for byte what we meant. `ab` = boot A is partition 2.
 */
async function checkBootFiles(work, want, ab) {
  const bad = [];
  await withFat32(work, ab ? await partOffset(work, 2) : await bootOffset(work), async (fat) => {
    for (const name of new Set(['cmdline.txt', 'config.txt', ...Object.keys(want)])) {
      const got = await fat.read(name).catch(() => null);
      if (!got || !got.length || got.every((b) => b === 0)) bad.push(`${name} (${!got ? 'missing' : got.length ? 'only zeros' : 'empty'})`);
      else if (want[name] != null && !got.equals(Buffer.from(want[name]))) bad.push(`${name} (not what was written)`);
      else if (name === 'cmdline.txt' && !/(^|\s)root=\S/.test(got.toString('utf-8'))) bad.push('cmdline.txt (no system partition named)');
    }
  });
  if (bad.length) throw new Error(`The image came out wrong, so nothing was written to the drive: ${bad.join(', ')}. Press Try again. If it happens again, tell us.`);
}

/** A whole folder into the boot partition under its own name (option B: r3dtech/). */
async function putBootDir(work, dir) {
  await withFat32(work, await bootOffset(work), (fat) => fat.putDir(dir, path.basename(dir)));
}

/** Runs cmd as root with a password already checked by sudo.cjs (sudo -S reads it from stdin; the command gets an empty stdin). */
function spawnRoot(pw, cmd, args, opts = {}) {
  const p = spawn('sudo', ['-S', '-k', '-p', '', '--', cmd, ...args], { ...opts, stdio: ['pipe', ...(opts.stdio ? opts.stdio.slice(1) : ['pipe', 'pipe'])] });
  p.stdin.on('error', () => {});
  p.stdin.end(pw + '\n');
  return p;
}

/** Linux: the id of the USB adapter a drive sits in when it's one that loses the drive in fast USB mode, else null. */
async function uasTrouble(device) {
  let dir = await fs.promises.realpath(`/sys/class/block/${path.basename(device)}/device`).catch(() => '/');
  for (; dir !== '/'; dir = path.dirname(dir)) {
    if (!fs.existsSync(path.join(dir, 'idVendor'))) continue;
    const read = async (n) => (await fs.promises.readFile(path.join(dir, n), 'utf-8')).trim();
    const id = `${await read('idVendor')}:${await read('idProduct')}`;
    return core.UAS_TROUBLE.includes(id) ? id : null;
  }
  return null;
}

/**
 * Runs as root. $1 image, $2 device, $3 bytes. Marker lines tell the app which phase it is in.
 * The read-back empties the drive's cache first and then reads normally, so the data comes from the drive itself.
 * Not iflag=direct: Ubuntu 26.04's dd (uutils) can't do that on USB and SATA drives ("Invalid input", nothing read;
 * 2026-12-19). A dd that fails there is reported, not counted as a wrong drive.
 */
const WRITE_SCRIPT = [
  'set -e',
  'exec 9<"$2"',
  'flock -x 9',
  'echo R3D:write',
  'dd if="$1" of="$2" bs=4M conv=fsync oflag=direct status=progress',
  'sync',
  'blockdev --flushbufs "$2"',
  'echo R3D:readback',
  '{ dd if="$2" bs=4M iflag=count_bytes count="$3" status=progress || echo R3D:readfailed >&2; } | sha256sum',
  'blockdev --flushbufs "$2" || true',
  'if udisksctl power-off -b "$2" --no-user-interaction >/dev/null 2>&1; then echo R3D:off; else echo R3D:on; fi',
].join('\n');

/**
 * Linux: one root call writes, syncs, reads the drive back and powers it off. `pw` = the admin password from our own box (sudo.cjs).
 * Q299: like a USB stick made from an ISO, the drive is never mounted and is already ejected at the end. The script holds
 * a lock on the whole drive (udev then leaves it alone, so the desktop can't mount the new partitions) and powers it off
 * before letting go. A reader that can't power off (e.g. a built-in SD slot) is handled by ejectLinux() afterwards.
 */
function writeLinux(work, device, size, expected, send, pw) {
  return new Promise((resolve, reject) => {
    const p = track(spawnRoot(pw, '/bin/sh', ['-c', WRITE_SCRIPT, 'r3dtech-write', work, device, String(size)]));
    let phase = 'write';
    let out = '';
    let err = '';
    let t0 = Date.now();
    let started = false; // true once root runs the script (the password was accepted)
    let poweredOff = false;
    let readFailed = false;
    const onLine = (line) => {
      if (line === 'R3D:off' || line === 'R3D:on') {
        poweredOff = line === 'R3D:off';
        return;
      }
      if (line === 'R3D:readfailed') {
        readFailed = true;
        return;
      }
      if (line === 'R3D:write' || line === 'R3D:readback') {
        started = true;
        if (line === 'R3D:write') {
          // Password accepted: copying starts now (the bar appears with the first dd progress line).
          send({ type: 'start', task: 'write', detail: `Copying the image to ${device}` });
          send({ type: 'progress', task: 'write', done: 0, total: size, bytesPerSec: 0 });
          t0 = Date.now();
        }
        if (line === 'R3D:readback') {
          send({ type: 'done', task: 'write', detail: 'Copied and flushed to the drive', secs: Math.round((Date.now() - t0) / 1000) });
          send({ type: 'start', task: 'readback', detail: 'Reading the drive back to compare it with the image' });
          send({ type: 'progress', task: 'readback', done: 0, total: size, bytesPerSec: 0 });
          t0 = Date.now();
        }
        phase = line.slice(4);
        return;
      }
      const m = /^(\d+) bytes/.exec(line);
      if (m) {
        const done = Number(m[1]);
        send({ type: 'progress', task: phase, done, total: size, bytesPerSec: done / Math.max(0.1, (Date.now() - t0) / 1000) });
      } else if (/^[0-9a-f]{64}\b/.test(line)) out = line.slice(0, 64);
      else if (line.trim()) err += line + '\n';
    };
    const split = (s) => {
      let buf = '';
      s.on('data', (d) => {
        buf += d.toString();
        const parts = buf.split(/[\r\n]/);
        buf = parts.pop();
        parts.forEach(onLine);
      });
      s.on('end', () => buf && onLine(buf));
    };
    split(p.stdout);
    split(p.stderr);
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('sudo is missing on this computer, so the app can’t write the drive.') : e));
    p.on('exit', (code) => {
      if (state.current?.cancelled) return reject(new Error('Cancelled.'));
      if (!started) return reject(new Error(err.trim() || 'The admin password stopped working, so nothing was written. Press Try again.'));
      if (code !== 0) return reject(new Error(err.trim().split('\n').slice(-3).join('\n') || `Writing stopped (${code}).`));
      if (readFailed) return reject(new Error(`The drive was written but couldn’t be read back, so it isn’t checked: ${err.trim().split('\n').pop() || 'unknown reason'}. Unplug it, plug it in again and press Try again.`));
      if (out !== expected) return reject(new Error('Read-back check failed: the drive doesn’t hold what was written. Try another card or reader.'));
      send({ type: 'done', task: 'readback', detail: 'The drive matches the image', secs: Math.round((Date.now() - t0) / 1000) });
      resolve({ poweredOff });
    });
  });
}


/** Every partition of the drive that is mounted right now. */
async function mountedParts(device) {
  const out = JSON.parse(await run('lsblk', ['-J', '-o', 'PATH,MOUNTPOINTS', device]));
  const walk = (d) => [d, ...(d.children || []).flatMap(walk)];
  return (out.blockdevices || []).flatMap(walk).filter((d) => (d.mountpoints || []).some(Boolean)).map((d) => d.path);
}

/**
 * Q299 fallback when the write script couldn't power the drive off: the desktop mounts the new partitions a moment
 * after the lock is gone, so watch for ~15 s, unmount whatever appears, then try powering off again.
 * Returns 'off' (gone, safe to unplug), 'unmounted' (still there, nothing mounted: safe to unplug) or throws.
 */
async function ejectLinux(device) {
  const gone = () => !fs.existsSync(`/sys/class/block/${path.basename(device)}`);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 15 && !gone(); i++) {
    for (const p of await mountedParts(device).catch(() => [])) await run('udisksctl', ['unmount', '-b', p, '--no-user-interaction']).catch(() => {});
    await pause(1000);
  }
  if (gone()) return 'off';
  for (const p of await mountedParts(device).catch(() => [])) await run('udisksctl', ['unmount', '-b', p, '--no-user-interaction']).catch(() => {});
  await run('udisksctl', ['power-off', '-b', device, '--no-user-interaction']).catch(() => {});
  if (gone()) return 'off';
  const left = await mountedParts(device).catch(() => []);
  if (left.length) throw new Error(`Don’t unplug the drive yet: ${left.join(', ')} is still open on this computer. Eject it in your file manager, then unplug it.`);
  return 'unmounted';
}

module.exports = { state, run, track, spawnRoot, unpack, bootOffset, partOffset, writeBootFiles, checkBootFiles, putBootDir, uasTrouble, WRITE_SCRIPT, writeLinux, ejectLinux };
