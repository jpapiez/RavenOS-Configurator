// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "Printer files only" backup: walking printer_data and the checked copy (no Electron here, so tests can load it).
const fs = require('node:fs');
const path = require('node:path');

/** Every file under dir: { rel, size, link? }. Throws EACCES when the Pi's home folder isn't readable as this user. */
async function walk(root) {
  const out = [];
  async function go(rel) {
    for (const ent of await fs.promises.readdir(path.join(root, rel), { withFileTypes: true })) {
      const r = path.join(rel, ent.name);
      const abs = path.join(root, r);
      if (ent.isSymbolicLink()) out.push({ rel: r, size: 0, link: await fs.promises.readlink(abs) });
      else if (ent.isDirectory()) await go(r);
      else if (ent.isFile()) out.push({ rel: r, size: (await fs.promises.stat(abs)).size });
    }
  }
  await go('');
  return out;
}

/**
 * Copies `list` (from walk) from printer_data `pd` to `to`, then checks every file is there with the same size.
 * Each folder in `subs` is made first, so an empty one (a printer that never had G-code files) is kept and checked too.
 */
async function copyChecked(pd, to, subs, list, send, cancelled) {
  for (const s of subs) await fs.promises.mkdir(path.join(to, s), { recursive: true });
  const total = list.reduce((a, x) => a + x.size, 0);
  let done = 0;
  for (const x of list) {
    if (cancelled()) throw new Error('Backup cancelled.');
    const target = path.join(to, x.rel);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    if (x.link !== undefined) await fs.promises.symlink(x.link, target).catch((e) => (e.code === 'EEXIST' ? null : Promise.reject(e)));
    else await fs.promises.copyFile(path.join(pd, x.rel), target);
    done += x.size;
    send({ phase: 'files', done, total, file: x.rel });
  }
  // Check: every file there with the same size (PROCESS.md backup draft, point 4)
  const check = new Map((await Promise.all(subs.map(async (s) => (await walk(path.join(to, s))).map((y) => [path.join(s, y.rel), y.size])))).flat());
  const bad = list.find((x) => !check.has(x.rel) || check.get(x.rel) !== x.size);
  if (bad) throw new Error(`The backup check failed at ${bad.rel}. Try again.`);
}

/**
 * Where a drive keeps its printer files, from the mount points of its Linux partitions.
 * Normal drive: <system>/home/<user>/printer_data. A/B drive (RavenOS): the data partition's own /printer_data; on the
 * two system partitions ~/printer_data is only the empty folder it gets mounted on (2026-12-12: "Saved 0 files").
 * A printer_data counts only when one of `subs` (config, gcodes, database) is in it.
 */
function findPrinterData(mounts, subs) {
  const has = (pd) => subs.some((s) => fs.existsSync(path.join(pd, s)));
  const users = new Map(); // uid → user name, from the system partitions' /etc/passwd
  const homes = [];
  for (const mp of mounts) {
    let passwd = '';
    try {
      passwd = fs.readFileSync(path.join(mp, 'etc', 'passwd'), 'utf-8');
    } catch {}
    for (const l of passwd.split('\n')) {
      const f = l.split(':');
      if (f.length > 5 && f[5].startsWith('/home/')) users.set(Number(f[2]), f[0]);
    }
  }
  const found = [];
  for (const mp of mounts) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(mp, 'home'));
    } catch {}
    for (const u of names) {
      homes.push(u);
      const pd = path.join(mp, 'home', u, 'printer_data');
      if (has(pd)) found.push({ user: u, pd });
    }
  }
  for (const mp of mounts) {
    const pd = path.join(mp, 'printer_data');
    if (!has(pd)) continue;
    let uid;
    try {
      uid = fs.statSync(pd).uid;
    } catch {}
    found.push({ user: users.get(uid) ?? homes[0] ?? 'printer', pd });
  }
  // two printer_data folders for the same user name each get their own backup folder
  const seen = new Map();
  for (const f of found) {
    const n = (seen.get(f.user) ?? 0) + 1;
    seen.set(f.user, n);
    if (n > 1) f.user = `${f.user}-${n}`;
  }
  return found;
}

module.exports = { walk, copyChecked, findPrinterData };
