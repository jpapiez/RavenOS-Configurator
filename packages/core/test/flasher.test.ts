// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  addonUsbSerial,
  canFirmwareConfig,
  configuredCanBitrate,
  flashBoardFromFiles,
  buildCheckPlan,
  firmwareFileOf,
  flashPlan,
  folderOfBoardPath,
  katapultAppAddress,
  katapultConfig,
  katapultStart,
  parseCanLink,
  parseCanQuery,
  roleOf,
  serialOf,
  stepArgs,
  waitingInKatapult,
  usbFirmwareConfig,
} from '../src/index.js';
import { TWIN_BOARD, TWIN_BUFFER } from './fixtures/unit-boards.js';

// Made-up board files in RatOS's layout (the shape matters, not the real boards).
const MAIN_FW = [
  'CONFIG_LOW_LEVEL_OPTIONS=y',
  'CONFIG_MACH_STM32=y',
  'CONFIG_MCU="stm32f446xx"',
  'CONFIG_USBSERIAL=y',
  'CONFIG_FLASH_START=0x8008000',
  'CONFIG_MACH_STM32F446=y',
  'CONFIG_STM32_FLASH_START_8000=y',
  'CONFIG_STM32_CLOCK_REF_12M=y',
  'CONFIG_STM32_USB_PA11_PA12=y',
  '# CONFIG_STM32_CANBUS_PD0_PD1 is not set',
  'CONFIG_CANBUS_FREQUENCY=500000',
  'CONFIG_USB_VENDOR_ID=0x1d50',
  'CONFIG_USB_SERIAL_NUMBER="test-main"',
  '',
].join('\n');
const TOOL_FW = [
  'CONFIG_MACH_STM32=y',
  'CONFIG_MCU="stm32g0b1xx"',
  'CONFIG_MACH_STM32G0B1=y',
  'CONFIG_STM32_FLASH_START_0000=y',
  'CONFIG_FLASH_APPLICATION_ADDRESS=0x8000000',
  'CONFIG_STM32_CLOCK_REF_8M=y',
  'CONFIG_STM32_USB_PA11_PA12=y',
  'CONFIG_USBSERIAL=y',
  'CONFIG_USB_SERIAL_NUMBER="test-tool"',
  '',
].join('\n');
const files: Record<string, string> = {
  'configuration/boards/test-main/board-definition.json': JSON.stringify({ name: 'Test main', id: 'test-main', flashScript: 'flash.sh', dfu: { flashDevice: '0483:df11' } }),
  'configuration/boards/test-main/firmware.config': MAIN_FW,
  'configuration/boards/test-tool-fold/board-definition.json': JSON.stringify({ name: 'Test tool', id: 'test-tool', isToolboard: true, flashScript: 'flash.sh', disableAutoFlash: true, dfu: {} }),
  'configuration/boards/test-tool-fold/firmware.config': TOOL_FW,
  'configuration/boards/test-host/board-definition.json': JSON.stringify({ name: 'Pi', id: 'test-host', isHost: true }),
  'configuration/boards/test-nofw/board-definition.json': JSON.stringify({ name: 'No fw', id: 'test-nofw' }),
};
const main = flashBoardFromFiles(files, 'test-main');
const tool = { ...flashBoardFromFiles(files, 'test-tool-fold'), can: { pins: 'PB0_PB1', katapultOffset: '2000' as const, katapultLed: 'PA13' } };

