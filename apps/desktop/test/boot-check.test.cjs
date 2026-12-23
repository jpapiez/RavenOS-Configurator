// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q302: the boot-file check that runs before a drive is written (Linux; skipped where mtools/mkfs.fat are missing).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkBootFiles } = require('../src/image-tools.cjs');

const env = { ...process.env, MTOOLS_SKIP_CHECK: '1', PATH: `${process.env.PATH}:/usr/sbin:/sbin` };
const have = ['mcopy', 'mkfs.fat'].every((c) => !spawnSync(c, ['--help'], { env }).error);
const OFF = 1 << 20;
const CMDLINE = 'console=serial0,115200 console=tty1 root=PARTUUID=12345678-05 rootfstype=ext4 rootwait panic=10\n';

for (const ab of [false, true])
  test(`boot files checked before writing (${ab ? 'A/B, boot A = partition 2' : 'plain'})`, { skip: !have }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3d-bootcheck-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const part = path.join(dir, 'part.img');
    const img = path.join(dir, 'disk.img');
    fs.writeFileSync(part, '');
    fs.truncateSync(part, 64 << 20);
    execFileSync('mkfs.fat', ['-F', '32', '-s', '1', part], { env });
    execFileSync('dd', [`if=${part}`, `of=${img}`, 'bs=1M', 'seek=1'], { stdio: 'ignore' });
    const mbr = Buffer.alloc(512);
    const e = 446 + 16 * (ab ? 1 : 0);
    mbr[e + 4] = 0x0c;
    mbr.writeUInt32LE(OFF / 512, e + 8);
    mbr.writeUInt32LE((64 << 20) / 512, e + 12);
    if (ab) mbr[446 + 4] = 0x0c; // partition 1 = START, never read by the check
    mbr[510] = 0x55;
    mbr[511] = 0xaa;
    const fd = fs.openSync(img, 'r+');
    fs.writeSync(fd, mbr, 0, 512, 0);
    fs.closeSync(fd);
    const put = (name, content) => {
      fs.writeFileSync(path.join(dir, name), content);
      execFileSync('mcopy', ['-o', '-i', `${img}@@${OFF}`, path.join(dir, name), `::${name}`], { env });
    };
    put('config.txt', '[all]\narm_boost=1\n');
    put('cmdline.txt', CMDLINE);
    put('user-data', '#cloud-config\n');

    const fails = async (want) => assert.rejects(checkBootFiles(img, want, ab), /nothing was written to the drive/);
    return (async () => {
      await checkBootFiles(img, { 'cmdline.txt': CMDLINE, 'user-data': '#cloud-config\n' }, ab);
      await fails({ 'user-data': '#cloud-config\nchanged\n' }); // not what we wrote
      await fails({ 'network-config': 'x' }); // missing
      put('cmdline.txt', Buffer.alloc(CMDLINE.length)); // 2026-12-11: same size, only zeros
      await fails({});
      put('cmdline.txt', 'console=tty1 rootwait\n'); // no system partition named
      await fails({});
    })();
  });
