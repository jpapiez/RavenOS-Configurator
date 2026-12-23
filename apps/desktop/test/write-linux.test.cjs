// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Write + read back (Linux) with a plain file as the drive. sudo, blockdev and udisksctl are stand-ins; dd is this
// computer's own. The files lie beside the test, not in /tmp: dd's direct mode behaves differently in memory.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { writeLinux } = require('../src/image-tools.cjs');

async function go({ dd, damage } = {}) {
  const dir = fs.mkdtempSync(path.join(__dirname, '.write-'));
  const bin = path.join(dir, 'bin');
  const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.mkdirSync(bin);
  tool('sudo', 'cat >/dev/null; while [ "$1" != -- ]; do shift; done; shift; exec "$@" </dev/null');
  tool('blockdev', damage ? `printf X | /usr/bin/dd of="$2" bs=1 seek=5000000 conv=notrunc 2>/dev/null` : 'exit 0');
  tool('udisksctl', 'exit 0');
  if (dd) tool('dd', dd);
  const old = process.env.PATH;
  process.env.PATH = `${bin}:${old}`;
  const sent = [];
  try {
    const image = crypto.randomBytes(9 * 1024 * 1024 + 512);
    fs.writeFileSync(path.join(dir, 'image'), image);
    fs.writeFileSync(path.join(dir, 'drive'), Buffer.alloc(16 * 1024 * 1024, 7)); // the drive is bigger than the image
    const r = await writeLinux(path.join(dir, 'image'), path.join(dir, 'drive'), image.length, crypto.createHash('sha256').update(image).digest('hex'), (m) => sent.push(m), 'pw');
    return { r, sent };
  } finally {
    process.env.PATH = old;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('writes the image, reads it back with this computer’s dd and finds it equal', { skip: process.platform !== 'linux' }, async () => {
  const { r, sent } = await go();
  assert.deepEqual(r, { poweredOff: true });
  assert.ok(sent.some((m) => m.type === 'done' && m.task === 'readback'));
});

test('a drive that holds something else is refused', { skip: process.platform !== 'linux' }, async () => {
  await assert.rejects(go({ damage: true }), /doesn’t hold what was written/);
});

test('a failed read says so and doesn’t blame the drive', { skip: process.platform !== 'linux' }, async () => {
  const dd = 'case "$*" in *count_bytes*) echo "dd: IO error: Invalid input" >&2; exit 1;; *) exec /usr/bin/dd "$@";; esac';
  await assert.rejects(go({ dd }), /couldn’t be read back.*Invalid input/);
});
