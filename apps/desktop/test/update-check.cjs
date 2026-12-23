// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Workflow "Updater check" (L6): the INSTALLED old app updates itself to a made-up newer release on the same machine.
//   node update-check.cjs feed <folder with the new installer> <version>     stands in for GitHub on 127.0.0.1:8765
//   node update-check.cjs press <debug port> <before.png>                    What's new, Install, Install now, password box
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function feed(dir, version) {
  const base = 'http://127.0.0.1:8765/';
  const files = fs.readdirSync(dir).filter((f) => /\.(deb|AppImage|exe)$/.test(f));
  const assets = files.map((name) => {
    const b = fs.readFileSync(path.join(dir, name));
    return { name, size: b.length, digest: 'sha256:' + crypto.createHash('sha256').update(b).digest('hex'), browser_download_url: base + name };
  });
  http.createServer((q, r) => {
    if (q.url === '/latest') return r.end(JSON.stringify({ tag_name: 'v' + version, published_at: '2027-01-20T01:00:00Z', body: '- Test release', assets }));
    const a = assets.find((x) => q.url === '/' + x.name);
    r.writeHead(a ? 200 : 404, a ? { 'content-length': a.size } : {});
    return a ? fs.createReadStream(path.join(dir, a.name)).pipe(r) : r.end();
  }).listen(8765, '127.0.0.1', () => console.log('feed:', files.join(', ')));
}

async function press(port, shot) {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    page = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((p) => p.type === 'page' && p.url.startsWith('file:')), () => undefined);
    if (!page) await sleep(1000);
  }
  if (!page) throw new Error('the app window never showed up');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let closed = false;
  ws.onclose = () => (closed = true);
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
  };
  const cdp = (method, params = {}) => new Promise((ok) => (waiting.set(++id, ok), ws.send(JSON.stringify({ id, method, params })), setTimeout(ok, 5000)));
  const js = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true }))?.result?.result?.value;
  const click = async (label) => {
    for (let i = 0; i < 30; i++) {
      if (await js(`(() => { const b = [...document.querySelectorAll('.appupd button')].find((x) => x.textContent === ${JSON.stringify(label)} && !x.disabled); b?.click(); return !!b; })()`)) return;
      await sleep(500);
    }
    throw new Error(`no button "${label}"`);
  };
  await click('What’s new');
  await click('Install');
  await sleep(500);
  const s = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(shot, Buffer.from(s.result.data, 'base64'));
  await click('Install now');
  for (let i = 0; i < 240 && !closed; i++) {
    const t = await js(`(() => {
      const pw = document.querySelector('input[type=password]');
      if (pw && !pw.dataset.done) {
        pw.dataset.done = 1;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(pw, 'ci');
        pw.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => { const f = pw.closest('form'); if (f) f.requestSubmit(); else pw.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }, 200);
        return 'password box answered';
      }
      const err = document.querySelector('.au-err');
      return err ? 'ERROR ' + err.innerText : document.querySelector('.appupd')?.innerText.split('\\n').slice(0, 2).join(' | ');
    })()`);
    if (t?.startsWith('ERROR')) throw new Error(t);
    if (t) console.log(t);
    await sleep(1000);
  }
  if (!closed) throw new Error('the app did not close for the update');
  console.log('OK: the app closed itself to update');
  process.exit(0);
}

const [, , what, a, b] = process.argv;
if (what === 'feed') feed(a, b);
else press(a, b).catch((e) => (console.error('FAIL: ' + e.message), process.exit(1)));
