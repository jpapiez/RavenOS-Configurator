// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Our FAT32 code against mtools and fsck.fat (Linux; skipped where they're missing).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withFat32 } = require('../src/fat32.cjs');

const env = { ...process.env, MTOOLS_SKIP_CHECK: '1', PATH: `${process.env.PATH}:/usr/sbin:/sbin` };
const have = ['mformat', 'fsck.fat', 'mkfs.fat'].every((c) => !spawnSync(c, ['--help'], { env }).error);
const OFF = 1 << 20;

for (const perCluster of [1, 8])
  test(`files and folders, ${perCluster} sectors per cluster`, { skip: !have }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3d-fat-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const part = path.join(dir, 'part.img');
    const img = path.join(dir, 'disk.img');
    const m = (cmd, ...a) => execFileSync(cmd, ['-i', `${img}@@${OFF}`, ...a], { env, maxBuffer: 1 << 28 });
    fs.writeFileSync(part, '');
    fs.truncateSync(part, perCluster === 1 ? 64 << 20 : 512 << 20);
    execFileSync('mkfs.fat', ['-F', '32', '-s', String(perCluster), part], { env });
    const check = () => {
      execFileSync('dd', [`if=${img}`, `of=${part}`, 'bs=1M', 'skip=1'], { stdio: 'ignore' });
      const r = spawnSync('fsck.fat', ['-n', '-v', part], { env, encoding: 'utf-8' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    };
    execFileSync('dd', [`if=${part}`, `of=${img}`, 'bs=1M', 'seek=1'], { stdio: 'ignore' });

    // a partition filled by someone else first, with a deleted file in the middle
    const mine = (n, b) => fs.writeFileSync(path.join(dir, n), b);
    for (const n of ['config.txt', 'cmdline.txt', 'gone-with-a-long-name.txt', 'KERNEL8.IMG']) {
      mine(n, crypto.randomBytes(5000));
      m('mcopy', path.join(dir, n), '::');
    }
    m('mdel', '::gone-with-a-long-name.txt');

    const want = new Map();
    const tree = path.join(dir, 'r3dtech');
    fs.mkdirSync(path.join(tree, 'theme', 'deep folder'), { recursive: true });
    const add = (n, b) => {
      fs.writeFileSync(path.join(tree, n), b);
      want.set(`r3dtech/${n}`, b);
    };
    add('r3dtech-install.sh', crypto.randomBytes(60001));
    add('r3dtech-status.py', crypto.randomBytes(512));
    add('empty', Buffer.alloc(0));
    add('theme/deep folder/Ünï – name.svg', crypto.randomBytes(4096));
    for (let i = 0; i < 150; i++) add(`theme/a rather long file name, number ${i}.css`, crypto.randomBytes(i * 37));

    await withFat32(img, OFF, async (fat) => {
      assert.deepEqual(await fat.read('CONFIG.TXT'), fs.readFileSync(path.join(dir, 'config.txt')));
      for (const size of [10, 90000, 0, 513]) {
        want.set('config.txt', crypto.randomBytes(size));
        await fat.write('config.txt', want.get('config.txt'));
      }
      for (const n of ['user-data', 'network-config']) {
        want.set(n, crypto.randomBytes(3000));
        await fat.write(n, want.get(n));
      }
      await fat.putDir(tree, 'r3dtech');
      await fat.putDir(tree, 'r3dtech'); // again = replaced, not doubled
    });
    check();
    await withFat32(img, OFF, async (fat) => {
      for (const [n, b] of want) assert.deepEqual(await fat.read(n), b, n);
      await assert.rejects(fat.read('gone-with-a-long-name.txt'));
      await assert.rejects(fat.write('huge', Buffer.alloc(513 << 20)), /too small/);
    });
    check();
    // read by mtools, so the names and contents are right for others too
    for (const [n, b] of want) if (!/[^\x20-\x7e]/.test(n)) assert.deepEqual(m('mtype', `::${n}`), b, n);
    for (const n of ['cmdline.txt', 'KERNEL8.IMG']) assert.deepEqual(m('mtype', `::${n}`), fs.readFileSync(path.join(dir, n)));
    assert.equal(m('mdir', '-b', '::r3dtech/theme').toString().trim().split('\n').length, 151);
    // FAT times in UTC (the Pi reads them as UTC): mdir shows the raw stored time, e.g. "2026-12-15   7:25"
    const shown = /(\d{4})-(\d\d)-(\d\d)\s+(\d+):(\d\d)/.exec(m('mdir', '::config.txt').toString());
    assert.ok(shown, 'mdir shows a date');
    const stored = Date.UTC(+shown[1], +shown[2] - 1, +shown[3], +shown[4], +shown[5]);
    assert.ok(Math.abs(Date.now() - stored) < 5 * 60e3, `config.txt stamped ${shown[0]}, not UTC now ${new Date().toISOString()}`);
  });
