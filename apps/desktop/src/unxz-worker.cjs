// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Unpacks an .xz file without the xz program (Windows has none), in its own thread so the window stays usable.
const fs = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { parentPort, workerData } = require('node:worker_threads');
const { XzReadableStream } = require('xz-decompress');

(async () => {
  let done = 0;
  let last = 0;
  const count = new Transform({
    transform(c, _e, cb) {
      done += c.length;
      if (Date.now() - last > 400) {
        last = Date.now();
        parentPort.postMessage({ done });
      }
      cb(null, c);
    },
  });
  const input = fs.createReadStream(workerData.file, { highWaterMark: 1 << 20 });
  input.on('error', (e) => count.destroy(e));
  await pipeline(Readable.fromWeb(new XzReadableStream(Readable.toWeb(input.pipe(count)))), fs.createWriteStream(workerData.work, { mode: 0o600, highWaterMark: 8 << 20 }));
  parentPort.postMessage({ ok: true });
})();
