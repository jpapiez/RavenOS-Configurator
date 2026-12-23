// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// T4: writes THIRD-PARTY.md from package-lock.json (licence per package) plus the hand-kept Pi-side list.
//   node scripts/third-party.mjs          → (re)write THIRD-PARTY.md
//   node scripts/third-party.mjs --check  → exit 1 when the file is out of date or a licence doesn't fit GPL-3.0
// The test in packages/core/test/third-party.test.ts runs the same check.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Licences that may be combined with our GPL-3.0 code (FSF's list of GPL-3.0-compatible licences). */
export const GPL3_OK = new Set([
  'MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'MPL-2.0', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense',
  'Zlib', 'Python-2.0', 'CC-BY-4.0', 'LGPL-2.1-or-later', 'LGPL-3.0', 'LGPL-3.0-or-later', 'GPL-3.0', 'GPL-3.0-only',
  'GPL-3.0-or-later', 'GPL-2.0-or-later', 'AGPL-3.0-or-later', 'WTFPL',
]);
/** Never: SciChart is commercial (licence rule, PROCESS.md). */
const BANNED = /scichart/i;

/** "(MIT OR Apache-2.0)" fits when one side fits; "A AND B" needs both. */
export function licenceFits(expr) {
  if (typeof expr !== 'string' || !expr.trim()) return false;
  const e = expr.trim().replace(/^\((.*)\)$/, '$1');
  if (/ OR /.test(e)) return e.split(/ OR /).some(licenceFits);
  if (/ AND /.test(e)) return e.split(/ AND /).every(licenceFits);
  return GPL3_OK.has(e.trim());
}

/** Our Pi side and data, not in package-lock.json (kept by hand). */
export const PI_SIDE = [
  ['Klipper', 'GPL-3.0', 'https://github.com/Klipper3d/klipper', 'installed on the Pi from upstream'],
  ['Moonraker', 'GPL-3.0', 'https://github.com/Arksine/moonraker', 'installed on the Pi from upstream'],
  ['Mainsail', 'GPL-3.0', 'https://github.com/mainsail-crew/mainsail', 'installed on the Pi from upstream; our theme on top'],
  ['Katapult', 'GPL-3.0', 'https://github.com/Arksine/katapult', 'bootloader for CAN/USB flashing'],
  ['Klipper TMC Autotune', 'GPL-3.0', 'https://github.com/andrewmcgr/klipper_tmc_autotune', 'on every printer (Q605): installed from upstream by the app’s save, linked into Klipper'],
  ['TMC-4671', 'GPL-3.0', 'https://github.com/andrewmcgr/tmc-4671', 'installed from upstream on the printers where a motor uses it (A4), linked into Klipper'],
  ['crowsnest', 'GPL-3.0', 'https://github.com/mainsail-crew/crowsnest', 'camera service on the Pi'],
  ['uPlot', 'MIT', 'https://github.com/leeoniya/uPlot', 'charts on the Realtime Analysis page'],
  ['KlipperScreen', 'AGPL-3.0', 'https://github.com/KlipperScreen/KlipperScreen', 'touchscreen interface, installed on the Pi from upstream when picked'],
  ['Moonraker Timelapse', 'GPL-3.0', 'https://github.com/mainsail-crew/moonraker-timelapse', 'timelapse, installed on the Pi from upstream unless switched off'],
];

/**
 * Packages whose package.json has no licence field, read by hand from their LICENSE file (2026-12-08, T7: ssh2 and
 * its optional helpers, all MIT by Brian White).
 */
const LICENCE_FROM_FILE = { ssh2: 'MIT', 'cpu-features': 'MIT', buildcheck: 'MIT' };

