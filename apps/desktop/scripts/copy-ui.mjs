// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Copy the built UI (packages/ui/dist) into this app, so the app folder is self-contained for packaging.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '..', '..', '..', 'packages', 'ui', 'dist');
const to = join(here, '..', 'renderer');

if (!existsSync(join(from, 'index.html'))) {
  console.error(`UI not built: ${from} is missing. Run "npm run build -w @r3dtech/ui" first.`);
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log(`UI copied to ${to}`);
