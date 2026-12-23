// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Voron Trident (2026-12-23): a new setup from its library defaults gets Voron's sockets, Z homing on the Z switch and the
 * maker's Z tilt geometry, limits and motor values (VoronDesign/Voron-Trident@7fcb325, Firmware/Octopus).
 */
import { describe, expect, it } from 'vitest';
import { ravenFiles, type RavenSaveState } from '../src/config-save.js';
import { buildChecks } from '../src/build-check.js';
import { slotLookup } from '../src/config-writer.js';
import { fromPrinterDefaults } from '../src/hardware.js';
import { hwDefaultsFromData, hwListsFromData } from '../src/hw-lists.js';
import { motorsFromDefaults } from '../src/motion.js';
import { defaultSockets, guideSlots } from '../src/wiring.js';
import { FILES } from './library.js';

const ID = 'voron-trident';
const AXES = ['x', 'y', 'z', 'z1', 'z2', 'extruder'];
const SWITCH_AT = '120,240';

/** A new Trident setup on its default board (an Octopus 1.1): Klipper's config has no steppers yet, so the guide's sockets. */
function newSetup(size: string, hwChange: Partial<RavenSaveState['hw']> = {}): RavenSaveState {
  const d = hwDefaultsFromData(FILES, ID) as { rails: { axis: string }[]; board: string };
  const axes = d.rails.map((r) => r.axis);
  const { slots, map } = defaultSockets({ guide: guideSlots(d, d.board, axes), board: slotLookup(FILES, d.board, axes, false), printer: 'none' });
  const motors = motorsFromDefaults(d.rails, { toolboards: [null], toolboardDrivers: [undefined], slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v ?? undefined])), idex: false, performanceMode: false });
  return { printer: { id: ID, size }, hw: { ...fromPrinterDefaults(d, ['T0']), ...hwChange }, motors, main: { id: d.board }, toolboards: [null], motorMap: map } as RavenSaveState;
}

function write(st: RavenSaveState): string {
  const g = ravenFiles({ files: FILES, printer: st.printer, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: [], editable: false, autotune: null, ...(st.motorMap ? { motorMap: st.motorMap } : {}) }, null, []);
  return `${g.ravenos.text}\n${g.top.text}`;
}

