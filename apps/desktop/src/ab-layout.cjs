// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// A/B upgrades (docs/design-ab-upgrades.md §2): turns the official Raspberry Pi OS image (boot + system) into
//   1 start (autoboot.txt) · 2 boot A · 3 boot B · 4 container · 5 system A
// No root, no mounting. The Pi enlarges 5 and adds 6 (system B) and 7 (data) at its first start: only it knows the drive.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../lib/core.cjs');
const { run } = require('./image-tools.cjs');

const SECTOR = 512;

async function copyRange(from, to, src, dst, bytes) {
  const buf = Buffer.alloc(8 << 20);
  for (let done = 0; done < bytes; ) {
    const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, bytes - done), src + done);
    if (!bytesRead) throw new Error('The image is shorter than its partition table says.');
    const part = buf.subarray(0, bytesRead);
    if (part.some((b) => b !== 0)) await to.write(part, 0, bytesRead, dst + done); // empty blocks stay holes
    done += bytesRead;
  }
}

/** Replaces `work` with the A/B version. Call it last, after the boot files are written. */
async function toAbLayout(work, tmp) {
  const out = path.join(tmp, 'ab.img');
  const from = await fs.promises.open(work, 'r');
  const to = await fs.promises.open(out, 'w+', 0o600);
  const newId = crypto.randomBytes(4).readUInt32LE() || 1;
  let plan;
  try {
    const mbr = Buffer.alloc(SECTOR);
    await from.read(mbr, 0, SECTOR, 0);
    plan = core.abPlan(mbr, newId);
    await to.truncate(plan.sectors * SECTOR);
    for (const { sector, data } of plan.tables) await to.write(Buffer.from(data), 0, SECTOR, sector * SECTOR);
    await copyRange(from, to, plan.oldBoot.start * SECTOR, plan.bootA.start * SECTOR, plan.oldBoot.size * SECTOR);
    await copyRange(from, to, plan.oldRoot.start * SECTOR, plan.rootA.start * SECTOR, plan.oldRoot.size * SECTOR);
    // FAT notes its own place on the drive ("hidden sectors"), in the boot sector and its copy in sector 6
    const at = Buffer.alloc(4);
    at.writeUInt32LE(plan.bootA.start);
    for (const s of [0, 6]) await to.write(at, 0, 4, (plan.bootA.start + s) * SECTOR + 28);
  } finally {
    await from.close();
    await to.close();
  }

  // TZ=UTC: mtools stamps files in local time, the Pi reads FAT times as UTC (see fat32.cjs stamp)
  const env = { ...process.env, MTOOLS_SKIP_CHECK: '1', TZ: 'UTC' };
  const tmpFile = async (name, text, use) => {
    const f = path.join(tmp, name);
    await fs.promises.writeFile(f, text, { mode: 0o600 });
    try {
      return await use(f);
    } finally {
      await fs.promises.rm(f, { force: true });
    }
  };
  const start = `${out}@@${plan.start.start * SECTOR}`;
  await run('mformat', ['-i', start, '-T', String(plan.start.size), '-h', '255', '-s', '63', '-H', String(plan.start.start), '-v', 'START', '::'], { env });
  const autoboot = core.autobootTxt(2);
  await tmpFile('autoboot.txt', autoboot, (f) => run('mcopy', ['-o', '-i', start, f, '::autoboot.txt'], { env }));

  const boot = `${out}@@${plan.bootA.start * SECTOR}`;
  const cmdline = core.abCmdline(await run('mtype', ['-i', boot, '::cmdline.txt'], { env }), plan.oldId, plan.newId);
  await tmpFile('cmdline.txt', cmdline, (f) => run('mcopy', ['-o', '-i', boot, f, '::cmdline.txt'], { env }));
  // Q302: read both back (2026-12-11: a drive came out with cmdline.txt = zeros)
  if ((await run('mtype', ['-i', start, '::autoboot.txt'], { env })) !== autoboot) throw new Error('The A/B layout could not be prepared (autoboot.txt).');
  if ((await run('mtype', ['-i', boot, '::cmdline.txt'], { env })) !== cmdline) throw new Error('The A/B layout could not be prepared (cmdline.txt).');

  // fstab sits in the ext4 system partition: debugfs changes it without root
  const root = `${out}?offset=${plan.rootA.start * SECTOR}`;
  const debugfs = async (...cmds) => {
    try {
      return await tmpFile('debugfs.cmd', `${cmds.join('\n')}\n`, (f) => run('debugfs', ['-w', '-f', f, root], { env: { ...env, PATH: `${process.env.PATH}:/usr/sbin:/sbin` } }));
    } catch (e) {
      throw e.code === 'ENOENT' ? new Error('debugfs is missing on this computer (sudo apt install e2fsprogs).') : e;
    }
  };
  const old = path.join(tmp, 'fstab.old');
  await debugfs(`dump /etc/fstab ${old}`);
  const fstab = core.abFstab(await fs.promises.readFile(old, 'utf-8'), plan.oldId, plan.newId);
  await tmpFile('fstab', fstab, (f) => debugfs('rm /etc/fstab', `write ${f} /etc/fstab`, 'set_inode_field /etc/fstab mode 0100644', 'set_inode_field /etc/fstab uid 0', 'set_inode_field /etc/fstab gid 0'));
  // debugfs doesn't fail on a command that didn't work: read it back
  await fs.promises.rm(old, { force: true });
  await debugfs(`dump /etc/fstab ${old}`);
  const back = await fs.promises.readFile(old, 'utf-8').catch(() => '');
  await fs.promises.rm(old, { force: true });
  if (back !== fstab) throw new Error('The A/B layout could not be prepared (fstab).');
  await fs.promises.rename(out, work);
  return { 'cmdline.txt': cmdline }; // file name → content, for the Q302 check
}

module.exports = { toAbLayout };
