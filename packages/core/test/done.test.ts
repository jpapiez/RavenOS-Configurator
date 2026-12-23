// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { softwareFolders, backupStamp, boardsToFlash, checksPass, folderName, healthChecks, klipperWarningLines, klippyErrors, mcuChip, mcuLabel, mcuObjects, safeRelPath } from '../src/done.js';

// The bench Pi 5's klippy.log after a restart (2026-12-05), shortened.
const BENCH_LOG = `Start printer at Sat Dec  5 02:52:39 2026 (1796399559.8 5803.8)
mcu 'mcu': Unable to connect
Start printer at Sat Dec  5 02:55:34 2026 (1796399734.7 14.7)
===== Config file =====
[gcode_macro ERROR_BEEP]
gcode = M300
=======================
mcu 'mcu': Starting serial connect
Loaded MCU 'mcu' 139 commands (v0.13.0-699-gc707dd192 / gcc 12.2.1)
Configured MCU 'mcu' (1024 moves)
webhooks: registering remote method 'shutdown_machine' for connection id: 140733013192928
Stats 30.0: gcodein=0 mcu: mcu_awake=0.001`;

const BENCH_MCU = { mcu_version: 'v0.13.0-699-gc707dd192', mcu_constants: { MCU: 'stm32g0b1xx' } };