/** The options of a section, the last one written wins (as in Klipper). */
function sec(text: string, name: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = new RegExp(`^\\[${name.replace(/[[\]]/g, '\\$&')}\\]\\n((?:(?!\\[).*\\n?)*)`, 'gm');
  for (const m of text.matchAll(re)) {
    let key = '';
    for (const line of m[1]!.split('\n')) {
      const kv = /^([a-z0-9_]+)\s*[:=]\s*(.*)$/i.exec(line);
      if (kv) out[(key = kv[1]!)] = kv[2]!.replace(/\s+#.*$/, '').trim();
      else if (key && /^\s+\S/.test(line)) out[key] = `${out[key]}\n${line.trim()}`.trim();
    }
  }
  return out;
}

// Trident_Octopus_Config.cfg [z_tilt], per build size
const TILT: Record<string, { z_positions: string; points: string }> = {
  '250': { z_positions: '-66,11\n125,302\n316,11', points: '30,5\n125,195\n220,5' },
  '300': { z_positions: '-66,11\n150,352\n366,11', points: '30,5\n150,245\n270,5' },
  '350': { z_positions: '-66,11\n175,402\n416,11', points: '30,5\n175,295\n320,5' },
};

describe('Voron Trident: a new setup', () => {
  it('starts with Z on the switch (no X,Y yet); the V2.4 still starts on the probe', () => {
    const hw = fromPrinterDefaults(hwDefaultsFromData(FILES, ID), ['T0']);
    expect(hw.zHome).toBe('switch');
    expect(hw.zSwitchXY).toBeUndefined();
    expect(hw.heads[0]!.probe).toBe('voron-inductive');
    expect(fromPrinterDefaults(hwDefaultsFromData(FILES, 'voron-v24'), ['T0']).zHome).toBeUndefined();
  });
  it('gets Voron’s sockets on an Octopus, a Manta M8P and a Kraken; none for the SKR 1.4 (Z on an EXP-MOT)', () => {
    const d = hwDefaultsFromData(FILES, ID);
    expect(newSetup('250').motorMap).toBe('guide');
    expect(Object.fromEntries(newSetup('250').motors.map((m) => [m.axis, m.slot]))).toEqual({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR2', z1: 'MOTOR3', z2: 'MOTOR4', extruder: 'MOTOR6' });
    expect(guideSlots(d, 'btt-manta-m8p-20', AXES)).toEqual({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR2', z1: 'MOTOR4', z2: 'MOTOR5', extruder: 'MOTOR7' });
    expect(guideSlots(d, 'btt-kraken', AXES)).toEqual({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR4', z1: 'MOTOR5', z2: 'MOTOR6', extruder: 'MOTOR2' });
    expect(guideSlots(d, 'btt-skr-14', AXES)).toBeNull();
  });
  it('the build check names Voron’s map and refuses the Z switch until you enter its X,Y', () => {
    const st = newSetup('250');
    const checks = buildChecks(FILES, st, write(st));
    const sockets = checks.find((c) => c.id === 'sockets')!.lines;
    expect(sockets[0]).toBe('Socket map: Voron build guide (VoronDesign/Voron-Trident@7fcb325)');
    expect(sockets.some((l) => /guide puts/.test(l))).toBe(false);
    expect(checks.find((c) => c.id === 'probe')!.wrong).toEqual(['Z homes on a switch: enter where the nozzle sits over it (X,Y) in Hardware.']);
    const ok = newSetup('250', { zSwitchXY: SWITCH_AT });
    const probe = buildChecks(FILES, ok, write(ok)).find((c) => c.id === 'probe')!;
    expect(probe.wrong).toBeUndefined();
    expect(probe.lines).toContain('Z homes on a switch with the nozzle at 120,240 ([gcode_macro RavenOS] variable_safe_home_x/y) · position_endstop -0.5');
    expect(probe.lines).toContain('Before the first print: run Z_ENDSTOP_CALIBRATE (position_endstop -0.5 is only the build guide’s starting value)');
  });
});

describe('Voron Trident from its library defaults', () => {
  for (const [size, tilt] of Object.entries(TILT)) {
    it(`${size}: Z on the switch, Voron's Z tilt, limits and directions, probing on the bed`, () => {
      const t = write(newSetup(size, { zSwitchXY: SWITCH_AT }));
      expect(sec(t, 'z_tilt')).toMatchObject({ ...tilt, speed: '200', horizontal_move_z: '10', retries: '5', retry_tolerance: '0.0075' });
      expect(t).not.toMatch(/^\[quad_gantry_level\]/m);
      expect(t).not.toMatch(/^\[safe_z_home\]/m);
      expect(t).not.toContain('probe:z_virtual_endstop');
      for (const a of ['x', 'y']) expect(sec(t, `stepper_${a}`)).toMatchObject({ dir_pin: `!${a}_dir_pin`, position_min: '0', position_max: size, position_endstop: size, homing_positive_dir: 'true', homing_speed: '25', rotation_distance: '40' });
      expect(sec(t, 'stepper_z')).toMatchObject({ endstop_pin: 'z_endstop_pin', position_endstop: '-0.5', position_min: '-2.5', position_max: '250', homing_speed: '8', second_homing_speed: '3', homing_retract_dist: '3', rotation_distance: '8' });
      for (const z of ['z', 'z1', 'z2']) {
        expect(sec(t, `stepper_${z}`).rotation_distance, z).toBe('8');
        expect(sec(t, `stepper_${z}`).gear_ratio, z).toBeUndefined();
        expect(sec(t, `stepper_${z}`).dir_pin, z).not.toMatch(/^!/);
        expect(sec(t, `tmc2209 stepper_${z}`).run_current, z).toBe('0.6');
      }
      expect(sec(t, 'gcode_macro RavenOS')).toMatchObject({ variable_safe_home_x: '120', variable_safe_home_y: '240' });
      expect(sec(t, 'probe')).toMatchObject({ pin: '~!probe_pin', x_offset: '0', y_offset: '25.0', speed: '10.0', samples: '3', samples_result: 'median', sample_retract_dist: '3.0', samples_tolerance: '0.006', samples_tolerance_retries: '3' });
      // Every levelling point lands the probe on the bed (Klipper probes at the nozzle point plus the offset).
      for (const p of tilt.points.split('\n')) {
        const [x, y] = p.split(',').map(Number);
        expect(y! + 25).toBeLessThanOrEqual(Number(size));
        expect(x).toBeGreaterThanOrEqual(0);
      }
      expect(sec(t, 'heater_bed')).toMatchObject({ max_power: '0.6', max_temp: '120', pid_kp: '58.437' });
      expect(sec(t, 'printer')).toMatchObject({ max_velocity: '300', max_accel: '3000', max_z_velocity: '15', max_z_accel: '350' });
      // Stealthburner / Clockwork 2: 50:10 (Voron's config; 50:17 is the Clockwork 1)
      expect(sec(t, 'extruder')).toMatchObject({ gear_ratio: '50:10', rotation_distance: '22.6789511' });
      expect(sec(t, 'tmc2209 extruder').run_current).toBe('0.5');
    });
  }
  it('Z back on the probe: the probe’s virtual endstop and no switch values', () => {
    const t = write(newSetup('300', { zHome: 'probe' }));
    expect(sec(t, 'stepper_z')).toMatchObject({ endstop_pin: 'probe:z_virtual_endstop', rotation_distance: '8', position_min: '-2.5' });
    expect(sec(t, 'stepper_z').position_endstop).toBeUndefined();
    expect(sec(t, 'gcode_macro RavenOS').variable_safe_home_x).toBeUndefined();
  });
});

describe('Voron Trident: the inductive probe on Voron’s port per board, and the guide’s bed SSR', () => {
  const on = (board: string) => {
    const st = newSetup('250', { zSwitchXY: SWITCH_AT });
    return { ...st, main: { id: board } } as RavenSaveState;
  };
  it('Voron’s probe pin on the Octopus Pro, M8P and Kraken; the board’s PROBE port name on the Octopus 1.1', () => {
    expect(sec(write(on('btt-octopus-11')), 'probe').pin).toBe('~!probe_pin');
    expect(sec(write(on('btt-octopus-pro-h723')), 'probe').pin).toBe('~!PC5');
    expect(sec(write(on('btt-manta-m8p-11')), 'probe').pin).toBe('PC0');
    expect(sec(write(on('btt-manta-m8p-20')), 'probe').pin).toBe('PF1');
    expect(sec(write(on('btt-kraken')), 'probe').pin).toBe('~!PD11');
  });
  it('names the board’s connector for the probe: in the Hardware list and in the probe check', () => {
    const probes = (board: string) => (hwListsFromData(FILES, { controlboard: board }).probes as { id: string; title: string }[]).find((p) => p.id === 'voron-inductive')!.title;
    expect(probes('btt-manta-m8p-20')).toBe('Voron Inductive Probe (Trident) · M4-STOP port');
    expect(probes('btt-kraken')).toBe('Voron Inductive Probe (Trident) · IND-DET port');
    expect(probes('btt-octopus-11')).toBe('Voron Inductive Probe (Trident) · PROBE port');
    // a board Voron's files don't name: no connector
    expect(probes('btt-octopus-max-ez')).toBe('Voron Inductive Probe (Trident)');
    const st = on('btt-manta-m8p-20');
    const lines = buildChecks(FILES, st, write(st)).find((c) => c.id === 'probe')!.lines;
    expect(lines.find((l) => /connector/.test(l))).toMatch(/^Plug the Voron Inductive Probe \(Trident\) into the M4-STOP connector on .*M8P/);
    // a kept config reading the probe elsewhere (BTT's PD8, a toolboard): the guide's wiring, not an instruction
    for (const used of ['PD8', 'toolboard_t0:probe_pin']) {
      const l = buildChecks(FILES, st, `${write(st)}\n[probe]\npin: ${used}\n`).find((c) => c.id === 'probe')!.lines;
      expect(l.some((x) => /^Plug the/.test(x))).toBe(false);
      expect(l.find((x) => /connector/.test(x))).toMatch(new RegExp(`^The guide wires the Voron Inductive Probe \\(Trident\\) to the M4-STOP connector on .*M8P.* \\(PF1\\); this config reads it on ${used}`));
    }
    // on T0's toolboard the Hardware list names no main-board connector
    const o11 = on('btt-octopus-11');
    expect(buildChecks(FILES, o11, write(o11)).find((c) => c.id === 'probe')!.lines.find((x) => /connector/.test(x))).toMatch(/^Plug the Voron Inductive Probe \(Trident\) into the PROBE connector on /);
    // a kept config that renames the alias: the PROBE connector is still PB7 on the board
    const remapped = write(o11).replace(/probe_pin\s*=\s*PB7/, 'probe_pin=PG15');
    expect(remapped).not.toBe(write(o11));
    const rl = buildChecks(FILES, o11, remapped).find((c) => c.id === 'probe')!.lines;
    expect(rl.some((x) => /^Plug the/.test(x))).toBe(false);
    expect(rl.find((x) => /connector/.test(x))).toMatch(/to the PROBE connector on .* \(PB7\); this config reads it on ~!probe_pin = PG15/);
    const onEbb = (hwListsFromData(FILES, { controlboard: 'btt-manta-m8p-20', toolheads: [{ toolNumber: 0, toolboard: 'btt-ebb36-12' }] }).probes as { id: string; title: string }[]).find((p) => p.id === 'voron-inductive')!;
    expect(onEbb.title).toBe('Voron Inductive Probe (Trident)');
  });
  it('a board override only replaces a pin: a non-pin option or a non-pin value keeps the probe file’s', () => {
    const f = 'configuration/z-probe/voron-inductive.cfg';
    const text = FILES[f]!.replace('"btt-kraken":{"probe.pin":"~!PD11"}', '"btt-kraken":{"probe.pin":"~!PD11","probe.speed":"99","probe.activate_gcode":"M112"}');
    expect(text).not.toBe(FILES[f]);
    const files = { ...FILES, [f]: text };
    const st = on('btt-kraken');
    const g = ravenFiles({ files, printer: st.printer, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: [], editable: false, autotune: null }, null, []);
    const p = sec(`${g.ravenos.text}\n${g.top.text}`, 'probe');
    expect(p.pin).toBe('~!PD11');
    expect(p.speed).toBe('10.0');
    expect(p.activate_gcode).toBeUndefined();
    const bad = { ...FILES, [f]: FILES[f]!.replace('"btt-kraken":{"probe.pin":"~!PD11"}', '"btt-kraken":{"probe.pin":"M112"}') };
    const g2 = ravenFiles({ files: bad, printer: st.printer, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: [], editable: false, autotune: null }, null, []);
    expect(sec(`${g2.ravenos.text}\n${g2.top.text}`, 'probe').pin).toBe('~!probe_pin');
  });
  it('the heater check says where Voron’s guide puts the bed SSR when this config heats another pin (RatOS’s map)', () => {
    const st = { ...on('btt-octopus-11'), motorMap: 'board' as const };
    const t = write(st);
    expect(sec(t, 'heater_bed').heater_pin).toBe('heater_bed_heating_pin');
    const lines = buildChecks(FILES, st, t).find((c) => c.id === 'heaters')!.lines;
    expect(lines).toContain('Voron’s guide wires the bed’s SSR to PA3 (HE1); this config heats the bed on PA1. Plug the SSR into the output for PA1, or change heater_pin.');
    const m8p20 = { ...on('btt-manta-m8p-20'), motorMap: 'board' as const };
    expect(buildChecks(FILES, m8p20, write(m8p20)).find((c) => c.id === 'heaters')!.lines).toContain('Voron’s guide wires the bed’s SSR to PA1 (HE1); this config heats the bed on PF5. Plug the SSR into the output for PF5, or change heater_pin.');
    // the guide's own pin on RatOS's map: no line
    expect(buildChecks(FILES, st, `${t}\n[heater_bed]\nheater_pin: PA3\n`).find((c) => c.id === 'heaters')!.lines.some((l) => /SSR/.test(l))).toBe(false);
  });
  it('on Voron’s map the bed heats on the guide’s SSR output, and the heater check names it', () => {
    const outs: [string, string, string][] = [
      ['btt-octopus-11', 'PA3', 'Bed heater: PA3 is the HE1 output on Octopus V1.1 F446. It drives the bed’s SSR (Voron’s guide): the SSR’s control wire goes there, the bed heater on the SSR.'],
      ['btt-manta-m8p-11', 'PB5', 'Bed heater: PB5 is the HE1 output on Manta M8P v1.1. It drives the bed’s SSR (Voron’s guide): the SSR’s control wire goes there, the bed heater on the SSR.'],
      ['btt-manta-m8p-20', 'PA1', 'Bed heater: PA1 is the HE1 output on Manta M8P v2.0. It drives the bed’s SSR (Voron’s guide): the SSR’s control wire goes there, the bed heater on the SSR.'],
      ['btt-kraken', 'PF7', 'Bed heater: PF7 is the HE1 output on Kraken. It drives the bed’s SSR (Voron’s guide): the SSR’s control wire goes there, the bed heater on the SSR.'],
    ];
    for (const [board, pin, line] of outs) {
      const st = on(board);
      const t = write(st);
      expect(sec(t, 'heater_bed').heater_pin, board).toBe(pin);
      const heaters = buildChecks(FILES, st, t).find((c) => c.id === 'heaters')!.lines;
      expect(heaters, board).toContain(line);
      expect(heaters.some((l) => /this config heats the bed on/.test(l)), board).toBe(false);
    }
    // a kept config back on BED_OUT: the guide's output next to the pin it heats
    const st = on('btt-octopus-11');
    expect(buildChecks(FILES, st, `${write(st)}\n[heater_bed]\nheater_pin: heater_bed_heating_pin\n`).find((c) => c.id === 'heaters')!.lines).toContain('Voron’s guide wires the bed’s SSR to PA3 (HE1); this config heats the bed on PA1. Plug the SSR into the output for PA1, or change heater_pin.');
  });
  it('on Voron’s map Z homes on the guide’s Z endstop pin (Kraken MIN3 PF1, M8P with its pull-up); RatOS’s map keeps the board’s', () => {
    const d = hwDefaultsFromData(FILES, ID) as { rails: { axis: string }[] };
    // the motors on the board's guide sockets (the Kraken's Z on MOTOR4, whose endstop isn't MIN3)
    const onGuide = (board: string): RavenSaveState => {
      const slots = guideSlots(d, board, AXES)!;
      const motors = motorsFromDefaults(d.rails, { toolboards: [null], toolboardDrivers: [undefined], slots, idex: false, performanceMode: false });
      return { ...on(board), motors };
    };
    const z = (board: string, map: 'guide' | 'board') => sec(write({ ...onGuide(board), motorMap: map }), 'stepper_z').endstop_pin;
    expect(z('btt-kraken', 'guide')).toBe('PF1');
    expect(z('btt-kraken', 'board')).toBe('z_endstop_pin');
    // the guide's pin under the board's own name for it, with the guide's pull-up
    expect(z('btt-manta-m8p-20', 'guide')).toBe('^z0_endstop_pin');
    expect(z('btt-manta-m8p-20', 'board')).toBe('z0_endstop_pin');
    expect(z('btt-octopus-11', 'guide')).toBe('z_endstop_pin');
  });
  it('the guide leaves the Octopus probe pin and the Octopus Pro 1.1 open: said in the checks, not picked', () => {
    const lines = (board: string, id: 'probe' | 'heaters', map: 'guide' | 'board' = 'guide') => {
      const st = { ...on(board), motorMap: map };
      return buildChecks(FILES, st, write(st)).find((c) => c.id === id)!.lines;
    };
    const open = (l: string[]) => l.filter((x) => x.startsWith('Open in Voron’s guide: '));
    expect(open(lines('btt-octopus-11', 'probe'))).toEqual([expect.stringMatching(/leaves the probe pin to you on the Octopus: ~!PB7 .*PG15 .*~!PC5 .*RavenOS doesn’t pick one for you/)]);
    expect(open(lines('btt-octopus-pro-446', 'heaters'))).toEqual([expect.stringMatching(/an Octopus Pro 1\.1 .*PA0 .*PA2/)]);
    expect(open(lines('btt-octopus-pro-h723-11', 'heaters'))).toEqual([]);
    expect(open(lines('btt-kraken', 'probe'))).toEqual([]);
    expect(open(lines('btt-octopus-11', 'probe', 'board'))).toEqual([]);
    // the probe pin stays the probe part's own
    expect(sec(write(on('btt-octopus-11')), 'probe').pin).toBe('~!probe_pin');
  });
});
