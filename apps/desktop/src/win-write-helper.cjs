// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Windows: writes the image to a drive and reads it back. Runs with admin rights, started by win-write.cjs after the drive was
// cleared. Arguments: image · device · bytes · report file (one JSON per line; "<report>.stop" next to it = cancel).
// The first block (partition table) is written last, after everything else was read back: until then Windows sees an empty
// drive and leaves it alone. With the table there it opens the boot partition and may change it.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

const BLOCK = 4 << 20;
const [image, device, bytes, report] = process.argv.slice(2);
const size = Number(bytes);
const say = (m) => fs.appendFileSync(report, JSON.stringify(m) + '\n');

async function main() {
  const src = await fs.promises.open(image, 'r');
  const dst = await fs.promises.open(device, 'r+');
  const stopped = () => {
    if (fs.existsSync(`${report}.stop`)) throw new Error('Cancelled.');
  };
  let last = 0;
  const progress = (phase, done) => {
    if (Date.now() - last < 400) return;
    last = Date.now();
    stopped();
    say({ phase, done });
  };
  // whole sectors only: the last block is filled up with zeros
  const load = async (at) => {
    const n = Math.min(BLOCK, size - at);
    const b = Buffer.alloc(Math.ceil(n / 4096) * 4096);
    for (let got = 0; got < n; ) {
      const { bytesRead } = await src.read(b, got, n - got, at + got);
      if (!bytesRead) throw new Error('The image is shorter than expected.');
      got += bytesRead;
    }
    return b;
  };
  const store = async (b, at) => {
    for (let put = 0; put < b.length; ) put += (await dst.write(b, put, b.length - put, at + put)).bytesWritten;
  };
  const back = async (len, at) => {
    const b = Buffer.alloc(len);
    for (let got = 0; got < len; ) {
      const { bytesRead } = await dst.read(b, got, len - got, at + got);
      if (!bytesRead) throw new Error('The drive ended too early.');
      got += bytesRead;
    }
    return b;
  };

  say({ phase: 'write', done: 0 });
  for (let at = BLOCK; at < size; at += BLOCK) {
    await store(await load(at), at);
    progress('write', at);
  }
  await dst.sync();
  say({ phase: 'readback', done: 0 });
  const first = await load(0);
  const h = crypto.createHash('sha256').update(first.subarray(0, Math.min(size, BLOCK)));
  for (let at = BLOCK; at < size; at += BLOCK) {
    const n = Math.min(BLOCK, size - at);
    h.update((await back(Math.ceil(n / 4096) * 4096, at)).subarray(0, n));
    progress('readback', at);
  }
  stopped();
  const sha = h.digest('hex');
  await store(first, 0);
  await dst.sync();
  if (!(await back(first.length, 0)).equals(first)) throw new Error('The partition table could not be written.');
  await dst.close();
  await src.close();
  say({ sha });
}

main().catch((e) => {
  say({ error: e.message });
  process.exitCode = 1;
});
