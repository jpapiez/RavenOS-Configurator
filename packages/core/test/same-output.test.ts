// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q562 same-output test (docs/design-q523-own-library.md §6 check 5): a printer's saved choices (as the app built them)
 * written from our library alone must give exactly the RavenOS.cfg and printer.cfg that RatOS's data gave
 * (fixtures/same-output, made by scripts/same-output.mjs --fixtures while we still had RatOS's data).
 * Changed since: the Voron 2.4's 0.9° X/Y motors carry their step angle in our library (L5); one name for a UART pin
 * shared by several motors; the Voron V0.1 has its maker's Z switch values;
 * the filament sensor pins are in RavenOS.cfg (2026-12-19); the Clockwork 2 is 50:10 as Voron's configs say (RatOS had the\n * Clockwork 1's 50:17, 2026-12-23).
 * voron-trident.* were made from our library when the Trident joined it (a new setup on Voron's sockets, Z switch at 120,240):
 * no RatOS output to match, they guard it against regressions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ravenFiles, type RavenSaveState } from '../src/config-save.js';
import { libraryFanChoice } from '../src/fan-profiles.js';
import { moveSlotNames, slotsOf } from '../src/motion.js';
import { FILES } from './library.js';

const FX = path.join(__dirname, 'fixtures', 'same-output');
/** The test Beacon scripts/same-output.mjs used. */
const SERIALS = ['/dev/serial/by-id/usb-Beacon_Beacon_RevH_0123456789ABCDEF-if00'];

/** The physical pin a section's step_pin is on (through the board's pin names). */
function stepPin(text: string, section: string): string | undefined {
  const pin = new RegExp(`^\\[${section}\\]\\n(?:(?!\\[).*\\n)*?step_pin: (\\S+)`, 'm').exec(text)?.[1];
  return pin && (new RegExp(`^\\s+${pin}=([^,\\s]+)`, 'm').exec(text)?.[1] ?? pin);
}

const printers = fs.readdirSync(FX).flatMap((n) => /^(.+)\.state\.json$/.exec(n)?.[1] ?? []);

