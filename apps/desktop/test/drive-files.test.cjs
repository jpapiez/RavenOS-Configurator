// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The write helper for Windows against a plain file, and the built-in unpacker (both run on any system).
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const src = (f) => path.join(__dirname, '..', 'src', f);
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3d-drive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (n) => path.join(dir, n);
};

test('the helper writes everything, reads it back and reports the checksum', (t) => {
  const f = tmp(t);
  const image = crypto.randomBytes((9 << 20) + 512);
  fs.writeFileSync(f('image'), image);
  fs.writeFileSync(f('drive'), Buffer.alloc(16 << 20, 0xff));
  fs.writeFileSync(f('report'), '');
  const r = spawnSync(process.execPath, [src('win-write-helper.cjs'), f('image'), f('drive'), String(image.length), f('report')], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  const said = fs.readFileSync(f('report'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(said.filter((m) => m.phase && m.done === 0).map((m) => m.phase), ['write', 'readback']);
  assert.equal(said.at(-1).sha, crypto.createHash('sha256').update(image).digest('hex'));
  assert.ok(fs.readFileSync(f('drive')).subarray(0, image.length).equals(image));
});

test('a drive that is gone ends in an error, not in a checksum', (t) => {
  const f = tmp(t);
  fs.writeFileSync(f('image'), crypto.randomBytes(1000));
  fs.writeFileSync(f('report'), '');
  const r = spawnSync(process.execPath, [src('win-write-helper.cjs'), f('image'), f('no-drive'), '1000', f('report')]);
  assert.equal(r.status, 1);
  assert.match(fs.readFileSync(f('report'), 'utf-8'), /"error"/);
});

test('the built-in unpacker gives the same file as xz', { skip: !!spawnSync('xz', ['--version']).error }, async (t) => {
  const f = tmp(t);
  const data = Buffer.concat([crypto.randomBytes(3 << 20), Buffer.alloc(20 << 20), crypto.randomBytes(777)]);
  fs.writeFileSync(f('x.xz'), spawnSync('xz', ['-c', '-T0', '-1'], { input: data, maxBuffer: 1 << 28 }).stdout);
  const ok = await new Promise((resolve, reject) => {
    const w = new Worker(src('unxz-worker.cjs'), { workerData: { file: f('x.xz'), work: f('out') } });
    w.on('message', (m) => m.ok && resolve(true));
    w.on('error', reject);
    w.on('exit', () => resolve(false));
  });
  assert.ok(ok);
  assert.ok(fs.readFileSync(f('out')).equals(data));
});
