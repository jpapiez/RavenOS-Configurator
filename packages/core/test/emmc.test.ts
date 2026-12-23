// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { carrierById, carriersFor, emmcAfter, emmcGuide, emmcMessage, isEmmcDrive, moduleFromPnpId, moduleFromUsbId, type CarrierEmmc } from '../src/emmc.js';

const pi4b: { name: string; emmc: CarrierEmmc } = {
  name: 'BTT Pi4B Adapter V1.0',
  emmc: { switches: ['DIP 1 (USB OTG) ON', 'DIP 2 (RPI BOOT) ON'], port: 'USB-C', power: 'external 5 V', after: ['DIP 1 and DIP 2 OFF'] },
};

describe('eMMC · Compute Module in USB boot mode', () => {
  it('knows the CM4 / CM5 boot ROM by USB id', () => {
    expect(moduleFromUsbId('0a5c', '2711')).toBe('cm4');
    expect(moduleFromUsbId('0x0A5C', '2712')).toBe('cm5');
    expect(moduleFromUsbId('0a5c', '2764')).toBeNull(); // CM3: not offered
    expect(moduleFromUsbId('1d6b', '0002')).toBeNull();
    expect(moduleFromPnpId('USB\\VID_0A5C&PID_2711\\5&2A1B&0&3')).toBe('cm4');
    expect(moduleFromPnpId('USB\\VID_046D&PID_C52B\\x')).toBeNull();
  });
  it('spots the eMMC drive by rpiboot’s gadget name', () => {
    expect(isEmmcDrive({ name: 'RPi-MSD- 0001 16 GB' })).toBe(true);
    expect(isEmmcDrive({ name: 'RPi-MSD- 0001 USB Device 32 GB' })).toBe(true);
    expect(isEmmcDrive({ name: 'SanDisk Extreme 64 GB' })).toBe(false);
  });
  it('general guide without a carrier entry; the carrier’s own steps with one', () => {
    expect(emmcGuide().join(' ')).toMatch(/boot jumper.*USB device port.*Power/);
    const g = emmcGuide(pi4b);
    expect(g[0]).toBe('Set the switches on the BTT Pi4B Adapter V1.0: DIP 1 (USB OTG) ON, DIP 2 (RPI BOOT) ON.');
    expect(g).toContain('Plug the USB-C port into this computer.');
    expect(g).toContain('Power the board on (external 5 V).');
    expect(emmcAfter(pi4b)).toMatch(/DIP 1 and DIP 2 OFF/);
    expect(emmcAfter()).toMatch(/remove the boot jumper/);
  });
  it('library carriers (Q401): CM4 boards listed by title, each with full steps', () => {
    const cm4 = carriersFor('cm4');
    expect(cm4.map((c) => c.id)).toEqual(['btt-manta-m8p-20', 'btt-pi4b-adapter-10', 'mellow-fly-pi4b-adapter']);
    expect(carriersFor('cm5')).toEqual([]);
    for (const c of cm4) {
      expect(c.emmc.switches.length).toBeGreaterThan(0);
      expect(c.emmc.after.length).toBeGreaterThan(0);
    }
    const m8p = carrierById('btt-manta-m8p-20')!;
    expect(emmcGuide(m8p)[0]).toBe('Set the switches on the Manta M8P V2.0: switch 4 (USBOTG) ON, switch 3 (RPIBOOT) ON.');
    expect(emmcGuide(m8p).join(' ')).toMatch(/VUSB jumper off.*24 V/);
    expect(emmcAfter(m8p)).toMatch(/switch 4 \(USBOTG\) OFF, switch 3 \(RPIBOOT\) OFF/);
    expect(carrierById('nope')).toBeUndefined();
    expect(carrierById(undefined)).toBeUndefined();
  });
  it('plain-words messages', () => {
    expect(emmcMessage({ stage: 'found', module: 'cm4' })).toBe('Compute Module 4 found, opening the eMMC…');
    expect(emmcMessage({ stage: 'nodrive' })).toMatch(/Lite module/);
    expect(emmcMessage({ stage: 'slow' })).toMatch(/charge-only/);
    expect(emmcMessage({ stage: 'failed', error: 'timeout' })).toMatch(/: timeout\. .*Try again/);
  });
});
