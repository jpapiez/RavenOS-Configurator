#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// packages/core/src/library-carriers.ts from library/carriers/*.json (Compute Module carrier boards, docs/design-emmc.md).
// Run after adding or changing a carrier entry. Regenerates; never edit the .ts by hand.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'library', 'carriers');
const list = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
  .sort((a, b) => a.id.localeCompare(b.id));
for (const c of list) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(c.id) || !c.title || !c.modules?.length || !c.emmc?.switches?.length || !c.emmc.port || !c.emmc.after?.length)
    throw new Error(`library/carriers/${c.id}.json: id, title, modules and emmc.switches/port/after are required`);
  if (c.photo && !fs.existsSync(path.join(dir, c.photo))) throw new Error(`library/carriers/${c.id}.json: photo ${c.photo} is missing`);
}
const rows = list.map((x) => `  ${JSON.stringify(x)},`);
const out = [
  '// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd',
  '// Our library\'s Compute Module carrier boards (library/carriers/*.json). Regenerate with scripts/library-carriers.mjs, don\'t edit.',
  "import type { LibraryCarrier } from './emmc.js';",
  '',
  rows.length ? `export const LIBRARY_CARRIERS: LibraryCarrier[] = [\n${rows.join('\n')}\n];` : 'export const LIBRARY_CARRIERS: LibraryCarrier[] = [];',
  '',
].join('\n');
fs.writeFileSync(path.join(root, 'packages', 'core', 'src', 'library-carriers.ts'), out);
console.log(`library-carriers.ts: ${list.length} carrier boards`);
