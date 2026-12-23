// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Reads library/ from disk for the tests, the browser preview (packages/ui/vite.config.ts) and scripts/same-output.mjs.
// The desktop app has its own reader (apps/desktop/src/library-data.cjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIBRARY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'library');
const BOARD_FILE = /^(board-definition\.json|firmware\.config|[a-z0-9][a-z0-9._-]*\.cfg)$/i;
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** @returns {Record<string, Record<string, string>>} board id → file name → text (libraryFileSet's first argument) */
export function libraryBoards() {
  const out = {};
  for (const id of fs.readdirSync(path.join(LIBRARY, 'boards'))) {
    const dir = path.join(LIBRARY, 'boards', id);
    if (!fs.existsSync(path.join(dir, 'board-definition.json'))) continue;
    out[id] = Object.fromEntries(fs.readdirSync(dir).filter((n) => BOARD_FILE.test(n)).map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  }
  return out;
}

/** @returns {any} the printers and parts (libraryAsFiles' argument) */
export function libraryEntries() {
  const parts = (kind) => fs.readdirSync(path.join(LIBRARY, kind)).filter((n) => n.endsWith('.json')).map((n) => json(path.join(LIBRARY, kind, n)));
  const printers = fs.readdirSync(path.join(LIBRARY, 'printers')).map((id) => path.join(LIBRARY, 'printers', id, 'printer.json')).filter((f) => fs.existsSync(f)).map(json);
  return { printers, hotends: parts('hotends'), extruders: parts('extruders'), probes: parts('probes'), accessories: parts('accessories') };
}
