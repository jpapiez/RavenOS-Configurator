// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Windows check on GitHub's Windows machine (workflow "Windows check", Q294): runs against the INSTALLED app, not the repo.
//   node win-check.cjs ui <port> <out.png>          the app started with --remote-debugging-port: Welcome screen up, screenshot
//   <app.exe> win-check.cjs write <appDir> <disk#> <work>   (ELECTRON_RUN_AS_NODE=1) the drive list sees the disk, then the
//                                                    app's own writeWindows writes a test image to it and reads it back
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (m) => {
  console.error('FAIL: ' + m);
  process.exit(1);
};

async function ui(port, out) {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((p) => p.type === 'page' && p.url.startsWith('file:'));
    } catch {
      /* not up yet */
    }
    if (!page) await sleep(1000);
  }
  if (!page) fail('the app window never showed up');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (waiting.has(m.id)) waiting.get(m.id)(m);
  };
  const cdp = (method, params = {}) =>
    new Promise((r) => {
      waiting.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  let text = '';
  for (let i = 0; i < 30; i++) {
    const r = await cdp('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
    text = r.result?.result?.value ?? '';
    if (text.trim().length > 50) break;
    await sleep(1000);
  }
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  ws.close();
  console.log('Window text (start):\n' + text.slice(0, 600));
  if (text.trim().length <= 50) fail('the window stayed empty');
  if (!/RavenOS|Raven 3D Tech/i.test(text)) fail('no RavenOS / Raven 3D Tech text in the window');
  console.log('OK: the installed app starts and shows its first screen');
}

async function write(appDir, disk, work) {
  const core = require(path.join(appDir, 'lib', 'core.cjs'));
  const win = require(path.join(appDir, 'src', 'win-write.cjs'));
  // the drive list, as image.cjs asks Windows for it
  const ps =
    'Get-Disk | ForEach-Object { $p = Get-Partition -DiskNumber $_.Number -ErrorAction SilentlyContinue; ' +
    '[pscustomobject]@{ Number=$_.Number; FriendlyName=$_.FriendlyName; Size=$_.Size; BusType=[string]$_.BusType; IsSystem=$_.IsSystem; IsBoot=$_.IsBoot; ' +
    'Letters=@($p | Where-Object DriveLetter | ForEach-Object { [string]$_.DriveLetter }); Labels=@($p | Get-Volume -ErrorAction SilentlyContinue | ForEach-Object FileSystemLabel) } } | ConvertTo-Json -Depth 3';
  const drives = core.fromWindowsDisks(JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]).toString()));
  console.log('Drives:', drives.map((d) => `${d.device} ${d.name} system=${d.system}`).join(' | '));
  const drive = drives.find((d) => d.device === `\\\\.\\PHYSICALDRIVE${disk}`);
  if (!drive) fail('the virtual drive is not in the drive list');
  if (drive.system) fail('the virtual drive is taken for a system drive');
  if (!drives.some((d) => d.system)) fail('the C: drive is not marked as a system drive');

  // a test image: a partition-table-like first block, random data, and an odd size (last block filled up with zeros)
  fs.mkdirSync(work, { recursive: true });
  const img = path.join(work, 'test.img');
  const size = 300 * 1024 * 1024 + 12345;
  const fd = fs.openSync(img, 'w');
  const hash = crypto.createHash('sha256');
  for (let at = 0; at < size; ) {
    const b = crypto.randomBytes(Math.min(8 << 20, size - at));
    fs.writeSync(fd, b, 0, b.length, at);
    hash.update(b);
    at += b.length;
  }
  fs.closeSync(fd);
  const expected = hash.digest('hex');

  const seen = [];
  const send = (m) => {
    if (m.type !== 'progress') {
      seen.push(`${m.type}:${m.task}`);
      console.log(JSON.stringify(m));
    }
  };
  const t0 = Date.now();
  await win.writeWindows(img, drive.device, drive.size, size, expected, send, work);
  console.log(`Written and read back in ${Math.round((Date.now() - t0) / 1000)} s`);
  for (const s of ['start:write', 'done:write', 'start:readback', 'done:readback']) if (!seen.includes(s)) fail(`no "${s}" message`);

  // and once more by hand: the drive really holds the image's bytes
  const h2 = crypto.createHash('sha256');
  const dev = fs.openSync(drive.device, 'r');
  const buf = Buffer.alloc(4 << 20);
  for (let at = 0; at < size; ) {
    const want = Math.min(buf.length, size - at);
    const n = fs.readSync(dev, buf, 0, Math.ceil(want / 4096) * 4096, at); // whole sectors only (buf is 4 MiB)
    if (!n) fail('the drive ended too early');
    h2.update(buf.subarray(0, Math.min(n, want)));
    at += Math.min(n, want);
  }
  fs.closeSync(dev);
  if (h2.digest('hex') !== expected) fail('the drive does not hold the image');
  console.log('OK: the app wrote the drive and the read-back matches');
}

const [mode, ...args] = process.argv.slice(2);
(mode === 'ui' ? ui(args[0], args[1]) : mode === 'write' ? write(args[0], args[1], args[2]) : Promise.reject(new Error('mode?'))).catch((e) =>
  fail(e.stack || e.message),
);