/** package-lock.json → [{ name, version, license, dev }] (our own workspace packages left out). */
export function lockPackages(lock) {
  const out = [];
  for (const [key, v] of Object.entries(lock.packages ?? {})) {
    if (!key.includes('node_modules/') || v.link) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (name.startsWith('@r3dtech/')) continue;
    out.push({ name, version: v.version ?? '', license: v.license ?? LICENCE_FROM_FILE[name] ?? '', dev: v.dev === true });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** Packages whose licence is missing, doesn't fit GPL-3.0, or is banned. */
export function badLicences(pkgs) {
  return pkgs.filter((p) => BANNED.test(p.name) || !licenceFits(p.license));
}

export function render(pkgs) {
  const row = (p) => `| ${p.name} | ${p.version} | ${p.license} |`;
  // Electron is a build dependency in the lockfile but ships inside the desktop app.
  const inApp = (p) => !p.dev || p.name === 'electron';
  const shipped = pkgs.filter(inApp);
  const dev = pkgs.filter((p) => !inApp(p));
  return [
    '# Third-party software',
    '',
    'The RavenOS app (this repo, RavenOS-Configurator; part of RavenOS) is GPL-3.0-or-later (see `LICENSE`). It uses the software below; each keeps its own licence and copyright.',
    'No code from the RatOS configurator is in this repo (its code has no licence); the app doesn’t download anything from it either. Parts of our hardware library started from its data (notes below).',
    '',
    '_The package tables are written by `node scripts/third-party.mjs` from `package-lock.json`; a test fails when they are out of date',
    'or a licence doesn’t fit GPL-3.0._',
    '',
    '## On the Pi',
    '',
    '| Project | Licence | Where | How we use it |',
    '|---|---|---|---|',
    ...PI_SIDE.map(([n, l, u, how]) => `| ${n} | ${l} | ${u} | ${how} |`),
    '',
    'Printer pictures (`library/printers/<id>/photo.png`, 17 printers; `packages/ui/src/assets/printers/voron-v01.png` is the Voron one again): taken from RatOS’s printer library, whose repository has no licence file. Kept (Q579, Q663): Rat Rig gave its printer files to the community as open source, and gave written permission for the V-Core 4/4.1 configs, names and pictures. No RatOS board picture, wiring drawing or manual is in this repo (Q210).',
    '',
    'Board photos in `library/boards/<id>/photo.png`: the makers’ and resellers’ public product pictures, cut out; the source of each is listed in `docs/l4-pictures.md`.',
    '',
    'BOOT pictures (`boot.png`) and wiring/pinout drawings (`wiring.*`) in `library/boards/<id>/`: from the board makers’ own public manuals, repositories and shop pages, with our marks on the BOOT pictures; the source of each is listed in `docs/l4-pictures.md`.',
    '',
    'Our hardware library (`library/`, Q205, Q523): many boards, printers and parts were first filled in from RatOS’s data (pins, firmware settings, sizes, limits), then checked against the makers’ own documents and written in our own format by the Raven Profiler. The texts (BOOT steps, flash notes, motor and printer descriptions) are our own (Q586).',
    '',
    'RatOS printer facts (Q109, `facts` in `library/printers/*/printer.json`): which motors run reversed, the IDEX safe distance and which end each axis homes at, per RatOS printer. These are facts about each machine, read from RatOS configurator v2.1.x’s printer templates and written down in our own format; no RatOS code or text is copied.',
    '',
    'RatOS measured driver values (Q493, `library/steppers/*.json`, presets with `"source": "ratos"`): per motor, driver type, sense resistor, voltage and current, the measured running current and the four driver values (TBL, TOFF, HEND, HSTRT), as RatOS’s configurator lists them. Numbers only, imported by `scripts/import-ratos-presets.mjs` and kept in our own format; a maker’s published values replace them when we have them. Credit: the RatOS project (https://github.com/Rat-OS/RatOS-configurator).',
    '',
    'Printer makers: thank you to all the printer makers and their open-source communities; their machines, configurations and shared knowledge make RavenOS possible. Printer, board and part names belong to their makers; we use them to say what works with RavenOS.',
    '',
    '## Tools shipped with or started by the app',
    '',
    '| Project | Licence | Where | How we use it |',
    '|---|---|---|---|',
    '| rpiboot (usbboot) | Apache-2.0 | https://github.com/raspberrypi/usbboot | Linux app: built from source in our CI (`apps/desktop/scripts/build-rpiboot.sh`, pinned commit) and shipped in `rpiboot/` with its LICENSE; opens a Compute Module’s eMMC as a drive (Q399) |',
    '| mass-storage-gadget64 boot files | Raspberry Pi firmware licence (redistribution in binary form, Raspberry Pi devices only) | https://github.com/raspberrypi/usbboot | shipped unchanged next to rpiboot with `LICENSE.firmware` (Q399) |',
    '| rpiboot_setup.exe (tool + USB driver) | Apache-2.0 + Raspberry Pi firmware licence | https://github.com/raspberrypi/usbboot/releases | Windows: not shipped; the app downloads Raspberry Pi’s official installer from GitHub and starts it once (Q398) |',
    '| Printer cover pictures (11 printers, see `packages/ui/src/assets/printers/SOURCES.md`; the Trident’s is `library/printers/voron-trident/photo.png`) | AGPL-3.0 | https://github.com/SoftFever/OrcaSlicer | unchanged 150 px PNGs from `resources/profiles/<maker>/*_cover.png`, only to show which printer is meant (Q396) |',
    '| Micron+ picture (`library/printers/micron-plus/photo.png`) | GPL-3.0 | https://github.com/PrintersForAnts/Micron | the page 1 render of `Documentation/Micron_R1_Manual_WIP.pdf` (commit 1bfffd8, © PrintersForAnts), cropped and scaled to 300 px, only to show which printer is meant |',
    '',
    `## In the app (${shipped.length} packages)`,
    '',
    '| Package | Version | Licence |',
    '|---|---|---|',
    ...shipped.map(row),
    '',
    `## Build and test tools only (${dev.length} packages, not shipped)`,
    '',
    '| Package | Version | Licence |',
    '|---|---|---|',
    ...dev.map(row),
    '',
  ].join('\n');
}

export function build(root = ROOT) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const pkgs = lockPackages(lock);
  return { pkgs, text: render(pkgs), bad: badLicences(pkgs) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { text, bad } = build();
  const file = path.join(ROOT, 'THIRD-PARTY.md');
  for (const p of bad) console.error(`licence problem: ${p.name}@${p.version}: "${p.license || 'none'}"`);
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (now !== text) console.error('THIRD-PARTY.md is out of date: run node scripts/third-party.mjs');
    process.exit(bad.length || now !== text ? 1 : 0);
  }
  fs.writeFileSync(file, text);
  console.log(`THIRD-PARTY.md written${bad.length ? ` (${bad.length} licence problems)` : ''}`);
  process.exit(bad.length ? 1 : 0);
}
