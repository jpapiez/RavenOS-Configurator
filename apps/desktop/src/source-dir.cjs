// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The folder that holds our RavenOS repo while it is private (Q53). Run from source: the folder beside this repo.
// The installed app has no repo beside it: the folder's path is the first line of <userData>/ravenos-source.txt.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const beside = path.resolve(__dirname, '..', '..', '..', '..');

function sourceDir({ env = process.env, userData = () => require('electron').app.getPath('userData'), fallback = beside } = {}) {
  if (env.R3DTECH_SRC_DIR) return env.R3DTECH_SRC_DIR;
  if (fs.existsSync(path.join(fallback, 'RavenOS', '.git'))) return fallback;
  try {
    const dir = fs.readFileSync(path.join(userData(), 'ravenos-source.txt'), 'utf8').split('\n')[0].trim();
    if (path.isAbsolute(dir)) return dir;
  } catch {
    // no such file
  }
  return fallback;
}

module.exports = { sourceDir };