describe('flasher: board data', () => {
  it('reads RatOS folder + definition; id from inside the definition', () => {
    expect(main).toMatchObject({ folder: 'test-main', id: 'test-main', usbFlash: true, noAutoFlash: false, dfu: true, isToolboard: false });
    expect(flashBoardFromFiles(files, 'test-tool-fold')).toMatchObject({ id: 'test-tool', isToolboard: true, noAutoFlash: true });
  });
  it('refuses the Pi itself, missing boards and missing firmware.config', () => {
    expect(() => flashBoardFromFiles(files, 'test-host')).toThrow(/install script/);
    expect(() => flashBoardFromFiles(files, 'nope')).toThrow(/no board/);
    expect(() => flashBoardFromFiles(files, 'test-nofw')).toThrow(/no firmware.config/);
    expect(() => flashBoardFromFiles(files, '../x')).toThrow(/Bad board folder/);
  });
  it('takes the folder from the screens’ boardPath', () => {
    expect(folderOfBoardPath('/home/pi/printer_data/config/RatOS/boards/btt-octopus-11/')).toBe('btt-octopus-11');
    expect(folderOfBoardPath('/ratos/boards/ldo-orbitool-o2')).toBe('ldo-orbitool-o2');
    expect(folderOfBoardPath('/a/../')).toBeUndefined();
    // Setups saved with the old folder names still find our board (Q523 L5).
    expect(folderOfBoardPath('/ratos/boards/btt-sb-2209-10-stm32/')).toBe('btt-sb-2209-10-stm');
    expect(folderOfBoardPath('/ratos/boards/btt-sb-2240-10-stm32/')).toBe('btt-sb-2240-10-stm');
    expect(folderOfBoardPath('/ratos/boards/btt-sb-2209-10-rp2040/')).toBe('btt-sb-2209-10-rp');
    expect(folderOfBoardPath('/library/boards/btt-octopus-11/')).toBe('btt-octopus-11');
  });
});

describe('flasher: names', () => {
  it('serial and role per copy (RatOS id; -t<n> / -b<n> ours)', () => {
    expect(serialOf(main)).toBe('test-main');
    expect(serialOf(tool, { toolNumber: 1 })).toBe('test-tool-t1');
    expect(serialOf(main, { boardNumber: 2 })).toBe('test-main-b2');
    expect(() => serialOf(main, { toolNumber: 0, boardNumber: 2 })).toThrow();
    expect(roleOf()).toBe('mcu');
    expect(roleOf({ toolNumber: 0 })).toBe('toolboard_t0');
    expect(roleOf({ boardNumber: 3 })).toBe('mcu_b3');
  });
});

describe('flasher: .config seeds', () => {
  it('USB: RatOS firmware.config with only the serial changed', () => {
    const out = usbFirmwareConfig(tool, { toolNumber: 1 });
    expect(out).toBe(TOOL_FW.replace('CONFIG_USB_SERIAL_NUMBER="test-tool"', 'CONFIG_USB_SERIAL_NUMBER="test-tool-t1"'));
  });
  it('CAN with Katapult: USB lines out, CAN pins + bitrate + Katapult start in', () => {
    const out = canFirmwareConfig(TOOL_FW, tool.can, 1000000, true);
    expect(out).not.toMatch(/USB_SERIAL_NUMBER|STM32_USB_PA11|USBSERIAL|FLASH_START_0000|FLASH_APPLICATION_ADDRESS/);
    expect(out).toContain('CONFIG_STM32_MMENU_CANBUS_PB0_PB1=y');
    expect(out).toContain('CONFIG_CANBUS_FREQUENCY=1000000');
    expect(out).toContain('CONFIG_STM32_FLASH_START_2000=y');
  });
  it('CAN bridge keeps its bootloader offset and uses the chip id as serial', () => {
    const out = canFirmwareConfig(MAIN_FW, { pins: 'PD0_PD1', bridge: true }, 500000, false);
    expect(out).toContain('CONFIG_STM32_FLASH_START_8000=y');
    expect(out).toContain('CONFIG_STM32_USBCANBUS_PA11_PA12=y');
    expect(out).toContain('CONFIG_STM32_CMENU_CANBUS_PD0_PD1=y');
    expect(out).toContain('CONFIG_USB_SERIAL_NUMBER_CHIPID=y');
  });
  it('Katapult seed and app address', () => {
    expect(katapultConfig(TOOL_FW, tool.can, 1000000)).toBe(
      [
        'CONFIG_LOW_LEVEL_OPTIONS=y',
        'CONFIG_MACH_STM32=y',
        'CONFIG_MACH_STM32G0B1=y',
        'CONFIG_STM32_CLOCK_REF_8M=y',
        'CONFIG_STM32_MMENU_CANBUS_PB0_PB1=y',
        'CONFIG_STM32_APP_START_2000=y',
        'CONFIG_CANBUS_FREQUENCY=1000000',
        'CONFIG_ENABLE_DOUBLE_RESET=y',
        'CONFIG_ENABLE_LED=y',
        'CONFIG_STATUS_LED_PIN="PA13"',
        '',
      ].join('\n'),
    );
    expect(katapultAppAddress('2000')).toBe('0x08002000');
    expect(() => katapultConfig(MAIN_FW, { pins: 'PD0_PD1', bridge: true }, 500000)).toThrow(/bridge/);
  });
});

