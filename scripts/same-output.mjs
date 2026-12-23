// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// RavenOS.cfg + printer.cfg for one printer's saved choices, written from our library for every size, to refresh the
// fixtures of packages/core/test/same-output.test.ts after a deliberate change:
//   node scripts/same-output.mjs <state.json> <output folder>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { libraryBoards, libraryEntries } from './read-library.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = createRequire(import.meta.url)(path.join(here, '..', 'apps', 'desktop', 'lib', 'core.cjs'));
const [stateFile, outDir] = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));

// A test Beacon (the review's serial list); boards not found stay as the app writes them then.
const SERIALS = ['/dev/serial/by-id/usb-Beacon_Beacon_RevH_0123456789ABCDEF-if00'];
const ours = core.libraryFileSet(libraryBoards(), core.libraryAsFiles(libraryEntries()));
const write = (files, size) => {
  const s = { ...st, printer: { ...st.printer, size } };
  const g = core.ravenFiles({ files, printer: s.printer, hw: s.hw, motors: s.motors, main: s.main, toolboards: s.toolboards, serials: SERIALS, canInterface: s.canInterface, editable: false, autotune: null, motorMap: s.motorMap, guidePins: s.guidePins }, null, s.ownIncludes ?? []);
  return { 'RavenOS.cfg': g.ravenos.text, 'printer.cfg': g.top.text };
};
const sizes = Object.keys(JSON.parse(ours[`configuration/printers/${st.printer.id}/printer-definition.json`]).sizes);
for (const size of sizes) for (const [f, text] of Object.entries(write(ours, size))) fs.writeFileSync(path.join(outDir, `${st.printer.id}-${size}.${f}`), text);
