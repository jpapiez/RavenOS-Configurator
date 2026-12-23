// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q493 (design-performance-mode §4.5): RatOS's measured driver values → our motor library, numbers only, credited in
// THIRD-PARTY.md. Re-runnable: a motor's old "ratos" rows are replaced, its maker rows are kept and win.
//   node scripts/import-ratos-presets.mjs ../old/R3DTechOS-configurator
// Then regenerates packages/core/src/library-steppers.ts from library/steppers/*.json.
//
// RatOS keys a preset on the driver TYPE plus sense resistor (TMC2240: type only); we key on the driver id, so each preset
// becomes one row per driver of ours with that type and sense resistor.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORK = process.argv[2];
if (!FORK) throw new Error('usage: node scripts/import-ratos-presets.mjs <fork folder>');
const LIB = path.join(ROOT, 'library/steppers');

/** The array literal after `.parse([` in one of the fork's data files (plain data). */
const arr = (file) => {
  const s = fs.readFileSync(file, 'utf8');
  const i = s.indexOf('.parse([');
  let d = 0;
  const j = i + 7;
  for (let k = j; k < s.length; k++) {
    if (s[k] === '[') d++;
    else if (s[k] === ']') { d--; if (!d) return Function('return ' + s.slice(j, k + 1))(); }
  }
  throw new Error('no data array in ' + file);
};

const drivers = arr(path.join(FORK, 'src/data/drivers.ts'));
const steppers = arr(path.join(FORK, 'src/data/steppers.ts'));
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-6;
const key = (p) => `${p.driver}|${p.voltage}|${Math.round(p.current * 100)}`;

let motors = 0, rows = 0;
for (const s of steppers) {
  if (!s.presets?.length) continue;
  const ratos = [];
  for (const p of s.presets) {
    const fits = drivers.filter((d) => d.type === p.driver && (p.driver === 'TMC2240' || same(d.senseResistor, p.sense_resistor)));
    for (const d of fits) {
      if (!d.voltages.includes(p.voltage)) continue;
      ratos.push({
        driver: d.id,
        voltage: p.voltage,
        current: p.run_current,
        label: 'Measured',
        registers: { tbl: p.driver_TBL, toff: p.driver_TOFF, hend: p.driver_HEND, hstrt: p.driver_HSTRT },
        source: 'ratos',
      });
    }
  }
  const file = path.join(LIB, `${s.id}.json`);
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const maker = (old?.presets ?? []).filter((p) => p.source !== 'ratos');
  // The maker's values win (Q493): a RatOS row for a driver/voltage/current the maker already gives driver values for is left out.
  const taken = new Set(maker.filter((p) => p.registers).map(key));
  const add = ratos.filter((p) => !taken.has(key(p))).sort((a, b) => a.driver.localeCompare(b.driver) || a.voltage - b.voltage || a.current - b.current);
  const out = old
    ? { ...old, presets: [...maker, ...add] }
    : { id: s.id, title: s.title, maxPeakCurrent: s.maxPeakCurrent, presets: add, raven: { library: true, credit: 'Driver values: RatOS (measured presets)' } };
  fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
  motors++;
  rows += add.length;
}
console.log(`${motors} motors, ${rows} RatOS rows`);

// library-steppers.ts, sorted by id (same layout the Raven Profiler writes).
const list = fs.readdirSync(LIB).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(LIB, f), 'utf8')));
const lines = list.sort((a, b) => a.id.localeCompare(b.id)).map((x) => `  ${JSON.stringify(x)},`);
fs.writeFileSync(
  path.join(ROOT, 'packages/core/src/library-steppers.ts'),
  [
    '// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd',
    '// Our library\'s motors (library/steppers/*.json), written by the Raven Profiler\'s "Add to our library". Regenerate, don\'t edit.',
    "import type { MotorStepper } from './motion.js';",
    '',
    `export const LIBRARY_STEPPERS: MotorStepper[] = [\n${lines.join('\n')}\n];`,
    '',
  ].join('\n'),
);
console.log(`library-steppers.ts: ${list.length} motors`);