describe('flasher: plans', () => {
  it('auto = build + flash-usb with serial and role', () => {
    const p = flashPlan(main, { method: 'auto' });
    expect(p.steps).toEqual([
      ['build', '@DIR'],
      ['flash-usb', '@DIR', 'test-main', 'mcu'],
    ]);
    expect(p.files['seed.config']).toContain('CONFIG_USB_SERIAL_NUMBER="test-main"');
    expect(stepArgs(p.steps[1]!, '/tmp/ravenos-flash-x')).toEqual(['flash-usb', '/tmp/ravenos-flash-x', 'test-main', 'mcu']);
  });
  it('RatOS’s disableAutoFlash is not followed (Q101): a toolboard with a flash.sh flashes over USB', () => {
    expect(flashPlan(tool, { method: 'auto', who: { toolNumber: 1 } }).steps[1]).toEqual(['flash-usb', '@DIR', 'test-tool-t1', 'toolboard_t1']);
  });
  it('dfu, dfu for CAN (Katapult), dfu for CAN bridge, can, sd', () => {
    expect(flashPlan(main, { method: 'dfu' }).steps[1]).toEqual(['flash-dfu', '@DIR', 'test-main', 'mcu']);
    const k = flashPlan(tool, { method: 'dfu', who: { toolNumber: 0 }, canBitrate: 1000000 });
    expect(k.steps.map((s) => s[0])).toEqual(['build', 'build-katapult', 'dfu-katapult']);
    expect(k.steps[2]).toEqual(['dfu-katapult', '@DIR', '0x08002000', 'toolboard_t0']);
    expect(k.files['katapult.seed']).toContain('CONFIG_STM32_APP_START_2000=y');
    const mainCan = { ...main, can: { pins: 'PD0_PD1' } };
    expect(flashPlan(mainCan, { method: 'dfu', canBitrate: 500000, bridge: true }).steps[1]).toEqual(['flash-bridge', '@DIR', 'mcu', 'dfu']);
    expect(flashPlan(tool, { method: 'can', who: { toolNumber: 0 }, canBitrate: 1000000, uuid: 'abcdef012345' }).steps[1]).toEqual(['can-flash', '@DIR', 'can0', 'abcdef012345', 'toolboard_t0']);
    const sd = flashPlan(tool, { method: 'sd', canBitrate: 1000000 });
    expect(sd.steps).toEqual([['build', '@DIR']]);
    expect(sd.files['seed.config']).not.toContain('FLASH_START_2000'); // the SD card goes through the board's own bootloader
  });
  it('Katapult on every CAN board (Q215): the bridge, with no buttons once it runs Klipper', () => {
    const mainCan = { ...main, can: { pins: 'PD0_PD1' } };
    const usb = flashPlan(mainCan, { method: 'auto', canBitrate: 500000, bridge: true });
    expect(usb.steps).toEqual([['build', '@DIR'], ['flash-bridge', '@DIR', 'mcu', 'usb', 'test-main']]);
    expect(usb.files['seed.config']).toContain('CONFIG_STM32_USBCANBUS_PA11_PA12=y');
    expect(usb.files['seed.config']!.match(/CONFIG_STM32_FLASH_START_\w+=y/g)).toEqual(['CONFIG_STM32_FLASH_START_8000=y']);
    expect(flashPlan(mainCan, { method: 'auto', canBitrate: 500000, bridge: true, uuid: 'abcdef012345' }).steps[1]).toEqual(['flash-bridge', '@DIR', 'mcu', 'can', 'can0', 'abcdef012345']);
    expect(() => flashPlan(mainCan, { method: 'auto', canBitrate: 500000, bridge: true, uuid: 'x' })).toThrow(/UUID/);
  });
  it('a toolboard running Klipper on USB goes to CAN with no buttons', () => {
    const p = flashPlan(tool, { method: 'auto', who: { toolNumber: 0 }, canBitrate: 1000000 });
    expect(p.steps).toEqual([['build', '@DIR'], ['build-katapult', '@DIR'], ['to-dfu', 'test-tool-t0'], ['dfu-katapult', '@DIR', '0x08002000', 'toolboard_t0']]);
  });
  it('where Klipper starts behind Katapult: the board’s data, its own start, else the chip’s usual one', () => {
    const fw = (chip: string, start: string) => `CONFIG_MACH_STM32=y\nCONFIG_MACH_${chip}=y\nCONFIG_STM32_FLASH_START_${start}=y\n`;
    const can = { pins: 'PD0_PD1' };
    expect(katapultStart(fw('STM32G0B1', '0000'), { ...can, katapultOffset: '1000' })).toBe('1000');
    expect(katapultStart(fw('STM32H723', '20000'), can)).toBe('20000');
    expect(katapultAppAddress('20000')).toBe('0x08020000');
    expect(katapultStart(fw('STM32F446', '4000'), can)).toBe('4000');
    expect(katapultStart(fw('STM32F446', '0000'), can)).toBe('8000');
    expect(katapultStart(fw('STM32H750', '20000'), can)).toBeUndefined();
    expect(katapultStart('CONFIG_MACH_RP2040=y\n', can)).toBeUndefined();
  });
  it('refuses what can’t work', () => {
    expect(() => flashPlan(main, { method: 'auto', who: { toolNumber: 0 } })).toThrow(/not a toolboard/);
    expect(() => flashPlan({ ...main, usbFlash: false, firmwareConfig: 'CONFIG_MACH_LPC176X=y\n' }, { method: 'auto' })).toThrow(/automatic/);
    // running Klipper on an STM32: automatic even without flash.sh (Octopus Pro F429)
    expect(flashPlan({ ...main, usbFlash: false }, { method: 'auto' }).steps.at(-1)![0]).toBe('flash-usb');
    expect(() => flashPlan({ ...main, dfu: false }, { method: 'dfu' })).toThrow(/DFU/);
    expect(() => flashPlan(main, { method: 'dfu', canBitrate: 500000 })).toThrow(/no CAN data/);
    expect(() => flashPlan(tool, { method: 'can', canBitrate: 1000000, uuid: 'xyz' })).toThrow(/UUID/);
    expect(() => flashPlan(tool, { method: 'can', canBitrate: 1000000, uuid: 'abcdef012345', iface: 'eth0' })).toThrow(/interface/);
    const rp = { ...tool, can: { pins: 'PB0_PB1' }, firmwareConfig: 'CONFIG_MACH_RP2040=y\n' };
    expect(() => flashPlan(rp, { method: 'can', canBitrate: 1000000, uuid: 'abcdef012345' })).toThrow(/Katapult/);
    expect(() => flashPlan(rp, { method: 'auto', canBitrate: 1000000 })).toThrow(/Katapult/);
    expect(() => flashPlan({ ...main, can: { pins: 'PD0_PD1' } }, { method: 'can', canBitrate: 500000, bridge: true, uuid: 'abcdef012345' })).toThrow(/USB cable/);
    expect(() => flashPlan(main, { method: 'auto', canBitrate: 123 as never })).toThrow(/bitrate/);
  });
});

