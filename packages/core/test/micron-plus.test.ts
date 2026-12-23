// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * PrintersForAnts Micron+ (2026-12-23): the config written from its library defaults carries the maker's levelling
 * geometry, limits and motor values (pinned sources in printer.json and the probe file).
 */
import { describe, expect, it } from 'vitest';
import { ravenFiles } from '../src/config-save.js';
import { slotLookup } from '../src/config-writer.js';
import { fromPrinterDefaults } from '../src/hardware.js';
import { hwDefaultsFromData } from '../src/hw-lists.js';
import { motorsFromDefaults } from '../src/motion.js';
import { FILES } from './library.js';

function write(id: string, size: string, hotend?: string): string {
  const d = hwDefaultsFromData(FILES, id) as { toolheads: { toolboard?: string }[]; rails: { axis: string }[]; board: string };
  const tb = d.toolheads[0]?.toolboard ?? null;
  const tbDriver = tb ? (JSON.parse(FILES[`configuration/boards/${tb}/board-definition.json`]!).integratedDrivers?.extruder as string) : undefined;
  const slots = Object.fromEntries(Object.entries(slotLookup(FILES, d.board, d.rails.map((r) => r.axis), false)).map(([k, v]) => [k, v ?? undefined]));
  const motors = motorsFromDefaults(d.rails, { toolboards: [tb], toolboardDrivers: [tbDriver], slots, idex: false, performanceMode: false });
  const hw = fromPrinterDefaults(d, ['T0']);
  if (hotend) hw.heads[0]!.hotend = hotend;
  const g = ravenFiles(
    {
      files: FILES,
      printer: { id, size },
      hw,
      motors,
      main: { id: d.board },
      toolboards: [tb ? { id: tb, bus: 'USB', path: `/dev/serial/by-id/usb-Klipper_rp2040_${tb}-if00` } : null],
      serials: [],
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
  it('the bed thermistor on the Leviathan’s bed input (PA2) with its 2200 Ω pull-up', () => {
    expect(sec(t, 'heater_bed')).toMatchObject({ sensor_pin: 'heater_bed_sensor_pin', pullup_resistor: '2200', max_power: '1' });
    expect(t).toMatch(/^\s+heater_bed_sensor_pin=PA2,/m);
    expect(t).toMatch(/^\s+e_sensor_pin=PA1,/m);
  });
  it('LDO HV drivers on A/B, Klicky on the Nitehawk with the dock still to be filled in', () => {
    expect(sec(t, 'tmc5160 stepper_x')).toMatchObject({ run_current: '0.8', sense_resistor: '0.075' });
    expect(sec(t, 'probe')).toMatchObject({ pin: '^toolboard_t0:probe_pin', x_offset: '0', y_offset: '27.5' });
    expect(t).toContain('[raven_dock_probe]');
    expect(sec(t, 'gcode_macro RavenOS').variable_stowable_probe_position_dock).toBe('[]');
    for (const p of ['13,1', '160,140']) {
      const [x, y] = p.split(',').map(Number);
      expect(y! + 27.5).toBeLessThanOrEqual(180);
      expect(x).toBeLessThanOrEqual(173);
    }
  });
});