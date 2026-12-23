// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
'use strict';
const path = require('node:path');
const { app } = require('electron');

// Step 9 progress (Q22, user 2026-12-06): one file per printer, <userData>/progress/<printer>.json; continues where you left off.
const progressFile = (key) => {
  const safe = String(key || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 80);
  if (!safe) throw new Error('Bad request.');
  return path.join(app.getPath('userData'), 'progress', `${safe}.json`);
};

module.exports = { progressFile };