describe('flasher: CAN answers', () => {
  it('query output', () => {
    expect(parseCanQuery('Detected UUID: 0a1b2c3d4e5f, Application: Katapult\nFound canbus_uuid=ffeeddccbbaa\nprovided UUID 111111111111')).toEqual([
      { uuid: '0a1b2c3d4e5f', application: 'Katapult' },
      { uuid: 'ffeeddccbbaa', application: 'Klipper' },
    ]);
  });
  it('ip link and configured bitrate', () => {
    expect(parseCanLink('[{"flags":["NOARP","UP"],"linkinfo":{"info_data":{"bittiming":{"bitrate":1000000}}}}]')).toEqual({ exists: true, up: true, bitrate: 1000000 });
    expect(parseCanLink('')).toEqual({ exists: false, up: false, bitrate: null });
    expect(configuredCanBitrate('can0', 'allow-hotplug can0\n  bitrate 500000\n', [])).toBe(500000);
    expect(configuredCanBitrate('can0', '', ['[Match]\nName=can0\n[CAN]\nBitRate=1M\n'])).toBe(1000000);
    expect(configuredCanBitrate('can0', '', ['[Match]\nName=can1\n[CAN]\nBitRate=1M\n'])).toBeNull();
    // our own image's file (image-build.ts)
    expect(configuredCanBitrate('can0', '', ['[Match]\nName=can*\n\n[CAN]\nBitRate=1000000\nRestartSec=100ms\n'])).toBe(1000000);
    expect(configuredCanBitrate('can0', '', ['[Match]\nName=eth0 wlan*\n[CAN]\nBitRate=1M\n'])).toBeNull();
  });
});

