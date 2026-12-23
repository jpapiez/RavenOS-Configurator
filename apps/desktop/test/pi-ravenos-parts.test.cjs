// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q533: a RavenOS update only asks for the password when the system parts' checksum changed.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { partsNeedInstall, partsCommand } = require('../src/ravenos-parts.cjs');

const A = '0123456789abcdef';
const B = 'fedcba9876543210';

test('same sums: skip the system parts', () => {
  assert.strictEqual(partsNeedInstall(`${A}\n${A}\n`), false);
});

test('different sums: install', () => {
  assert.strictEqual(partsNeedInstall(`${A}\n${B}\n`), true);
});

test('no noted sum (older RavenOS) or no folder sum: install', () => {
  assert.strictEqual(partsNeedInstall(`${A}\n\n`), true);
  assert.strictEqual(partsNeedInstall(`\n${A}\n`), true);
  assert.strictEqual(partsNeedInstall(''), true);
  assert.strictEqual(partsNeedInstall(undefined), true);
  assert.strictEqual(partsNeedInstall(`${A}\ncat: no such file\n`), true);
});

// the command against this PC's RavenOS folder (skipped when it isn't here): two lines, the first a 16-hex sum
const repo = path.resolve(__dirname, '..', '..', '..', '..', 'RavenOS');
test('the Pi command gives the folder sum on line 1', { skip: !fs.existsSync(path.join(repo, 'scripts', 'ravenos-parts.sh')) }, () => {
  const out = execFileSync('bash', ['-c', partsCommand(`'${repo}'`)], { encoding: 'utf-8' });
  const lines = out.split('\n');
  assert.match(lines[0], /^[0-9a-f]{16}$/);
  assert.strictEqual(lines.length, 3, JSON.stringify(out));
});

// Q551: the passwordless install's start and status
const { startOutcome, parseStatus } = require('../src/ravenos-parts.cjs');

test('install started', () => {
  assert.deepStrictEqual(startOutcome(0, '', ''), { kind: 'started' });
});

test('our tool says why not now: stop with that reason', () => {
  assert.deepStrictEqual(startOutcome(1, '', 'ravenos-parts: Not while the printer prints'), { kind: 'blocked', reason: 'Not while the printer prints' });
});

test('no passwordless route (sudo wants a password, tool missing, older RavenOS): password box', () => {
  assert.strictEqual(startOutcome(1, '', 'sudo: a password is required').kind, 'fallback');
  assert.strictEqual(startOutcome(1, '', 'sudo: /usr/local/sbin/ravenos-parts: command not found').kind, 'fallback');
  assert.strictEqual(startOutcome(1, '', 'ravenos-parts: the system parts were installed by an older RavenOS. Run ravenos-system.sh once').kind, 'fallback');
  assert.strictEqual(startOutcome(1, '', '').kind, 'fallback');
});

test('status JSON is read from the last line', () => {
  assert.deepStrictEqual(parseStatus('noise\n{"parts":true,"installing":false,"result":"ok"}\n'), { parts: true, installing: false, result: 'ok' });
  assert.strictEqual(parseStatus(''), null);
  assert.strictEqual(parseStatus('not json'), null);
});
