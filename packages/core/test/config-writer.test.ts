// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { parseAliases, parseCfg } from '../src/klipper-cfg.js';
import { pinPrefix, slotLookup, writeBoardsCfg } from '../src/config-writer.js';

// Made-up boards in RatOS's file shapes (no RatOS data in our repo).
const FILES: Record<string, string> = {
  'configuration/boards/main-x/board-definition.json': JSON.stringify({
    id: 'main-x',
    name: 'Main X',
    motorSlots: {
      M0: { title: 'M 0', step_pin: 'PA0', dir_pin: 'PA1', enable_pin: 'PA2', uart_pin: 'PA3', cs_pin: 'PA3', diag_pin: 'PA4', endstop_pin: 'PA4' },
      M1: { title: 'M 1', step_pin: 'PB0', dir_pin: 'PB1', enable_pin: 'PB2', uart_pin: 'PB3', diag_pin: 'null' },
    },
  }),
  'configuration/boards/main-x/config.cfg': [
    '# header',
    '[board_pins main_x_tmc2209]',
    'aliases:',
    '# steppers',
    '  x_step_pin=PZ9,  x_dir_pin=PZ8, # wrong for this printer: the slot wins',
    '  z_endstop_pin=PC5, e_power_draw_pin=null,',
    '  EXP1_9=<GND>,',
    '\tfan_part_cooling_pin=PD1 ; part fan',
    '',
    '[mcu]',
    'serial: /dev/whatever',
  ].join('\n'),
  'configuration/boards/tool-y/board-definition.json': JSON.stringify({ id: 'tool-y', name: 'Tool Y', isToolboard: true }),
  'configuration/boards/tool-y/toolboard-config.cfg': '[board_pins tool-y]\nmcu: toolboard\naliases:\n\te_step_pin=PB3,\n\n\t# fans\n\tfan_part_cooling_pin=PA10,\n',
};

describe('Klipper cfg reader', () => {
  it('reads sections, multi-line values and drops comments', () => {
    const s = parseCfg('[a]\nx: 1 # c\ny:\n  l1\n  l2\n[b x]\nz = 3\n[a]\nx: 2');
    expect(s).toEqual([
      { name: 'a', options: { x: '2', y: 'l1\nl2' } },
      { name: 'b x', options: { z: '3' } },
    ]);
  });
  it('reads board_pins aliases', () => {
    expect(parseAliases('a=PA1, b = PB2,\nc=<GND>,')).toEqual([
      ['a', 'PA1'],
      ['b', 'PB2'],
      ['c', '<GND>'],
    ]);
  });
});