describe('same output from our library as from RatOS data', () => {
  const files = FILES;
  for (const id of printers) {
    const st = JSON.parse(fs.readFileSync(path.join(FX, `${id}.state.json`), 'utf8')) as RavenSaveState;
    const sizes = fs.readdirSync(FX).flatMap((n) => new RegExp(`^${id}-(\\d+)\\.RavenOS\\.cfg$`).exec(n)?.[1] ?? []);
    for (const size of sizes) {
      it(`${id} ${size}`, () => {
        const g = ravenFiles({ files, printer: { ...st.printer, size }, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, null, st.ownIncludes ?? []);
        expect(g.ravenos.text).toBe(fs.readFileSync(path.join(FX, `${id}-${size}.RavenOS.cfg`), 'utf8'));
        expect(g.top.text).toBe(fs.readFileSync(path.join(FX, `${id}-${size}.printer.cfg`), 'utf8'));
      });
    }
  }
});

describe('a CPAP pin you set on a printer without the guide’s fan swap: the merge base keeps it (printer.cfg isn’t “changed on disk” after the save)', () => {
  it('v-core-3', () => {
    const st = JSON.parse(fs.readFileSync(path.join(FX, 'v-core-3.state.json'), 'utf8')) as RavenSaveState;
    const hw = { ...st.hw, heads: st.hw.heads.map((h, i) => (i ? h : { ...h, partFan: libraryFanChoice('CPAP-BLOWER') })) };
    const write = (disk: string | null, lastTop: string | null) =>
      ravenFiles({ files: FILES, printer: { ...st.printer, size: '300' }, hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null }, disk, st.ownIncludes ?? [], { lastTop });
    const fresh = write(null, null).top;
    const own = fresh.text.replace(/^(aliases: cpap_pin_t0=).*$/m, '$1PB0');
    expect(own).not.toBe(fresh.text);
    const saved = write(own, fresh.base).top;
    expect(saved.text).toMatch(/^aliases: cpap_pin_t0=PB0$/m);
    expect(saved.base).toMatch(/^aliases: cpap_pin_t0=PB0$/m);
  });
});

describe('filament sensor pins are in RavenOS.cfg only (user 2026-12-19)', () => {
  const st = JSON.parse(fs.readFileSync(path.join(FX, 'v-core-4-1-idex.state.json'), 'utf8')) as RavenSaveState;
  const write = (disk: string | null, lastTop: string | null = null, useOurs: string[] = []) =>
    ravenFiles({ files: FILES, printer: { ...st.printer, size: '300' }, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, disk, st.ownIncludes ?? [], { lastTop, useOurs });
  const RULE = '#'.repeat(109);
  const fresh = write(null).top.text;
  // printer.cfg as the app wrote it from 2026-12-16 to 2026-12-19
  const group = [RULE, `#${' '.repeat(46)}FILAMENT SENSOR`, RULE, '', ...[0, 1].flatMap((t) => [
    `[filament_switch_sensor toolhead_filament_sensor_t${t}]`, `switch_pin: ^toolboard_t${t}:filament_sensor_runout_pin`, '',
    `[gcode_button filament_sensor_button_t${t}]`, `pin: ^toolboard_t${t}:filament_sensor_motion_pin`, '',
  ])].join('\n');
  const led = fresh.indexOf(`${RULE}\n#${' '.repeat(45)}NEOPIXEL (RGB) LED`);
  const old = `${fresh.slice(0, led)}${group}\n${fresh.slice(led)}`;

  it('the old lines, sections and banner leave printer.cfg; nothing else changes', () => {
    expect(led).toBeGreaterThan(0);
    for (const last of [old, null]) {
      const r = write(old, last);
      expect(r.top.text).toBe(fresh);
      expect(r.notes).toEqual([]);
    }
    expect(write(fresh, fresh).top.text).toBe(fresh);
  });
  it('a pin the user changed and lines they added stay; "Use Configurator’s" takes the pin out', () => {
    const own = old.replace('switch_pin: ^toolboard_t0:filament_sensor_runout_pin', 'switch_pin: ^PG11  # my wiring').replace('pin: ^toolboard_t1:filament_sensor_motion_pin', 'pin: ^toolboard_t1:filament_sensor_motion_pin\ndebounce_delay: 0.1');
    const r = write(own, old);
    expect(r.top.text).toContain('FILAMENT SENSOR');
    expect(r.top.text).toContain('[filament_switch_sensor toolhead_filament_sensor_t0]\nswitch_pin: ^PG11  # my wiring\n');
    expect(r.top.text).toContain('[gcode_button filament_sensor_button_t1]\ndebounce_delay: 0.1\n');
    expect(r.top.text).not.toMatch(/filament_sensor_(runout|motion)_pin|sensor_t1\]|button_t0\]/);
    expect(r.notes.map((n) => `${n.kind} ${n.section} ${n.key}`)).toEqual(['kept filament_switch_sensor toolhead_filament_sensor_t0 switch_pin']);
    expect(write(own, old, ['filament_switch_sensor toolhead_filament_sensor_t0/switch_pin']).top.text).not.toContain('PG11');
    // the save after keeps the changed pin too (merge base with the app's value)
    expect(write(r.top.text, r.top.base).top.text).toBe(r.top.text);
  });
});

