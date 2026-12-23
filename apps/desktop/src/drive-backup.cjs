// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q12/Q13 (user, 2026-12-06): the Backup button in the Erase dialog. Two kinds:
//   image  the whole drive as a compressed image file (~/Raven 3D Tech Backups/drives/<drive> <date>.img.gz)
//   files  printer files only: printer_data/config, gcodes (G-code files) and database (print history + Mainsail
//          settings) → ~/Raven 3D Tech Backups/<old printer name> <date>/
// Linux first (Q7b). Nothing is erased here; the dialog's Erase button stays a separate step.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { run, spawnRoot } = require('./image-tools.cjs');
const { getPassword, closeBox } = require('./sudo.cjs');
const { walk, copyChecked, findPrinterData } = require('./backup-copy.cjs');

const SUBS = ['config', 'gcodes', 'database'];
const backupsDir = () => path.join(os.homedir(), 'Raven 3D Tech Backups');
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
};
const safeName = (s) => String(s).replace(/[^\w .-]+/g, '_').trim().slice(0, 60) || 'drive';
const MIN_FREE = 2e9;

/** The running backup: its child processes and cancel flag. */
let current = null;

function freeBytes(dir) {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}

/** The whole drive → <name> <date>.img.gz. dd as root (password from our own box), gzip on this side. */
async function backupImage(drive, send) {
  const dir = path.join(backupsDir(), 'drives');
  await fs.promises.mkdir(dir, { recursive: true });
  if (freeBytes(dir) < MIN_FREE) throw new Error('This computer has less than 2 GB free, so there is no room for the backup.');
  const final = path.join(dir, `${safeName(drive.name)} ${stamp()}.img.gz`);
  const partial = `${final}.partial`;
  send({ phase: 'password', detail: 'Type this computer’s admin password in the box' });
  const pw = await getPassword(current.sender, `Backing up ${drive.name} (${drive.device}) needs this computer’s admin password.`, 'backed up', () => current.cancelled);
  const p = spawnRoot(pw, '/bin/sh', ['-c', 'exec dd if="$1" bs=4M status=progress', 'r3dtech-backup', drive.device]);
  current.children.add(p);
  const gz = zlib.createGzip({ level: 1 });
  const out = fs.createWriteStream(partial, { mode: 0o600 });
  const t0 = Date.now();
  let read = 0;
  let err = '';
  let buf = '';
  p.stderr.on('data', (d) => {
    buf += d.toString();
    const lines = buf.split(/[\r\n]/);
    buf = lines.pop();
    for (const line of lines) {
      const m = /^(\d+) bytes/.exec(line);
      if (m) {
        read = Number(m[1]);
        send({ phase: 'image', done: read, total: drive.size, bytesPerSec: read / Math.max(0.1, (Date.now() - t0) / 1000) });
      } else if (line.trim() && !/records (in|out)$/.test(line)) err += line + '\n';
    }
  });
  p.stdout.pipe(gz).pipe(out);
  const exited = new Promise((resolve, reject) => {
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('sudo is missing on this computer, so the drive can’t be read.') : e));
    p.on('close', (code) => resolve(code));
  });
  const written = new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    gz.on('error', reject);
  });
  try {
    const [code] = await Promise.all([exited, written]);
    const m = /^(\d+) bytes/m.exec(buf);
    if (m) read = Number(m[1]);
    if (current.cancelled) throw new Error('Backup cancelled.');
    if (code !== 0) throw new Error(err.trim().split('\n').slice(-3).join('\n') || `Reading the drive stopped (${code}).`);
    if (read !== drive.size) throw new Error(`Only ${read} of ${drive.size} bytes could be read, so the backup is incomplete.`);
    await fs.promises.rename(partial, final);
    const size = (await fs.promises.stat(final)).size;
    return { kind: 'image', path: final, bytes: size, read, secs: Math.round((Date.now() - t0) / 1000) };
  } catch (e) {
    p.stdout.destroy(); // dd stops on the broken pipe
    p.kill('SIGTERM');
    out.destroy();
    await fs.promises.rm(partial, { force: true });
    throw e.code === 'ENOSPC' ? new Error('This computer ran out of room during the backup. Nothing was saved; free some space and try again.') : current?.cancelled ? new Error('Backup cancelled.') : e;
  }
}