describe('flasher: boards inside MMU/MCU units (Raven Profiler board profiles)', () => {
  const vivid = flashBoardFromFiles(TWIN_BOARD.files, TWIN_BOARD.id);
  const buffer = flashBoardFromFiles(TWIN_BUFFER.files, TWIN_BUFFER.id);
  const V = 'vivid_13002E000F504B4633373520';
  const B = 'buffer_2B0019000B43304E52353420';
  it('builds from the profile: chip, 8 MHz, 8 KiB Katapult, each unit keeps its USB name', () => {
    expect(vivid.name).toBe('Twin board');
    expect(vivid.addonUsbName).toBe('vivid');
    const seed = usbFirmwareConfig(vivid, { mcuName: 'vivid', usbSerial: V });
    expect(seed).toContain('CONFIG_MACH_STM32G0B1=y');
    expect(seed).toContain('CONFIG_STM32_FLASH_START_2000=y');
    expect(seed).toContain('CONFIG_STM32_CLOCK_REF_8M=y');
    expect(seed).toContain('CONFIG_STM32_USB_PA11_PA12=y');
    expect(seed).toContain(`CONFIG_USB_SERIAL_NUMBER="${V}"`);
  });
  it("the maker's extra settings go after our marker (the flash script checks they survive olddefconfig)", () => {
    const seed = usbFirmwareConfig(buffer, { mcuName: 'buffer', usbSerial: B });
    expect(seed).toContain('CONFIG_MACH_STM32F042=y');
    expect(seed).toContain('CONFIG_STM32_USB_PA11_PA12_REMAP=y');
    expect(seed.split('# Raven 3D Tech: ACME Twin buffer')[1]).toMatch(/# CONFIG_WANT_ST7920 is not set\n# CONFIG_WANT_ADXL345 is not set\nCONFIG_WANT_BUTTONS=y/);
  });
  it('plan: auto over USB only, kept under the Klipper section name', () => {
    const p = flashPlan(buffer, { method: 'auto', who: { mcuName: 'buffer_2', usbSerial: B } });
    expect(p.serial).toBe(B);
    expect(p.role).toBe('buffer_2');
    expect(p.steps).toEqual([['build', '@DIR'], ['flash-usb', '@DIR', B, 'buffer_2']]);
    expect(() => flashPlan(vivid, { method: 'dfu', who: { mcuName: 'vivid', usbSerial: V } })).toThrow(/USB only/);
    // The Profiler's check needs no connected unit and only ever builds.
    const c = buildCheckPlan(vivid);
    expect(c.steps).toEqual([['build', '@DIR']]);
    expect(c.files['seed.config']).toContain(`CONFIG_USB_SERIAL_NUMBER="vivid_${'0'.repeat(24)}"`);
    expect(() => flashPlan(vivid, { method: 'auto', who: { usbSerial: V } })).toThrow(/Klipper section/);
    expect(() => flashPlan(vivid, { method: 'auto', who: { mcuName: 'vivid' } })).toThrow(/isn’t known/);
    expect(() => flashPlan(vivid, { method: 'auto', who: { mcuName: 'vivid', usbSerial: B } })).toThrow(/isn’t known/);
    expect(() => roleOf({ mcuName: 'mcu' })).toThrow();
  });
  it('finds the unit by its Klipper section, else the only one on USB', () => {
    const byId = [
      { name: `usb-Klipper_stm32g0b1xx_${V}-if00`, real: '/dev/ttyACM1' },
      { name: 'usb-Klipper_stm32g0b1xx_vivid_AAAA0000BBBB1111-if00', real: '/dev/ttyACM2' },
      { name: `usb-Klipper_stm32f042x6_${B}-if00`, real: '/dev/ttyACM3' },
      { name: 'usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00', real: '/dev/ttyACM0' },
    ];
    expect(addonUsbSerial('vivid', '/dev/ttyACM1', byId)).toBe(V);
    expect(addonUsbSerial('buffer', '', byId)).toBe(B);
    expect(() => addonUsbSerial('vivid', '', byId)).toThrow(/Save the configuration first/);
    expect(() => addonUsbSerial('vivid', '/dev/ttyACM9', byId)).toThrow(/isn’t on the Pi’s USB/);
    expect(() => addonUsbSerial('buffer', '', byId.slice(0, 2))).toThrow(/No buffer/);
  });
});

describe('flasher: firmware file per chip (Q569)', () => {
  it('AVR → klipper.elf.hex, RP2040 without bootloader → klipper.uf2, else klipper.bin', () => {
    expect(firmwareFileOf('CONFIG_MACH_AVR=y\nCONFIG_MCU="atmega2560"')).toBe('klipper.elf.hex');
    expect(firmwareFileOf('CONFIG_MACH_RPXXXX=y\nCONFIG_MACH_RP2040=y\nCONFIG_RPXXXX_FLASH_START_0100=y')).toBe('klipper.uf2');
    expect(firmwareFileOf('CONFIG_MACH_RPXXXX=y\nCONFIG_RPXXXX_HAVE_BOOTLOADER=y\nCONFIG_RPXXXX_FLASH_START_4000=y')).toBe('klipper.bin');
    expect(firmwareFileOf('CONFIG_MACH_LPC176X=y\nCONFIG_MCU="lpc1768"')).toBe('klipper.bin');
    expect(firmwareFileOf('CONFIG_MACH_STM32=y')).toBe('klipper.bin');
  });
});

describe('Q574: RP2040 on CAN', () => {
  // Klipper v0.14's own answer to Mellow's menuconfig choices for the FLY-SHT36 V3 (the lines that matter here).
  const RP_CAN = [
    'CONFIG_LOW_LEVEL_OPTIONS=y', 'CONFIG_MACH_RPXXXX=y', 'CONFIG_BOARD_DIRECTORY="rp2040"', 'CONFIG_MCU="rp2040"', 'CONFIG_CLOCK_FREQ=12000000', 'CONFIG_MACH_RP2040=y',
    'CONFIG_RPXXXX_HAVE_BOOTLOADER=y', 'CONFIG_RPXXXX_FLASH_START_4000=y', 'CONFIG_FLASH_APPLICATION_ADDRESS=0x10004000', '# CONFIG_RPXXXX_USB is not set', 'CONFIG_RPXXXX_CANBUS=y',
    'CONFIG_RPXXXX_CANBUS_GPIO_RX=1', 'CONFIG_RPXXXX_CANBUS_GPIO_TX=0', 'CONFIG_CANBUS_FREQUENCY=1000000', 'CONFIG_CANSERIAL=y', 'CONFIG_INITIAL_PINS="!gpio5"', '',
  ].join('\n');
  /** The same board built for USB without a bootloader. */
  const RP_USB = [
    'CONFIG_MACH_RPXXXX=y', 'CONFIG_MCU="rp2040"', 'CONFIG_MACH_RP2040=y', 'CONFIG_RP2040_HAVE_STAGE2=y', 'CONFIG_RPXXXX_FLASH_START_0100=y', '# CONFIG_RPXXXX_FLASH_START_4000 is not set', 'CONFIG_FLASH_APPLICATION_ADDRESS=0x10000100',
    'CONFIG_RP2040_FLASH_W25Q080=y', 'CONFIG_RPXXXX_USB=y', '# CONFIG_RPXXXX_CANBUS is not set', 'CONFIG_USBSERIAL=y', 'CONFIG_USB=y', 'CONFIG_USB_SERIAL_NUMBER="rp"', 'CONFIG_INITIAL_PINS=""', '',
  ].join('\n');
  const rp = (fw = RP_CAN) =>
    flashBoardFromFiles(
      { 'configuration/boards/rp/board-definition.json': JSON.stringify({ name: 'RP tool', id: 'rp', isToolboard: true, flashScript: 'flash.sh', dfu: {}, can: { pins: 'gpio1_gpio0', katapultOffset: '4000', only: true, shipped: 1000000 } }), 'configuration/boards/rp/firmware.config': fw },
      'rp',
    );
  const who = { toolNumber: 0 as const };
  const on = (seed: string) => seed.split('\n').filter((l) => /^CONFIG_/.test(l));

  it('takes its CAN pins as GPIO numbers, RX first', () => expect(rp().can).toEqual({ pins: 'gpio1_gpio0', katapultOffset: '4000', shipped: 1000000 }));
  it('Klipper for CAN: each setting once, at the Pi’s bitrate, the maker’s startup pins kept', () => {
    const L = on(flashPlan(rp(), { method: 'can', who, canBitrate: 500000, uuid: '0a1b2c3d4e5f' }).files['seed.config']!);
    for (const l of ['CONFIG_RPXXXX_CANBUS=y', 'CONFIG_RPXXXX_CANBUS_GPIO_RX=1', 'CONFIG_RPXXXX_CANBUS_GPIO_TX=0', 'CONFIG_CANBUS_FREQUENCY=500000', 'CONFIG_RPXXXX_FLASH_START_4000=y', 'CONFIG_INITIAL_PINS="!gpio5"']) expect(L.filter((x) => x === l)).toHaveLength(1);
    expect(L.join()).not.toMatch(/STM32|1000000/);
  });
  it('a USB build moves to CAN behind Katapult: nothing of USB or the old start is left', () => {
    const seed = canFirmwareConfig(RP_USB, { pins: 'gpio4_gpio5' }, 1000000, true);
    expect(seed).not.toMatch(/USB|0100|STAGE2|W25Q080|APPLICATION_ADDRESS|^# CONFIG_RPXXXX/m);
    expect(on(seed)).toEqual(expect.arrayContaining(['CONFIG_RPXXXX_CANBUS_GPIO_RX=4', 'CONFIG_RPXXXX_CANBUS_GPIO_TX=5', 'CONFIG_RPXXXX_FLASH_START_4000=y']));
  });
  it('BOOT mode: Katapult over USB, then Klipper over the CAN cable to the board that waits there', () => {
    const p = flashPlan(rp(), { method: 'dfu', who, canBitrate: 1000000, findUuid: true });
    expect(p.steps).toEqual([['build', '@DIR'], ['build-katapult', '@DIR'], ['boot-katapult', '@DIR'], ['can-flash', '@DIR', 'can0', '@UUID', 'toolboard_t0']]);
    expect(p.firmwareFile).toBe('klipper.bin');
    expect(on(p.files['katapult.seed']!)).toEqual(['CONFIG_LOW_LEVEL_OPTIONS=y', 'CONFIG_MACH_RPXXXX=y', 'CONFIG_MACH_RP2040=y', 'CONFIG_RPXXXX_CANBUS=y', 'CONFIG_RPXXXX_CANBUS_GPIO_RX=1', 'CONFIG_RPXXXX_CANBUS_GPIO_TX=0', 'CONFIG_CANBUS_FREQUENCY=1000000', 'CONFIG_ENABLE_DOUBLE_RESET=y']);
    expect(stepArgs(p.steps[3]!, '/tmp/x', '0a1b2c3d4e5f')).toEqual(['can-flash', '/tmp/x', 'can0', '0a1b2c3d4e5f', 'toolboard_t0']);
  });
  it('over CAN without a UUID only when the app looks for the waiting board; never by itself or as the bridge', () => {
    expect(flashPlan(rp(), { method: 'can', who, canBitrate: 1000000, findUuid: true }).steps.at(-1)).toContain('@UUID');
    expect(() => flashPlan(rp(), { method: 'can', who, canBitrate: 1000000 })).toThrow(/Bad CAN UUID/);
    expect(() => flashPlan(rp(), { method: 'auto', who, canBitrate: 1000000 })).toThrow(/BOOT mode/);
    expect(() => flashPlan(rp(), { method: 'dfu', who, canBitrate: 1000000, bridge: true })).toThrow(/bridge/);
  });
  it('only a new board in Katapult counts as the waiting one', () => {
    const nodes = [{ uuid: 'aaaaaaaaaaaa', application: 'Klipper' }, { uuid: 'bbbbbbbbbbbb', application: 'Katapult' }, { uuid: 'cccccccccccc', application: 'CanBoot' }];
    expect(waitingInKatapult(nodes, ['bbbbbbbbbbbb'])).toEqual(['cccccccccccc']);
  });
});