describe('boards.cfg (T6, Q77)', () => {
  const out = writeBoardsCfg({
    files: FILES,
    main: { id: 'main-x', link: { serial: '/dev/serial/by-id/usb-Klipper_x' } },
    motors: [
      { axis: 'x', slot: 'M0' },
      { axis: 'z', slot: 'M1' },
      { axis: 'extruder', slot: 'toolboard' },
    ],
    toolboards: [{ id: 'tool-y', link: { canbusUuid: 'aabbccddeeff' } }, null],
  });
  const S = parseCfg(out.text);
  const sec = (n: string) => S.find((s) => s.name === n)!;
  const aliases = (n: string) => Object.fromEntries(parseAliases(sec(n).options.aliases!));

  it('goes to RavenOS/printer/boards.cfg with our header', () => {
    expect(out.path).toBe('RavenOS/printer/boards.cfg');
    expect(out.text.startsWith('# Boards')).toBe(true);
    expect(out.text).toContain('Written by the RavenOS Configurator');
  });
  it('names the motor pins by axis from the slot the motor sits on', () => {
    const a = aliases('board_pins main-x');
    expect(a).toMatchObject({ x_step_pin: 'PA0', x_dir_pin: 'PA1', x_enable_pin: 'PA2', x_uart_pin: 'PA3', x_cs_pin: 'PA3', x_diag_pin: 'PA4', x_endstop_pin: 'PA4' });
    expect(a).toMatchObject({ z0_step_pin: 'PB0', z0_uart_pin: 'PB3' });
    expect(a.z0_diag_pin).toBeUndefined();
  });
  it('keeps the board’s other pin names, drops null pins', () => {
    const a = aliases('board_pins main-x');
    expect(a).toMatchObject({ z_endstop_pin: 'PC5', EXP1_9: '<GND>', fan_part_cooling_pin: 'PD1' });
    expect(a.e_power_draw_pin).toBeUndefined();
  });
  it('writes the host, the main board and each toolboard as its own mcu', () => {
    expect(S.some((s) => s.name === 'mcu rpi')).toBe(false);
    expect(out.text).toContain('#[mcu rpi]\n#serial: /tmp/klipper_host_mcu');
    expect(sec('mcu').options).toEqual({ serial: '/dev/serial/by-id/usb-Klipper_x' });
    expect(sec('mcu toolboard_t0').options).toEqual({ canbus_uuid: 'aabbccddeeff' });
    expect(sec('board_pins toolboard_t0').options.mcu).toBe('toolboard_t0');
    expect(aliases('board_pins toolboard_t0')).toEqual({ e_step_pin: 'PB3', fan_part_cooling_pin: 'PA10' });
    expect(S.some((s) => s.name.includes('toolboard_t1'))).toBe(false);
  });
  it('says what is missing instead of writing half a file', () => {
    expect(() => writeBoardsCfg({ files: FILES, main: { id: 'nope', link: { serial: 's' } }, motors: [], toolboards: [] })).toThrow(/isn't in our library/);
    expect(() => writeBoardsCfg({ files: FILES, main: { id: 'main-x', link: { serial: 's' } }, motors: [{ axis: 'y', slot: 'M7' }], toolboards: [] })).toThrow(/slot M7/);
  });
  it('pin prefixes follow RatOS’s names', () => {
    expect(['x', 'dual_carriage', 'y1', 'z', 'z2', 'extruder', 'extruder1'].map(pinPrefix)).toEqual(['x', 'dual_carriage', 'y1', 'z0', 'z2', 'e', 'e1']);
  });
});

describe('slot lookup (T8, our own)', () => {
  const F: Record<string, string> = {
    'configuration/boards/m/board-definition.json': JSON.stringify({
      id: 'm',
      name: 'M',
      extruderlessConfig: 'config-3z.cfg',
      motorSlots: {
        MOTOR0: { step_pin: 'PA0', dir_pin: 'PA1' },
        MOTOR1: { step_pin: 'PB0', dir_pin: 'PB1' },
        MOTOR2: { step_pin: 'PC0', dir_pin: 'PC1' },
        MOTOR3: { step_pin: 'PB0', dir_pin: 'PB9' },
      },
    }),
    'configuration/boards/m/config.cfg': '[board_pins m]\naliases:\n  x_step_pin=PA0, x_dir_pin=PA1,\n  z0_step_pin=PB0, z0_dir_pin=PB1,\n  e_step_pin=PC0, e_dir_pin=PC1,\n  y_step_pin=PB0, y_dir_pin=PZ9,\n',
    'configuration/boards/m/config-3z.cfg': '[board_pins m]\naliases:\n  x_step_pin=PA0, x_dir_pin=PA1,\n  z2_step_pin=PC0, z2_dir_pin=PC1,\n',
  };
  it('matches step and dir pins to the first slot, with RatOS alias names', () => {
    expect(slotLookup(F, 'm', ['x', 'z', 'extruder', 'y', 'extruder1'], false)).toEqual({ x: 'MOTOR0', z: 'MOTOR1', extruder: 'MOTOR2', y: null, extruder1: null });
  });
  it('uses the extruderless setup when allowed', () => {
    expect(slotLookup(F, 'm', ['x', 'z2', 'extruder'], true)).toEqual({ x: 'MOTOR0', z2: 'MOTOR2', extruder: null });
  });
  it('falls back to config.cfg when the extruderless file is not downloaded', () => {
    const G = { ...F };
    delete G['configuration/boards/m/config-3z.cfg'];
    expect(slotLookup(G, 'm', ['extruder'], true)).toEqual({ extruder: 'MOTOR2' });
  });
  it('gives null for an unknown board', () => {
    expect(slotLookup(F, 'nope', ['x'], false)).toEqual({ x: null });
  });
});