/** Mount the drive's Linux partitions read-only (udisks, no password), find printer_data, copy the three folders. */
async function backupFiles(drive, send) {
  send({ phase: 'mount', detail: 'Opening the drive' });
  const tree = JSON.parse(await run('lsblk', ['-J', '-o', 'PATH,FSTYPE,MOUNTPOINTS', drive.device]));
  const flat = (d) => [d, ...(d.children || []).flatMap(flat)];
  const parts = (tree.blockdevices || []).flatMap(flat).filter((d) => d.fstype === 'ext4');
  if (!parts.length) throw new Error('There is no Pi system on this drive, so there are no printer files to copy.');
  const mountedByUs = [];
  try {
    const mounts = [];
    let hostname = '';
    for (const part of parts) {
      let mp = (part.mountpoints || []).find(Boolean);
      if (!mp) {
        const msg = await run('udisksctl', ['mount', '-b', part.path, '-o', 'ro', '--no-user-interaction']);
        mp = /at (.+?)\.?\s*$/.exec(msg.trim())?.[1];
        if (!mp) continue;
        mountedByUs.push(part.path);
      }
      hostname ||= (await fs.promises.readFile(path.join(mp, 'etc', 'hostname'), 'utf-8').catch(() => '')).trim();
      mounts.push(mp);
    }
    const found = findPrinterData(mounts, SUBS);
    if (!found.length) throw new Error('This drive has a Pi system but no printer files on it yet. A freshly written drive only gets them on its first start in the Pi.');

    const dest = path.join(backupsDir(), `${safeName(hostname || 'old printer')} ${stamp()}`);
    await fs.promises.mkdir(dest, { recursive: true });
    if (freeBytes(dest) < MIN_FREE) throw new Error('This computer has less than 2 GB free, so there is no room for the backup.');
    const t0 = Date.now();
    const summary = { drive: drive.name, device: drive.device, hostname, savedAt: new Date().toISOString(), printers: [] };
    let filesTotal = 0;
    let bytesTotal = 0;
    for (const f of found) {
      const to = found.length > 1 ? path.join(dest, f.user) : dest;
      let list = [];
      let viaAdmin = false;
      const subs = SUBS.filter((s) => fs.existsSync(path.join(f.pd, s)));
      try {
        for (const s of subs) list.push(...(await walk(path.join(f.pd, s))).map((x) => ({ ...x, rel: path.join(s, x.rel) })));
      } catch (e) {
        if (e.code !== 'EACCES') throw e;
        viaAdmin = true;
      }
      if (viaAdmin) {
        // The Pi's home folder belongs to another user number: read it as admin (one password prompt).
        send({ phase: 'password', detail: 'Type this computer’s admin password in the box' });
        const pw = await getPassword(current.sender, 'Reading the printer files on this drive needs this computer’s admin password.', 'backed up', () => current.cancelled);
        await fs.promises.mkdir(to, { recursive: true });
        await new Promise((resolve, reject) => {
          const src = spawnRoot(pw, 'tar', ['-C', f.pd, '-cf', '-', ...subs]);
          const dst = spawn('tar', ['-C', to, '-xf', '-', '--no-same-owner', '--no-same-permissions'], { stdio: ['pipe', 'ignore', 'pipe'] });
          current.children.add(src);
          current.children.add(dst);
          let got = 0;
          src.stdout.on('data', (d) => {
            got += d.length;
            send({ phase: 'files', done: got, total: 0 });
          });
          src.stdout.pipe(dst.stdin);
          let err = '';
          src.stderr.on('data', (d) => (err += d));
          dst.stderr.on('data', (d) => (err += d));
          let srcCode = null;
          src.on('close', (c) => (srcCode = c));
          dst.on('close', (c) => {
            if (current.cancelled) return reject(new Error('Backup cancelled.'));
            if (srcCode !== 0 || c !== 0) return reject(new Error(err.trim().split('\n').slice(-3).join('\n') || 'Copying the printer files failed.'));
            resolve();
          });
        });
        list = [];
        for (const s of subs) list.push(...(await walk(path.join(to, s))).map((x) => ({ ...x, rel: path.join(s, x.rel) })));
      } else await copyChecked(f.pd, to, subs, list, send, () => current.cancelled);
      const bytes = list.reduce((a, x) => a + x.size, 0);
      const count = (s) => list.filter((x) => x.rel.startsWith(s + path.sep)).length;
      summary.printers.push({ user: f.user, files: list.length, bytes, config: count('config'), gcodes: count('gcodes'), database: count('database') });
      filesTotal += list.length;
      bytesTotal += bytes;
    }
    await fs.promises.writeFile(path.join(dest, 'backup.json'), JSON.stringify(summary, null, 2) + '\n');
    return { kind: 'files', path: dest, bytes: bytesTotal, files: filesTotal, hostname, printers: summary.printers, secs: Math.round((Date.now() - t0) / 1000) };
  } finally {
    for (const dev of mountedByUs) await run('udisksctl', ['unmount', '-b', dev, '--no-user-interaction']).catch(() => {});
  }
}

/** listDrives: image.cjs's drive list, so the device is checked against what's plugged in right now. */
function register(ipcMain, listDrives, isBusy, LINUX_DEV) {
  ipcMain.handle('img-backup', async (e, device, kind) => {
    if (process.platform !== 'linux') throw new Error('Backups work on Linux for now.');
    if (current || isBusy()) throw new Error('Something is already running.');
    if (kind !== 'image' && kind !== 'files') throw new Error('Bad backup.');
    if (typeof device !== 'string' || !LINUX_DEV.test(device)) throw new Error('Bad drive.');
    const drive = (await listDrives()).find((d) => d.device === device && !d.system);
    if (!drive) throw new Error('The drive is gone. Plug it back in and try again.');
    const send = (ev) => !e.sender.isDestroyed() && e.sender.send('img-backup-event', ev);
    current = { children: new Set(), cancelled: false, sender: e.sender };
    try {
      return kind === 'image' ? await backupImage(drive, send) : await backupFiles(drive, send);
    } finally {
      current = null;
    }
  });
  ipcMain.handle('img-backup-show', (_e, p) => {
    const root = backupsDir() + path.sep;
    if (typeof p !== 'string' || !path.resolve(p).startsWith(root)) throw new Error('Bad path.');
    require('electron').shell.showItemInFolder(path.resolve(p));
  });
  ipcMain.handle('img-backup-cancel', (e) => {
    if (!current) return false;
    current.cancelled = true;
    closeBox(e.sender);
    for (const c of current.children) c.kill('SIGTERM');
    return true;
  });
}

module.exports = { register };