describe('step 8 checks', () => {
  it('finds the boards Klipper uses', () => {
    expect(mcuObjects(['gcode', 'mcu toolboard_t0', 'toolhead', 'mcu', 'mcu host'])).toEqual(['mcu', 'mcu host', 'mcu toolboard_t0']);
    expect(mcuLabel('mcu')).toBe('Main board');
    expect(mcuLabel('mcu host')).toBe('Raspberry Pi (host MCU)');
    expect(mcuChip(BENCH_MCU.mcu_constants)).toBe('STM32G0B1');
  });

  it('reads only the newest start of klippy.log, ignoring the config copy and harmless lines', () => {
    expect(klippyErrors(BENCH_LOG)).toEqual([]);
    expect(klippyErrors(BENCH_LOG + "\nMCU 'mcu' shutdown: Timer too close")).toEqual(["MCU 'mcu' shutdown: Timer too close"]);
    expect(klippyErrors("mcu 'mcu': Unable to connect")).toHaveLength(1);
  });

  it('puts known causes first, in printer terms (bench 2026-12-06: SKRat without 24 V, no host MCU)', () => {
    const log = `Start printer at Sun Dec  6 07:50:00 2026
mcu 'rpi': Unable to connect
MCU error during connect
Traceback (most recent call last):
    raise error(self.warn_prefix + (msg % params))
TMC stepper_x failed to init: Unable to read tmc uart 'stepper_x' register IFCNT
TMC stepper_y failed to init: Unable to read tmc uart 'stepper_y' register IFCNT
TMC stepper_x failed to init: Unable to read tmc uart 'stepper_x' register IFCNT
Unhandled exception during run
Receive: 99 201.39 201.39 11: seq: 1a, shutdown clock=170319394 static_string_id=Command request
Unhandled exception during run
MCU 'mcu' shutdown: `;
    const e = klippyErrors(log);
    expect(e[0]).toMatch(/host MCU \(mcu rpi\)/);
    expect(e[1]).toBe(
      'Warning, not a stop: the stepper drivers don’t answer (stepper_x, stepper_y). Those motors won’t move until the board has its 24 V motor power and the drivers are fitted.',
    );
    expect(e.slice(2)).toEqual(['MCU error during connect', 'Unhandled exception during run', "MCU 'mcu' shutdown:"]);
    expect(klippyErrors("mcu 'toolboard_t0': Unable to connect")[0]).toMatch(/board “toolboard_t0”/);
  });

  it('names the real stop before driver warnings (bench 2026-12-06 on mainline: add-on crash, then no thermistors)', () => {
    const crash = `Start printer at Sun Dec  6 09:10:00 2026
TMC stepper_x failed to init: Unable to read tmc uart 'stepper_x' register IFCNT
Unhandled exception during run
Traceback (most recent call last):
  File "/home/pi/klipper/klippy/extras/named_offsets.py", line 367, in _update_status
TypeError: Coord.__new__() takes 2 positional arguments but 5 were given
Transition to shutdown state: Unhandled exception during run
gcode.CommandError: Unhandled exception during run`;
    const c = klippyErrors(crash);
    expect(c[0]).toBe('Klipper stopped on a software error, not a wiring fault: TypeError: Coord.__new__() takes 2 positional arguments but 5 were given');
    expect(c[1]).toMatch(/^Warning, not a stop: .*\(stepper_x\)/);

    const sensors = `Start printer at Sun Dec  6 09:40:00 2026
TMC extruder failed to init: Unable to read tmc uart 'extruder' register IFCNT
MCU 'mcu' shutdown: ADC out of range
Sensor 'heater_bed' temperature -109.280 not in range 0.000:140.000
Sensor 'extruder' temperature -94.543 not in range 0.000:285.000
Printer is shutdown`;
    const s = klippyErrors(sensors);
    expect(s[0]).toMatch(/^A temperature sensor reads out of range \(heater_bed, extruder\)\. .*on purpose/);
    expect(s[1]).toMatch(/^Warning, not a stop: .*\(extruder\)/);
    expect(s.slice(2)).toEqual(['Printer is shutdown']);
  });

  it('passes the bench with older board firmware Klipper still accepts: no re-flash asked', () => {
    const c = healthChecks({ klippyState: 'ready', klipperVersion: 'v0.14.0-7-ge6c3e65fd-dirty', mcus: { mcu: BENCH_MCU }, logErrors: [], logRead: true });
    expect(c.map((x) => [x.id, x.state])).toEqual([['klipper', 'ok'], ['mcu', 'ok'], ['log', 'ok']]);
    expect(c[1]!.detail).toContain('no re-flash needed');
    expect(c[1]!.label).toBe('Main board · STM32G0B1');
    expect(c[1]!.detail).toContain('v0.13.0-699');
    expect(checksPass(c)).toBe(true);
  });

  it('stops on the starter setup (only the Pi host process, as the 500 on 2026-12-06): config not saved yet', () => {
    const c = healthChecks({ klippyState: 'ready', klipperVersion: 'v0.14.0-8-gf7e0207c4-dirty', mcus: { mcu: { mcu_version: 'v0.14.0-7', mcu_constants: { MCU: 'linux' } } }, logErrors: [], logRead: true });
    expect(c.find((x) => x.id === 'setup')).toMatchObject({ state: 'bad', action: 'config' });
    expect(c.find((x) => x.id === 'mcu')!.label).toBe('Main board'); // no "· LINU"
    expect(checksPass(c)).toBe(false);
    expect(mcuChip({ MCU: 'linux' })).toBeUndefined();
  });

  it('stops on Klipper not ready, a missing board or log errors', () => {
    const down = healthChecks({ klippyState: 'error', klippyMessage: "mcu 'mcu': Unable to connect\nOnce the issue…", mcus: { mcu: {} }, logErrors: [], logRead: true });
    expect(down[0]).toMatchObject({ state: 'bad', detail: "Klipper says “error”: mcu 'mcu': Unable to connect" });
    expect(down[1]!.state).toBe('bad');
    expect(checksPass(down)).toBe(false);
    const same = healthChecks({ klippyState: 'ready', klipperVersion: 'v0.14.0-7-ge6c3e65fd', mcus: { mcu: { mcu_version: 'v0.14.0-7-ge6c3e65f' } }, logErrors: ['Timer too close'], logRead: true });
    expect(same[1]!.state).toBe('ok');
    expect(same[2]!.state).toBe('bad');
  });

  it('asks for a flash only when Klipper refuses a board (MCU Protocol error, mainline error_mcu.py)', () => {
    const msg = `MCU Protocol error

This is frequently caused by running an older version of the
firmware on the MCU(s). Fix by recompiling and flashing the
firmware.

Your Klipper version is: v0.14.0-8-gf7e0207c4
MCU(s) which should be updated:
mcu: Current version v0.12.0-100-gaaaaaaaa
toolboard_t0: Current version v0.12.0-100-gaaaaaaaa
Up-to-date MCU(s):
rpi: Current version v0.14.0-8-gf7e0207c4

Once the underlying issue is corrected, use the "RESTART"
command to reload the config and restart the host software.

Unknown command: stepper_get_position`;
    expect(boardsToFlash(msg).map((b) => b.name)).toEqual(['mcu', 'toolboard_t0']);
    expect(boardsToFlash("mcu 'mcu': Unable to connect")).toEqual([]);
    const c = healthChecks({ klippyState: 'error', klippyMessage: msg, klipperVersion: 'v0.14.0-8-gf7e0207c4', mcus: {}, logErrors: [], logRead: true });
    const f = c.find((x) => x.id === 'flash')!;
    expect(f).toMatchObject({ state: 'bad', action: 'flash', label: 'Board firmware too old' });
    expect(f.detail).toContain('Main board (v0.12.0-100)');
    expect(f.detail).toContain('toolboard_t0 (v0.12.0-100)');
    expect(f.detail).not.toContain('rpi');
    expect(checksPass(c)).toBe(false);
    expect(klippyErrors('Start printer at x\nProtocol error\nTraceback (most recent call last):')[0]).toMatch(/^Board firmware too old/);
  });

  it('names backup folders safely', () => {
    expect(backupStamp(new Date(2026, 11, 5, 9, 3))).toBe('2026-12-05_0903');
    expect(folderName('r3dtech-bench')).toBe('r3dtech-bench');
    expect(folderName('../evil:name')).toBe('_evil_name');
    expect(folderName('...')).toBe('printer');
    expect(safeRelPath('RatOS/macros.cfg')).toBe(true);
    expect(safeRelPath('.theme/custom.css')).toBe(true);
    for (const bad of ['../x', '/etc/passwd', 'a/../b', 'C:/x', 'a\\b', '']) expect(safeRelPath(bad)).toBe(false);
  });

  it('shows Klipper’s own warnings (Mainsail’s bell) as a warning row that never blocks the backup', () => {
    const rpi = { type: 'runtime_warning', message: "MCU 'rpi' configured for 50Mhz but running at 51Mhz!" };
    const c = healthChecks({ klippyState: 'ready', klipperVersion: 'v0.14.0-17', mcus: { mcu: BENCH_MCU }, logErrors: [], logRead: true, warnings: [rpi, rpi] });
    const w = c.find((x) => x.id === 'warnings')!;
    expect(w.state).toBe('warn');
    expect(w.detail).toContain('Harmless');
    expect(w.detail!.split('\n')).toHaveLength(1);
    expect(checksPass(c)).toBe(true);
    expect(klipperWarningLines([{ message: "MCU 'toolboard_t0' configured for 48Mhz but running at 64Mhz!" }])[0]).toContain('flash it again');
    expect(klipperWarningLines([{ type: 'deprecated_option', message: "Option 'x' in section 'y' is deprecated." }])).toEqual(["Option 'x' in section 'y' is deprecated."]);
    expect(healthChecks({ klippyState: 'ready', mcus: {}, logErrors: [], logRead: true, warnings: [] }).some((x) => x.id === 'warnings')).toBe(false);
  });

  it('leaves installed software folders out of the backup', () => {
    expect(softwareFolders(undefined)).toEqual(['RatOS']);
    expect(softwareFolders({ 'update_manager klipper_tmc_autotune': { path: '~/printer_data/config/autotune' }, 'update_manager beacon': { path: '~/beacon' }, server: { host: '0.0.0.0' } })).toEqual(['RatOS', 'autotune']);
  });
});
