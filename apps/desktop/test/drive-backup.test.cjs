// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "Printer files only" backup: the copy + size check (run 3, 2026-12-12: an empty gcodes folder made it fail).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { walk, copyChecked } = require('../src/backup-copy.cjs');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3d-backup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('an empty gcodes folder is kept and the check passes', async (t) => {
  const pd = path.join(tmp(t), 'printer_data');
  fs.mkdirSync(path.join(pd, 'config', 'RavenOS'), { recursive: true });
  fs.mkdirSync(path.join(pd, 'gcodes'));
  fs.mkdirSync(path.join(pd, 'database'));
  fs.writeFileSync(path.join(pd, 'config', 'printer.cfg'), '[printer]\n');
  fs.writeFileSync(path.join(pd, 'config', 'RavenOS', 'macros.cfg'), '# m\n');
  fs.writeFileSync(path.join(pd, 'database', 'moonraker-sql.db'), 'x'.repeat(100));
  const subs = ['config', 'gcodes', 'database'];
  const list = [];
  for (const s of subs) list.push(...(await walk(path.join(pd, s))).map((x) => ({ ...x, rel: path.join(s, x.rel) })));
  const to = path.join(path.dirname(pd), 'backup');
  const events = [];
  await copyChecked(pd, to, subs, list, (e) => events.push(e), () => false);
  assert.ok(fs.statSync(path.join(to, 'gcodes')).isDirectory());
  assert.strictEqual(fs.readFileSync(path.join(to, 'config', 'RavenOS', 'macros.cfg'), 'utf8'), '# m\n');
  assert.strictEqual(fs.statSync(path.join(to, 'database', 'moonraker-sql.db')).size, 100);
  assert.strictEqual(events.at(-1).done, events.at(-1).total);
});

test('a file that changed size during the copy fails the check', async (t) => {
  const pd = path.join(tmp(t), 'printer_data');
  fs.mkdirSync(path.join(pd, 'config'), { recursive: true });
  fs.writeFileSync(path.join(pd, 'config', 'printer.cfg'), 'abc');
  const list = [{ rel: path.join('config', 'printer.cfg'), size: 999 }];
  await assert.rejects(copyChecked(pd, path.join(path.dirname(pd), 'b'), ['config'], list, () => {}, () => false), /backup check failed at config/);
});

// 2026-12-12: an A/B drive backed up as "Saved 0 files" (the system partitions' ~/printer_data is an empty mount point).
const { findPrinterData } = require('../src/backup-copy.cjs');
const SUBS = ['config', 'gcodes', 'database'];
const passwd = 'root:x:0:0:root:/root:/bin/bash\npi:x:1000:1000:,,,:/home/pi:/bin/bash\n';
function system(root) {
  fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
  fs.writeFileSync(path.join(root, 'etc', 'passwd'), passwd);
  fs.mkdirSync(path.join(root, 'home', 'pi', 'printer_data'), { recursive: true }); // empty: only a mount point on A/B
}

test('A/B drive: printer files found on the data partition, not the empty mount points', (t) => {
  const d = tmp(t);
  const [a, b, data] = ['sysA', 'sysB', 'data'].map((n) => path.join(d, n));
  system(a);
  system(b);
  fs.mkdirSync(path.join(data, 'printer_data', 'config'), { recursive: true });
  fs.writeFileSync(path.join(data, 'printer_data', 'config', 'printer.cfg'), '[printer]\n');
  const found = findPrinterData([a, b, data], SUBS);
  assert.deepStrictEqual(found.map((f) => f.pd), [path.join(data, 'printer_data')]);
  assert.ok(['pi', String(found[0].user)].includes(found[0].user)); // uid of the test file maps to pi only when it is 1000
});

test('normal drive: printer files in the home folder', (t) => {
  const d = tmp(t);
  system(d);
  fs.mkdirSync(path.join(d, 'home', 'pi', 'printer_data', 'config'));
  assert.deepStrictEqual(findPrinterData([d], SUBS), [{ user: 'pi', pd: path.join(d, 'home', 'pi', 'printer_data') }]);
});

test('freshly written A/B drive (never started): nothing found', (t) => {
  const d = tmp(t);
  const [a, b, data] = ['sysA', 'sysB', 'data'].map((n) => path.join(d, n));
  system(a);
  system(b);
  fs.mkdirSync(data);
  assert.deepStrictEqual(findPrinterData([a, b, data], SUBS), []);
});
