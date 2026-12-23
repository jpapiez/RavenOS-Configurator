// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q67: the built pages live in the RavenOS Pi repo (pages/), so Mainsail's update of "RavenOS" updates them too.
// Copies dist/ → ../../../RavenOS/pages/ (the Pi repo checked out next to this one). Commit them there.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../../../../RavenOS');
if (!existsSync(resolve(repo, 'ravenos.cfg'))) {
  console.log(`RavenOS Pi repo not found at ${repo}: built pages stay in dist/`);
  process.exit(0);
}
const out = resolve(repo, 'pages');
rmSync(out, { recursive: true, force: true });
cpSync(resolve(import.meta.dirname, '../dist'), out, { recursive: true });
console.log(`pages → ${out}`);
