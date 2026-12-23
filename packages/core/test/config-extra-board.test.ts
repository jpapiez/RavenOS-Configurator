// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// A4: an extra main board with a library driver (the 400's layout: X and Y on an Ouroboros with its built-in TMC4671).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCfg } from '../src/klipper-cfg.js';
import { boardPins, extraMcuNames, writeBoardsCfg, type BoardsInput } from '../src/config-writer.js';
import { writePrinterCfg, type PrinterInput } from '../src/config-printer.js';

const lib = (n: string) => readFileSync(new URL(`../../../library/boards/isik-s-tech-ouroboros/${n}`, import.meta.url), 'utf8');
const P = 'configuration/printers/frame-o/';
const FILES: Record<string, string> = {
  [`${P}printer-definition.json`]: JSON.stringify({ name: 'Frame O', speedLimits: { basic: { accel: 2000, velocity: 200, z_accel: 40, z_velocity: 12 } } }),
  [`${P}frame-o.cfg`]: '[printer]\nkinematics: corexy\n',
  [`${P}400.cfg`]: '[stepper_x]\nposition_max: 400\nposition_endstop: 0\n[stepper_y]\nposition_max: 400\nposition_endstop: 0\n',
  'configuration/boards/main-o/board-definition.json': JSON.stringify({ id: 'main-o', name: 'Main O', motorSlots: { M0: { step_pin: 'PA0', dir_pin: 'PA1', enable_pin: 'PA2', uart_pin: 'PA3' } } }),
  'configuration/boards/main-o/config.cfg': '[board_pins o]\naliases:\n  z_endstop_pin=PE2\n',
  'configuration/boards/isik-s-tech-ouroboros/board-definition.json': lib('board-definition.json'),
  'configuration/boards/isik-s-tech-ouroboros/config.cfg': lib('config.cfg'),
};
const OURO = 'ISIK-S-TECH-OUROBOROS-STEPPER';
const motor = (axis: string, slot: string, driver: string, stepper = 'generic') => ({ axis, slot, driver, stepper, voltage: 48, current: 1, base: { rotationDistance: 40, microstepping: 16, homingSpeed: 50 } });
const MOTORS = [motor('x', '1:MOTOR0', 'TMC4671', OURO), motor('y', '1:MOTOR1', 'TMC4671', OURO), motor('z', 'M0', 'BTT-TMC2209-13')];
const bIn: BoardsInput = { files: FILES, main: { id: 'main-o', link: { serial: 'm' } }, motors: MOTORS, toolboards: [], extras: [{ id: 'isik-s-tech-ouroboros', link: { serial: '/dev/serial/by-id/usb-Klipper_stm32h723xx_isik-s-tech-ouroboros-b2-if00' } }] };
const pins = boardPins(bIn);
const input = (over: Partial<PrinterInput> = {}): PrinterInput => ({ files: FILES, printer: { id: 'frame-o', size: '400' }, performanceMode: false, stealthchop: false, motors: MOTORS, endstops: { x: ['endstop'], y: 'endstop' }, zProbe: true, pins, ...over });

describe('extra main board (A4, Q193)', () => {
  it('names: the board’s own name, _2 for a second one, never a reserved name', () => {
    expect(extraMcuNames(['Ouroboros', 'Ouroboros', 'mcu'])).toEqual(['ouroboros', 'ouroboros_2', 'mcu_board']);
  });
  it('boards.cfg: [mcu ouroboros], its pin names tied to it, motor pins from the slots, endstop = the slot’s own plug', () => {
    const S = parseCfg(writeBoardsCfg(bIn, pins).text);
    expect(S.find((s) => s.name === 'mcu ouroboros')?.options.serial).toMatch(/isik-s-tech-ouroboros-b2/);
    const bp = S.find((s) => s.name === 'board_pins ouroboros')!.options;
    expect(bp.mcu).toBe('ouroboros');
    for (const a of ['x_step_pin=PD4', 'x_cs_pin=PD0', 'x_endstop_pin=PD7', 'y_step_pin=PC12', 'y_endstop_pin=PB3', 'driver_0_temp_pin=PC4']) expect(bp.aliases).toContain(a);
  });
  it('the board’s sensors: MCU temperature and each TMC4671’s MOSFET thermistor (Generic 3950, 4.7 kΩ, Q195)', () => {
    const S = parseCfg(writeBoardsCfg(bIn, pins).text);
    expect(S.find((s) => s.name === 'temperature_sensor Ouroboros_MCU_Temp')?.options).toEqual({ sensor_type: 'temperature_mcu', sensor_mcu: 'ouroboros', min_temp: '0', max_temp: '80' });
    expect(S.find((s) => s.name === 'temperature_sensor Ouroboros_TMC1_MOS_Temp')?.options).toEqual({ sensor_type: 'Generic 3950', sensor_pin: 'ouroboros:driver_1_temp_pin', pullup_resistor: '4700', min_temp: '0', max_temp: '100' });
  });
  it('printer.cfg: steppers 4096 × 2 on ouroboros: pins, [tmc4671] short form, no current or Autotune (maker’s page)', () => {
    const S = parseCfg(writePrinterCfg(input()).text);
    const sec = (n: string) => S.find((s) => s.name === n)?.options;
    expect(sec('stepper_x')).toMatchObject({ step_pin: 'ouroboros:x_step_pin', dir_pin: 'ouroboros:x_dir_pin', enable_pin: 'ouroboros:x_enable_pin', full_steps_per_rotation: '4096', microsteps: '2', rotation_distance: '40', endstop_pin: '^ouroboros:x_endstop_pin' });
    expect(sec('tmc4671 stepper_y')).toEqual({ cs_pin: 'ouroboros:y_cs_pin', spi_bus: 'spi2', spi_speed: '2000000', board_profile: 'Ouroboros', motor_profile: 'Ouroboros_Stepper', tune_current_pid: 'True', tune_motion_pid: 'True' });
    expect(S.some((s) => /autotune_tmc stepper_[xy]/.test(s.name))).toBe(false);
    // The main board's motors are written as before.
    expect(sec('tmc2209 stepper_z')).toMatchObject({ uart_pin: 'z0_uart_pin' });
  });
  it('a motor the driver profile doesn’t link stops the writer with the reason', () => {
    expect(() => writePrinterCfg(input({ motors: [motor('x', '1:MOTOR0', 'TMC4671', 'LDO-42STH48-2504AC')] }))).toThrow(/no TMC4671 motor profile/);
  });
});