describe('a line the user kept stays theirs on every later save (2026-12-21, the 500)', () => {
  const st = JSON.parse(fs.readFileSync(path.join(FX, 'v-core-4-1-idex.state.json'), 'utf8')) as RavenSaveState;
  const write = (disk: string | null, lastTop: string | null = null) =>
    ravenFiles({ files: FILES, printer: { ...st.printer, size: '300' }, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, disk, st.ownIncludes ?? [], { lastTop });
  const fresh = write(null).top.text;
  const ours = /^\[stepper_y\]\n(?:(?!\[).*\n)*?position_max: (\S+)/m.exec(fresh)?.[1];
  const yours = String(Number(ours) + 10);
  const own = fresh.replace(/^(\[stepper_y\]\n(?:(?!\[).*\n)*?position_max: )\S+/m, `$1${yours}`);

  it('first save keeps it, the remembered base has the app\'s value, the second and third save keep it too', () => {
    expect(ours).toBeTruthy();
    const first = write(own, fresh);
    expect(first.top.text).toContain(`position_max: ${yours}`);
    expect(first.notes.map((n) => `${n.kind} ${n.section} ${n.key}`)).toContain('kept stepper_y position_max');
    expect(first.top.base).toContain(`position_max: ${ours}`);
    expect(first.top.base).not.toContain(`position_max: ${yours}`);
    // the save after: what the app remembered is the base, not the written text
    const second = write(first.top.text, first.top.base);
    expect(second.top.text).toBe(first.top.text);
    expect(second.notes.map((n) => `${n.kind} ${n.section} ${n.key}`)).toContain('kept stepper_y position_max');
    expect(write(second.top.text, second.top.base).top.text).toBe(first.top.text);
  });
  it('the old way (written text as the base) is what put the app\'s value back', () => {
    const first = write(own, fresh);
    expect(write(first.top.text, first.top.text).top.text).toContain(`position_max: ${ours}`);
  });
  it('nothing kept: the base is the written text', () => {
    const r = write(fresh, fresh);
    expect(r.top.base).toBe(r.top.text);
  });
});

describe('Voron V0.1: Z on its switch, or on a probe the user added', () => {
  const st = JSON.parse(fs.readFileSync(path.join(FX, 'voron-v01.state.json'), 'utf8')) as RavenSaveState;
  const write = (probe?: string) => {
    const hw = { ...st.hw, heads: st.hw.heads.map((h) => (probe ? { ...h, probe } : h)) };
    const g = ravenFiles({ files: FILES, printer: st.printer, hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, null, st.ownIncludes ?? []);
    return g.ravenos.text + g.top.text;
  };
  const z = (t: string) => [...t.matchAll(/^\[stepper_z\]\n((?:(?!\[).*\n)*)/gm)].map((m) => m[1]).join('');
  it('switch: the maker’s position_endstop', () => {
    expect(z(write())).toMatch(/^position_endstop: -0\.10?\b/m);
  });
  it('probe: no position_endstop, Klipper refuses it there', () => {
    const t = z(write('bltouch'));
    expect(t).toContain('probe:z_virtual_endstop');
    expect(t).not.toMatch(/position_endstop|second_homing_speed|homing_retract_dist/);
  });
});

describe('Q575: setups saved with the old motor slot names', () => {
  const files = FILES;
  const old = JSON.parse(fs.readFileSync(path.join(FX, '..', 'old-slot-names.json'), 'utf8')) as Record<string, Record<string, string>>;
  const def = (id: string) => JSON.parse(files[`configuration/boards/${id}/board-definition.json`]!);
  const st = JSON.parse(fs.readFileSync(path.join(FX, 'v-core-4.state.json'), 'utf8')) as RavenSaveState;
  const saved = (id: string) => slotsOf(Object.fromEntries(Object.entries(old[id]!).map(([k, p]) => [k, { title: k, step_pin: p }])));
  const on = (slots: (string | null)[]) => slots.map((slot) => ({ ...st.motors[0]!, slot }));

  it('every renamed board is covered, and only those', () => {
    const renamed = Object.keys(files).flatMap((f) => /^configuration\/boards\/([^/]+)\/board-definition\.json$/.exec(f)?.[1] ?? []).filter((id) => Object.values(def(id).motorSlots ?? {}).some((s) => (s as { was?: string }).was));
    expect(renamed.sort()).toEqual(Object.keys(old).sort());
  });
  for (const [id, slots] of Object.entries(old)) {
    it(`${id}: every old name lands on the same step pin, once, also on an extra board`, () => {
      const now = slotsOf(def(id).motorSlots);
      const r = moveSlotNames(on(Object.keys(slots)), [{ saved: saved(id), now }]);
      expect(r.cleared).toEqual([]);
      expect(r.motors.map((m) => def(id).motorSlots[m.slot!].step_pin)).toEqual(Object.values(slots));
      const x = moveSlotNames(on(Object.keys(slots).map((k) => `1:${k}`)), [{ now: [] }, { saved: saved(id), now }]);
      expect(x.motors.map((m) => def(id).motorSlots[m.slot!.replace('1:', '')].step_pin)).toEqual(Object.values(slots));
    });
  }
  for (const id of ['btt-manta-m8p', 'btt-kraken']) {
    it(`${id}: the config written from an old setup keeps every motor on its connector`, () => {
      const names = Object.keys(old[id]!);
      let n = 0;
      const was = st.motors.map((m) => (m.slot === 'toolboard' ? m : { ...m, slot: names[n++]! }));
      const { motors } = moveSlotNames(was, [{ saved: saved(id), now: slotsOf(def(id).motorSlots) }]);
      const g = ravenFiles({ files, printer: st.printer, hw: st.hw, motors, main: { id }, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, null, []);
      const text = g.ravenos.text + g.top.text;
      for (const m of was) if (m.slot !== 'toolboard') expect([m.axis, stepPin(text, `stepper_${m.axis}`)]).toEqual([m.axis, old[id]![m.slot!]]);
    });
  }
});

describe('CPAP BLOWER in a whole save (Q619)', () => {
  const name = printers.find((n) => /idex/.test(n))!;
  const st = JSON.parse(fs.readFileSync(path.join(FX, `${name}.state.json`), 'utf8')) as RavenSaveState & { printer: { id: string; size: string } };
  const save = (hotendFan: string, disk: string | null = null) => {
    const hw = { ...st.hw, heads: st.hw.heads.map((h, i) => ({ ...h, partFan: 'fan:CPAP-BLOWER', ...(i === 0 ? { hotendFan } : {}) })) };
    return ravenFiles({ files: FILES, printer: st.printer, hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: SERIALS, canInterface: st.canInterface, editable: false, autotune: null, motorMap: st.motorMap, guidePins: st.guidePins }, disk, [], { lastTop: disk });
  };
  it('every cpap pin name RavenOS.cfg uses has a live pin in printer.cfg, so Klipper starts', () => {
    const g = save('2pin-toolboard');
    expect(g.ravenos.text).toContain('pin: cpap_pin_t0');
    expect(g.ravenos.text).toContain('pin: cpap_pin_t1');
    expect(g.top.text).toMatch(/^aliases: cpap_pin_t0=P\w+$/m);
    expect(g.top.text).toMatch(/^aliases: cpap_pin_t1=P\w+$/m);
    const again = save('2pin-toolboard', g.top.text);
    expect(again.top.text).toBe(g.top.text);
    expect(again.ravenos.text).toBe(g.ravenos.text);
  });
  it('your own pins stay the only ones, also when the comment above them was rewritten (the 500, 2026-12-20)', () => {
    const g = save('2pin-toolboard');
    const mine = g.top.text
      .replace(/^# CPAP BLOWER:.*$/m, '# my blowers')
      .replace(/\[board_pins cpap_t0\][\s\S]*?aliases: cpap_pin_t1=\w+/, '[board_pins cpap]\naliases: cpap_pin_t0=PE5, cpap_pin_t1=PA8');
    const next = save('2pin-toolboard', mine);
    expect(next.top.text).toBe(mine);
    expect(next.ravenos.text).toBe(g.ravenos.text);
  });
  it('T1\'s port taken by a hotend fan on the main board: its blower is left out', () => {
    const g = save('2pin');
    expect(g.ravenos.text).toContain('pin: cpap_pin_t0');
    expect(g.ravenos.text).not.toContain('cpap_pin_t1');
    expect(g.top.text).toContain('#aliases: cpap_pin_t1=?');
  });
});
