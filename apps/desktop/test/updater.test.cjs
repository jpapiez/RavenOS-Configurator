// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The app updater against a made-up release on this computer.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../lib/core.cjs');
const u = require('../src/updater.cjs');
const jobs = require('../src/jobs.cjs');

const BODY = crypto.randomBytes(300000);
const SHA = crypto.createHash('sha256').update(BODY).digest('hex');
async function server(t, tag, { status = 200, cut = false } = {}) {
  const s = http.createServer((q, r) => {
    if (q.url === '/latest') {
      r.writeHead(status, { 'content-type': 'application/json' });
      const base = `http://127.0.0.1:${s.address().port}/`;
      return r.end(JSON.stringify({ tag_name: tag, body: 'n', published_at: '2027-01-20', assets: [{ name: 'ravenos-9.0.0-amd64.deb', size: BODY.length, digest: 'sha256:' + SHA, browser_download_url: base + 'f.deb' }] }));
    }
    r.writeHead(200, { 'content-length': BODY.length });
    if (!cut) return r.end(BODY);
    r.write(BODY.subarray(0, 1000), () => r.destroy());
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  t.after(() => s.close());
  return u.feed({ R3DTECH_UPDATE_FEED: `http://127.0.0.1:${s.address().port}/` });
}
const look = (from, version = '0.1.0') => u.check(core, { version, kind: 'deb', arch: 'x64', from, timeoutMs: 1000 });
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rupd-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test('newer, same, older, none published, offline', async (t) => {
  const from = await server(t, 'v0.2.0');
  assert.equal((await look(from)).state, 'newer');
  assert.equal((await look(from, '0.2.0')).state, 'newest');
  assert.equal((await look(from, '0.3.0')).state, 'newest');
  assert.equal((await look(await server(t, 'v0.2.0', { status: 404 }))).state, 'none');
  assert.equal((await look({ latest: 'http://127.0.0.1:9/latest', files: 'x' })).state, 'offline');
});

test('a good download is kept, a wrong checksum or a cut connection leaves nothing', async (t) => {
  const { release } = await look(await server(t, 'v0.2.0'));
  const d = path.join(tmp(t), 'dl');
  const file = await u.download(release.file, d);
  assert.ok(fs.readFileSync(file).equals(BODY));
  await assert.rejects(u.download({ ...release.file, sha256: 'b'.repeat(64) }, d), /damaged/);
  assert.deepEqual(fs.readdirSync(d), []);
  await assert.rejects(u.download({ ...release.file, size: 5 }, d), /damaged/);
  const cut = (await look(await server(t, 'v0.2.0', { cut: true }))).release;
  await assert.rejects(u.download(cut.file, d), /Nothing was installed/);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('only this computer may stand in for GitHub', () => {
  assert.match(u.feed({ R3DTECH_UPDATE_FEED: 'http://evil.example:80/' }).latest, /^https:\/\/api\.github\.com\//);
  assert.match(u.feed({}).latest, /^https:\/\/api\.github\.com\//);
});

test('knows how it was installed', () => {
  const k = (o) => u.installKind({ packaged: true, env: {}, ...o });
  assert.equal(k({ platform: 'win32' }), 'nsis');
  assert.equal(k({ platform: 'linux', exe: '/opt/RavenOS/ravenos' }), 'deb');
  assert.equal(k({ platform: 'linux', exe: '/tmp/.mount_x/ravenos', env: { APPIMAGE: '/a/r.AppImage' } }), 'appimage');
  assert.equal(k({ packaged: false, platform: 'linux' }), 'source');
});

// AppImage is Linux-only; Windows has no exec bit or read-only folders by mode.
test('AppImage: replaced under its own name; a read-only folder is explained', { skip: process.platform === 'win32' }, async (t) => {
  const d = tmp(t);
  fs.writeFileSync(path.join(d, 'new'), 'new');
  fs.writeFileSync(path.join(d, 'R.AppImage'), 'old');
  await u.replaceAppImage(path.join(d, 'new'), path.join(d, 'R.AppImage'));
  assert.equal(fs.readFileSync(path.join(d, 'R.AppImage'), 'utf8'), 'new');
  assert.ok(fs.statSync(path.join(d, 'R.AppImage')).mode & 0o100);
  fs.chmodSync(d, 0o555);
  await assert.rejects(u.replaceAppImage(path.join(d, 'new'), path.join(d, 'R.AppImage')), /may not change/);
  fs.chmodSync(d, 0o755);
});

test('a running job blocks the update until it ends, also when it fails', async () => {
  const h = {};
  const ipc = { handle: (c, f) => (h[c] = f) };
  jobs.watch(ipc);
  let end;
  ipc.handle('img-build', () => new Promise((_ok, no) => (end = no)));
  const run = h['img-build']();
  assert.equal(jobs.current(), 'the drive is written');
  end(new Error('x'));
  await assert.rejects(run);
  assert.equal(jobs.current(), null);
});
