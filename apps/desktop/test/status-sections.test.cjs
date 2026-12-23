// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q365: the status page cuts one piece's lines out of the install log for the live terminal.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const PY = path.join(__dirname, '..', 'pi', 'r3dtech-status.py');
function section(lines, label, labels) {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("st", sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
a = json.loads(sys.argv[2]); print(json.dumps(m.section(a["lines"], a["label"], set(a["labels"]))))`;
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', code, PY, JSON.stringify({ lines, label, labels })], { encoding: 'utf8' }));
}

const LABELS = ['Mainsail', 'KlipperScreen', 'Camera (crowsnest)'];
const LOG = [
  '[17:01:00] run: start',
  '[17:01:01] == Mainsail',
  'Get:1 mainsail.zip',
  '[17:01:04] == Mainsail: done in 3 s',
  '[17:01:04] == KlipperScreen',
  'Selecting previously unselected package ffmpeg.',
  '[17:02:00] == KlipperScreen: failed, trying again in 20 s (1 of 2)',
  'Setting up libgtk-3-0t64:arm64 ...',
  '[17:03:53] == KlipperScreen: done in 169 s',
  '[17:03:53] == Camera (crowsnest)',
  'crowsnest: installing',
];

test('a piece gets its own lines, retry lines and the done line included', () => {
  assert.deepStrictEqual(section(LOG, 'KlipperScreen', LABELS), LOG.slice(4, 9));
});

test('the running piece runs to the end of the log', () => {
  assert.deepStrictEqual(section(LOG, 'Camera (crowsnest)', LABELS), LOG.slice(9));
});

test('after Retry the newest attempt is shown, not the failed one', () => {
  const log = [...LOG.slice(0, 7), '[17:02:00] == KlipperScreen: FAILED (Retry in the app starts again here)', '[17:10:00] == KlipperScreen', 'second try'];
  assert.deepStrictEqual(section(log, 'KlipperScreen', LABELS), ['[17:10:00] == KlipperScreen', 'second try']);
});

test('a piece that has not started has no lines', () => {
  assert.deepStrictEqual(section(LOG.slice(0, 4), 'KlipperScreen', LABELS), []);
});
