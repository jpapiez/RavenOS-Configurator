// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sourceDir } = require('../src/source-dir.cjs');

test('RavenOS folder: environment, then beside the app, then the settings file', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'src-dir-'));
  const at = (env = {}) => sourceDir({ env, userData: () => t, fallback: path.join(t, 'opt') });
  assert.equal(at(), path.join(t, 'opt'));
  fs.writeFileSync(path.join(t, 'ravenos-source.txt'), '/data/repos\n');
  assert.equal(at(), '/data/repos');
  fs.mkdirSync(path.join(t, 'opt', 'RavenOS', '.git'), { recursive: true });
  assert.equal(at(), path.join(t, 'opt'));
  assert.equal(at({ R3DTECH_SRC_DIR: '/x' }), '/x');
  fs.rmSync(t, { recursive: true });
});
