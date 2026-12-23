// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * PrintersForAnts Micron+ (2026-12-23): the config written from its library defaults carries the maker's levelling
 * geometry, limits and motor values (pinned sources in printer.json and the probe file).
 */
import { describe, expect, it } from 'vitest';
import { boardLinks, ravenFiles } from '../src/config-save.js';
import { slotLookup } from '../src/config-writer.js';
import { fromPrinterDefaults } from '../src/hardware.js';
import { hwDefaultsFromData } from '../src/hw-lists.js';
import { motorsFromDefaults } from '../src/motion.js';
import { buildChecks, checksKey, unconfirmed } from '../src/build-check.js';
import { zDriveOf, zDrivesFor } from '../src/z-drive.js';
import { addonScriptResult, PROBE_ADDONS, willInstall } from '../src/addons.js';
import { FILES } from './library.js';

function write(id: string, size: string, hotend?: string, zDrive?: string, probe?: string): string {
  const d = hwDefaultsFromData(FILES, id) as { toolheads: { toolboard?: string }[]; rails: { axis: string }[]; board: string };
  const tb = d.toolheads[0]?.toolboard ?? null;
  const tbDriver = tb ? (JSON.parse(FILES[`configuration/boards/${tb}/board-definition.json`]!).integratedDrivers?.extruder as string) : undefined;
  const slots = Object.fromEntries(Object.entries(slotLookup(FILES, d.board, d.rails.map((r) => r.axis), false)).map(([k, v]) => [k, v ?? undefined]));
  const motors = motorsFromDefaults(d.rails, { toolboards: [tb], toolboardDrivers: [tbDriver], slots, idex: false, performanceMode: false });
  const hw = fromPrinterDefaults(d, ['T0']);
  if (hotend) hw.heads[0]!.hotend = hotend;
  if (zDrive) hw.zDrive = zDrive;
  if (probe) hw.heads[0]!.probe = probe;
  const g = ravenFiles(
    {
      files: FILES,
      printer: { id, size },
      hw,
      motors,
      main: { id: d.board },
      toolboards: [tb ? { id: tb, bus: 'USB', path: `/dev/serial/by-id/usb-Klipper_rp2040_${tb}-if00` } : null],
      serials: ['/dev/serial/by-id/usb-Beacon_Beacon_RevH_FC1-if00', '/dev/serial/by-id/usb-cartographer_cartographer_42-if00'],
      editable: false,
      autotune: null,
    },
    null,
    [],
  );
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

describe('PrintersForAnts Micron+ from its library defaults', () => {
  it('has no hotend picked: the kit has none, so you pick one and nothing is written before that', () => {
    const d = hwDefaultsFromData(FILES, 'micron-plus') as { toolheads: unknown[] };
    expect(fromPrinterDefaults(d, ['T0']).heads[0]!.hotend).toBeUndefined();
    expect(() => write('micron-plus', '180')).toThrow(/T0 has no hotend/);
  });
  const t = write('micron-plus', '180', 'dragon-high-flow');
  it('quad gantry level with the 180 build’s corners and points', () => {
    expect(sec(t, 'quad_gantry_level')).toMatchObject({
      gantry_corners: '-60.2,-10.4\n244.1,234.5',
      points: '13,1\n13,140\n160,140\n160,1',
      retries: '5',
      retry_tolerance: '0.0075',
      max_adjust: '10',
    });
    expect(t).not.toMatch(/^\[z_tilt\]/m);
  });
  it('the 180 build’s limits and the maker’s directions', () => {
    expect(sec(t, 'stepper_x')).toMatchObject({ dir_pin: '!x_dir_pin', position_min: '0', position_max: '173', position_endstop: '173', rotation_distance: '32', endstop_pin: 'toolboard_t0:x_endstop_pin' });
    expect(sec(t, 'stepper_y')).toMatchObject({ dir_pin: '!y_dir_pin', position_min: '0', position_max: '190', position_endstop: '190', rotation_distance: '32' });
    expect(sec(t, 'stepper_z')).toMatchObject({ dir_pin: '!z0_dir_pin', endstop_pin: 'probe:z_virtual_endstop', position_min: '-5', position_max: '165' });
    expect(['z1', 'z2', 'z3'].map((z) => sec(t, `stepper_${z}`).dir_pin)).toEqual(['z1_dir_pin', '!z2_dir_pin', 'z3_dir_pin']);
  });
  it('Z travels 8 mm per motor turn (32 mm pulley through 64:16), on every Z motor', () => {
    for (const z of ['z', 'z1', 'z2', 'z3']) {
      const s = sec(t, `stepper_${z}`);
      const ratio = s.gear_ratio ? s.gear_ratio.split(':').map(Number).reduce((a, b) => a / b) : 1;
      expect(Number(s.rotation_distance) / ratio, z).toBe(8);
    }
  });
  it('Z drive: the kits’ Nema 17 belt drive by default; G2Z (Galileo 2 gearboxes) as its maker publishes it, 180 only', () => {
    expect(fromPrinterDefaults(hwDefaultsFromData(FILES, 'micron-plus'), ['T0']).zDrive).toBe('nema-17');
    const g = write('micron-plus', '180', 'dragon-high-flow', 'g2z');
    for (const z of ['z', 'z1', 'z2', 'z3']) {
      expect(sec(g, `stepper_${z}`), z).toMatchObject({ rotation_distance: '4.444444', microsteps: '32' });
      // Galileo 2's README: rotation_distance 40 with gear_ratio 9:1, written as the one effective value.
      expect(Math.abs(Number(sec(g, `stepper_${z}`).rotation_distance) - 40 / 9)).toBeLessThan(1e-6);
      expect(sec(g, `stepper_${z}`).gear_ratio).toBeUndefined();
    }
    const p = JSON.parse(FILES['configuration/printers/micron-plus/printer-definition.json']!);
    expect(zDrivesFor(p.zDrives, '180').map((d) => d.id)).toEqual(['nema-17', 'g2z']);
    expect(zDrivesFor(p.zDrives, '120').map((d) => d.id)).toEqual(['nema-17']);
    expect(() => zDriveOf(FILES, { id: 'micron-plus', size: '120' }, 'g2z')).toThrow(/isn’t made for the 120 build/);
    expect(zDriveOf(FILES, { id: 'micron-plus', size: '180' }, undefined)?.id).toBe('nema-17'); // saved progress from before the choice
  });
  it('the Z drive build check names the drive and its maker’s own form', () => {
    const st = { printer: { id: 'micron-plus', size: '180' }, main: { id: 'ldo-leviathan-12' }, motors: [], hw: { heads: [], zDrive: 'g2z' } };
    const lines = buildChecks(FILES, st, write('micron-plus', '180', 'dragon-high-flow', 'g2z')).find((c) => c.id === 'zdrive')!.lines;
    expect(lines[0]).toBe('Z drive: G2Z (Galileo 2 Z gearboxes, an official PrintersForAnts R1 Z-drive option) · as its maker writes it: rotation_distance 40 with gear_ratio 9:1');
    expect(lines[1]).toMatch(/^\[stepper_z\] rotation_distance 4\.444444 · microsteps 32/);
  });
  it('the save refuses a Z stepper whose distance per motor turn isn’t the picked drive’s (a kept gear_ratio counts it twice)', () => {
    const st = { printer: { id: 'micron-plus', size: '180' }, main: { id: 'ldo-leviathan-12' }, motors: [], hw: { heads: [], zDrive: 'g2z' } };
    const g = write('micron-plus', '180', 'dragon-high-flow', 'g2z');
    expect(buildChecks(FILES, st, g).find((c) => c.id === 'zdrive')!.wrong).toBeUndefined();
    // The maker's form (40 with 9:1) is the same drive: accepted.
    const maker = `${g}\n[stepper_z1]\nrotation_distance: 40\ngear_ratio: 9:1\n`;
    expect(buildChecks(FILES, st, maker).find((c) => c.id === 'zdrive')!.wrong).toBeUndefined();
    // A retained gear_ratio next to the generated effective value: 1/9 of the travel on that motor.
    const kept = `${g}\n[stepper_z2]\ngear_ratio: 9:1\n`;
    const checks = buildChecks(FILES, st, kept);
    const z = checks.find((c) => c.id === 'zdrive')!;
    expect(z.wrong).toHaveLength(1);
    expect(z.wrong![0]).toMatch(/^\[stepper_z2\] moves 0\.4938 mm per motor turn; the G2Z .* moves 4\.4444 mm/);
    expect(z.lines.some((l) => l.startsWith('Wrong: [stepper_z2]'))).toBe(true);
    expect(unconfirmed(checks, checksKey(checks), { heads: [] })).toMatch(/^Not saved: \[stepper_z2\]/);
    // Klipper's float parser reads 9e0 as 9: still counted twice. A ratio the check can't read refuses too.
    expect(buildChecks(FILES, st, `${g}\n[stepper_z3]\ngear_ratio: 9e0:1\n`).find((c) => c.id === 'zdrive')!.wrong![0]).toMatch(/^\[stepper_z3\] moves 0\.4938 mm/);
    expect(buildChecks(FILES, st, `${g}\n[stepper_z3]\ngear_ratio: nine:1\n`).find((c) => c.id === 'zdrive')!.wrong![0]).toMatch(/^\[stepper_z3\] rotation_distance\/gear_ratio can’t be read/);
  });
  it('the bed thermistor on the Leviathan’s bed input (PA2) with its 2200 Ω pull-up', () => {
    expect(sec(t, 'heater_bed')).toMatchObject({ sensor_pin: 'heater_bed_sensor_pin', pullup_resistor: '2200', max_power: '1' });
    expect(t).toMatch(/^\s+heater_bed_sensor_pin=PA2,/m);
    expect(t).toMatch(/^\s+e_sensor_pin=PA1,/m);
  });
  it('LDO HV drivers on A/B, Klicky on the Nitehawk with the dock still to be filled in', () => {
    expect(sec(t, 'tmc5160 stepper_x')).toMatchObject({ run_current: '0.8', sense_resistor: '0.075' });
    // The Leviathan's drivers share a software SPI bus (PE12-14): an SPI driver needs all three pins, not only cs_pin.
    for (const a of ['x', 'y']) expect(sec(t, `tmc5160 stepper_${a}`)).toMatchObject({ spi_software_mosi_pin: 'stepper_spi_mosi_pin', spi_software_miso_pin: 'stepper_spi_miso_pin', spi_software_sclk_pin: 'stepper_spi_sclk_pin' });
    expect(t).toMatch(/^\s+stepper_spi_mosi_pin=PE14,/m);
    expect(sec(t, 'probe')).toMatchObject({ pin: '^toolboard_t0:probe_pin', x_offset: '0', y_offset: '27.5' });
    expect(t).toContain('[raven_dock_probe]');
    expect(sec(t, 'gcode_macro RavenOS').variable_stowable_probe_position_dock).toBe('[]');
    for (const p of ['13,1', '160,140']) {
      const [x, y] = p.split(',').map(Number);
      expect(y! + 27.5).toBeLessThanOrEqual(180);
      expect(x).toBeLessThanOrEqual(173);
    }
  });
  it('Boop (the maker’s boop.cfg): a nozzle-contact probe, cooled to 150 °C before it touches the bed', () => {
    const b = write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-boop');
    const p = sec(b, 'probe');
    expect(p).toMatchObject({ pin: '^!toolboard_t0:probe_pin', x_offset: '0', y_offset: '0', speed: '20', lift_speed: '5', samples: '2' });
    expect(p.activate_gcode).toMatch(/^\{% set PROBE_TEMP = 150 %\}\n\{% set MAX_TEMP = PROBE_TEMP \+ 5 %\}/);
    expect(p.activate_gcode).toContain('M109 T0 S{ PROBE_TEMP }');
    expect(p.activate_gcode).toContain('TEMPERATURE_WAIT SENSOR=extruder MAXIMUM={ MAX_TEMP }');
    expect(p.deactivate_gcode).toBeUndefined();
    expect(b).not.toContain('[raven_dock_probe]');
    expect(b).not.toMatch(/^\[homing_override\]/m); // the maker's homing override stays out: RavenOS homes Z
  });
  it('E3D PZ (the maker’s pzprobe.cfg): Z motors at 0.4 A while probing (never above their own), back to each driver’s own current after', () => {
    const p = sec(write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-pz'), 'probe');
    expect(p).toMatchObject({ pin: '!toolboard_t0:probe_pin', speed: '5', sample_retract_dist: '3', samples_tolerance_retries: '1', lift_speed: '10' });
    expect(p.activate_gcode).toMatch(/^G4 P200\n\{% for name, s in printer\.configfile\.settings\.items\(\) if name\.startswith\('tmc'\) and name\.split\(' '\)\[-1\]\.startswith\('stepper_z'\) %\}\nSET_TMC_CURRENT STEPPER=\{name\.split\(' '\)\[-1\]\} CURRENT=\{\[0\.4, s\.run_current\]\|min\}\n\{% endfor %\}$/);
    expect(p.deactivate_gcode).toContain("SET_TMC_CURRENT STEPPER={name.split(' ')[-1]} CURRENT={s.run_current}");
    expect(p.deactivate_gcode).not.toContain('tmc2209 stepper_z'); // the maker's hard-coded driver name
  });
  it('MicroProbe (the maker’s microprobe.cfg) needs a toolboard with BLTouch pins: the Nitehawk36 has none', () => {
    expect(() => write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-microprobe')).toThrow(/bltouch_(sensor|control)_pin/);
  });
  it('the probe build check shows the probe’s steps and refuses a kept [probe] that drops or changes them', () => {
    const st = (probe: string) => ({ main: { id: 'ldo-leviathan-12' }, motors: [], hw: { heads: [{ probe }] } });
    const b = write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-boop');
    const ok = buildChecks(FILES, st('micron-boop'), b).find((c) => c.id === 'probe')!;
    expect(ok.wrong).toBeUndefined();
    expect(ok.lines.find((l) => l.startsWith('[probe]'))).toContain('activate_gcode {% set PROBE_TEMP = 150 %} · ');
    // A kept [probe] whose activate_gcode is the maker's own (no T0) or none: refused, with the fix.
    const hot = buildChecks(FILES, st('micron-boop'), `${b}\n[probe]\nactivate_gcode:\n  G4 P10\n`);
    expect(hot.find((c) => c.id === 'probe')!.wrong![0]).toMatch(/^\[probe\] activate_gcode isn’t the one this probe needs \(cooling the nozzle/);
    expect(unconfirmed(hot, checksKey(hot), { heads: [] })).toMatch(/^Not saved: \[probe\] activate_gcode/);
    // PZ: a deactivate_gcode that doesn't put the Z current back.
    const pz = write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-pz');
    expect(buildChecks(FILES, st('micron-pz'), pz).find((c) => c.id === 'probe')!.wrong).toBeUndefined();
    expect(buildChecks(FILES, st('micron-pz'), `${pz}\n[probe]\ndeactivate_gcode:\n  G4 P10\n`).find((c) => c.id === 'probe')!.wrong![0]).toMatch(/^\[probe\] deactivate_gcode/);
    // Probes with no steps of ours (Klicky): nothing to hold.
    expect(buildChecks(FILES, st('micron-klicky'), t).find((c) => c.id === 'probe')!.wrong).toBeUndefined();
    // MicroProbe: its enable pin must start switched off (a kept value: 1 deploys it when Klipper starts).
    const mp = '[output_pin probe_enable]\npin: PB9\nvalue: 0\n\n[probe]\npin: ^!PB8\nactivate_gcode:\n  SET_PIN PIN=probe_enable VALUE=1\n  G4 P500\ndeactivate_gcode:\n  SET_PIN PIN=probe_enable VALUE=0\n';
    const mpOk = buildChecks(FILES, st('micron-microprobe'), mp).find((c) => c.id === 'probe')!;
    expect(mpOk.wrong).toBeUndefined();
    expect(mpOk.lines.some((l) => /^\[output_pin probe_enable\] pin PB9 = PB9 on .* · value 0$/.test(l))).toBe(true);
    const up = buildChecks(FILES, st('micron-microprobe'), `${mp}\n[output_pin probe_enable]\nvalue: 1\n`).find((c) => c.id === 'probe')!;
    expect(up.wrong).toEqual([expect.stringMatching(/^\[output_pin probe_enable\] starts at value 1: the probe would come out when Klipper starts/)]);
  });
  it('Beacon (the maker’s beacon.cfg): its Micron mount offsets and probing values, the serial from the scan', () => {
    const b = write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-beacon');
    expect(sec(b, 'beacon')).toMatchObject({ serial: '/dev/serial/by-id/usb-Beacon_Beacon_RevH_FC1-if00', x_offset: '0', y_offset: '21.2', speed: '5', lift_speed: '5', mesh_runs: '2', default_probe_method: 'proximity', contact_max_hotend_temperature: '180' });
    expect(b).not.toMatch(/^\[cartographer\]/m);
    expect(b).toContain('# REMEMBER TO CALIBRATE YOUR BEACON!');
    expect(willInstall({ github: [], mmus: [] } as never, ['micron-beacon']).map((p) => p.piId)).toEqual(['klipper_tmc_autotune', 'beacon']);
  });
  it('Cartographer (cartographer3d-plugin, as RavenOS installs it): its MCU by the scanned serial, the plugin’s [cartographer], no retract on Z', () => {
    const c = write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-cartographer');
    expect(sec(c, 'mcu cartographer')).toEqual({ serial: '/dev/serial/by-id/usb-cartographer_cartographer_42-if00', restart_method: 'command' });
    expect(sec(c, 'cartographer')).toEqual({ mcu: 'cartographer', x_offset: '0', y_offset: '21.2', verbose: 'no' });
    expect(sec(c, 'bed_mesh').zero_reference_position).toBe('90,90');
    expect(sec(c, 'stepper_z').homing_retract_dist).toBe('0');
    expect(sec(c, 'stepper_z').endstop_pin).toBe('probe:z_virtual_endstop');
    expect(c).not.toMatch(/^\[(beacon|scanner|adxl345)\]/m); // the accelerometer's cs_pin depends on the probe version: not guessed
    expect(c).toContain('# REMEMBER TO CALIBRATE YOUR CARTOGRAPHER BEFORE HOMING Z! (Not yet tried on a printer with RavenOS.)');
    expect(willInstall({ github: [], mmus: [] } as never, ['micron-cartographer']).map((p) => p.piId)).toEqual(['klipper_tmc_autotune', 'cartographer']);
    const st = { main: { id: 'ldo-leviathan-12' }, motors: [], hw: { heads: [{ probe: 'micron-cartographer' }] } };
    const p = buildChecks(FILES, st, c).find((x) => x.id === 'probe')!;
    expect(p.lines.some((l) => l.startsWith('Before the first G28 Z: calibrate the Cartographer'))).toBe(true);
    expect(buildChecks(FILES, st, `${c}\n#*# [cartographer scan_model default]\n#*# x = 1\n`).find((x) => x.id === 'probe')!.lines.some((l) => l.startsWith('Before the first G28 Z'))).toBe(false);
    // One eddy probe per printer: a kept [beacon] next to the Cartographer is refused.
    expect(buildChecks(FILES, st, `${c}\n[beacon]\nserial: /dev/beacon\n`).find((x) => x.id === 'probe')!.wrong).toEqual([expect.stringMatching(/^\[beacon\] and \[cartographer\] are both in the config/)]);
    // A kept old-plugin [scanner] next to the new [cartographer] (moving plugins): refused too.
    expect(buildChecks(FILES, st, `${c}\n[scanner]\nmcu: scanner\n`).find((x) => x.id === 'probe')!.wrong).toEqual([expect.stringMatching(/^\[cartographer\] and \[scanner\] are both in the config/)]);
    // The check shows the MCU Klipper will talk to.
    expect(p.lines).toContain('[mcu cartographer] serial /dev/serial/by-id/usb-cartographer_cartographer_42-if00');
    // A kept [cartographer] pointing at another MCU: that MCU is shown (and part of what you confirm).
    const moved = buildChecks(FILES, st, `${c}\n[cartographer]\nmcu: carto2\n\n[mcu carto2]\ncanbus_uuid: abc123\n`).find((x) => x.id === 'probe')!.lines;
    expect(moved).toContain('[mcu carto2] canbus_uuid abc123');
    expect(moved.some((l) => l.startsWith('[cartographer] mcu carto2'))).toBe(true);
    // A saved model without its probe: Klipper won't start, so the save refuses.
    const orphan = buildChecks(FILES, { ...st, hw: { heads: [{ probe: 'micron-boop' }] } }, `${write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-boop')}\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# [cartographer scan_model default]\n#*# x = 1\n`);
    expect(orphan.find((x) => x.id === 'probe')!.wrong).toEqual([expect.stringMatching(/^\[cartographer scan_model default\] is saved \(SAVE_CONFIG\) but its part isn’t in the config/)]);
    // Any part's saved section, not only the Cartographer's: a BLTouch's saved z_offset after moving to the Boop.
    const bl = buildChecks(FILES, { ...st, hw: { heads: [{ probe: 'micron-boop' }] } }, `${write('micron-plus', '180', 'dragon-high-flow', undefined, 'micron-boop')}\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# [bltouch]\n#*# z_offset = 1.2\n`);
    expect(bl.flatMap((x) => x.wrong)).toContainEqual(expect.stringMatching(/^\[bltouch\] is saved \(SAVE_CONFIG\) but its part isn’t in the config/));
  });
  it('“Make editable”: a Cartographer’s saved models stay while the RavenOS.cfg you may keep still has it', () => {
    const top = '[extruder]\ndir_pin: e\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*#\n#*# [cartographer scan_model default]\n#*# coefficients = 1\n';
    const d = hwDefaultsFromData(FILES, 'micron-plus') as { toolheads: { toolboard?: string }[]; rails: { axis: string }[]; board: string };
    const tb = d.toolheads[0]?.toolboard ?? null;
    const slots = Object.fromEntries(Object.entries(slotLookup(FILES, d.board, d.rails.map((r) => r.axis), false)).map(([k, v]) => [k, v ?? undefined]));
    const tbDriver = tb ? (JSON.parse(FILES[`configuration/boards/${tb}/board-definition.json`]!).integratedDrivers?.extruder as string) : undefined;
    const motors = motorsFromDefaults(d.rails, { toolboards: [tb], toolboardDrivers: [tbDriver], slots, idex: false, performanceMode: false });
    const hw = fromPrinterDefaults(d, ['T0']);
    hw.heads[0]!.hotend = 'dragon-high-flow';
    hw.heads[0]!.probe = 'micron-boop';
    const input = { files: FILES, printer: { id: 'micron-plus', size: '180' }, hw, motors, main: { id: d.board }, toolboards: [tb ? { id: tb, bus: 'USB' as const, path: `/dev/serial/by-id/usb-Klipper_rp2040_${tb}-if00` } : null], serials: [], editable: true, autotune: null };
    const kept = '[mcu cartographer]\nserial: /dev/c\n\n[cartographer]\nmcu: cartographer\n';
    expect(ravenFiles(input, top, [], { keptRavenos: kept }).top.text).toContain('#*# [cartographer scan_model default]');
    expect(ravenFiles(input, top, [], { keptRavenos: null }).top.text).not.toContain('cartographer scan_model');
    // Both files count, not only the kept one: a part only the new RavenOS.cfg has keeps its printer.cfg lines.
    const withPid = '[extruder]\ndir_pin: e\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*#\n#*# [extruder]\n#*# pid_kp = 20\n';
    expect(ravenFiles(input, withPid, [], { keptRavenos: kept }).top.text).toContain('#*# [extruder]\n#*# pid_kp = 20');
  });
  it('the probe serial is T0’s probe’s (the one written), never another head’s: Cartographer on T0, Beacon on T1', () => {
    const serials = ['/dev/serial/by-id/usb-Beacon_Beacon_RevH_FC1-if00', '/dev/serial/by-id/usb-cartographer_cartographer_42-if00'];
    const hw = { heads: [{ probe: 'micron-cartographer' }, { probe: 'micron-beacon' }] } as never;
    expect(boardLinks({ main: { id: 'x' }, toolboards: [], serials, hw } as never).probeSerial).toBe(serials[1]);
    expect(boardLinks({ main: { id: 'x' }, toolboards: [], serials: [serials[0]!], hw } as never).missing).toContain('the Cartographer isn’t on the Pi’s USB (plug it in, then scan again; a CAN Cartographer isn’t supported yet)');
  });
  it('a RavenOS from before Cartographer: “update RavenOS”, not the installer’s raw error', () => {
    expect(addonScriptResult(3, "ravenos-addon: unknown add-on 'cartographer'")).toEqual({ error: expect.stringMatching(/^Update RavenOS to use Cartographer/) });
  });
  it('PROBE_ADDONS is every library probe’s add-on', () => {
    const fromLibrary = Object.fromEntries(
      Object.entries(FILES)
        .filter(([k]) => /^configuration\/z-probe\/[^/]+\.cfg$/.test(k))
        .flatMap(([k, v]) => {
          const addon = /"addon":"(\w+)"/.exec(v)?.[1];
          return addon ? [[k.slice('configuration/z-probe/'.length, -4), addon]] : [];
        }),
    );
    expect(fromLibrary).toEqual(PROBE_ADDONS);
  });
});