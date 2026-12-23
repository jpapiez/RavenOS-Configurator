// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { asksBeforeSwitch, busFor, detectCommsMode, mcuLinks, uuidOfRole } from '../src/index.js';

const usbCfg = { mcu: { serial: '/dev/RatOS/btt-octopus-pro-429' }, 'mcu toolboard_t0': { serial: '/dev/RatOS/ldo-orbitool-o2s-t0' }, printer: { kinematics: 'corexy' } };
const canCfg = { mcu: { canbus_uuid: '027a94e7a31e' }, 'mcu toolboard_t0': { canbus_uuid: '027a94e7ax3e' } };
const mixCfg = { mcu: { serial: '/dev/RatOS/btt-octopus-pro-429' }, 'mcu toolboard_t0': { canbus_uuid: '027a94e7ax3e' } };

describe('comms mode (design-comms-mode.md)', () => {
  it('USB and CAN fix the bus; Mix uses the board switch, USB until set', () => {
    expect(busFor('usb', 'CAN')).toBe('USB');
    expect(busFor('can')).toBe('CAN');
    expect(busFor('mix')).toBe('USB');
    expect(busFor('mix', 'CAN')).toBe('CAN');
  });
  it('only USB → CAN / Mix asks Rebuild · Change · Cancel', () => {
    expect(asksBeforeSwitch('usb', 'can')).toBe(true);
    expect(asksBeforeSwitch('usb', 'mix')).toBe(true);
    expect(asksBeforeSwitch('can', 'mix')).toBe(false);
    expect(asksBeforeSwitch('mix', 'usb')).toBe(false);
  });
  it('reads roles from the [mcu] sections, never other sections', () => {
    expect(mcuLinks(usbCfg)).toEqual([
      { role: 'mcu', bus: 'USB', serial: '/dev/RatOS/btt-octopus-pro-429' },
      { role: 'toolboard_t0', bus: 'USB', serial: '/dev/RatOS/ldo-orbitool-o2s-t0' },
    ]);
    expect(uuidOfRole(mcuLinks(canCfg), 'mcu')).toBe('027a94e7a31e');
    expect(uuidOfRole(mcuLinks(canCfg), 'toolboard_t0')).toBe('027a94e7ax3e');
    expect(uuidOfRole(mcuLinks(usbCfg), 'mcu')).toBeUndefined();
  });
  it('works the mode out: Pi setting, then PC copy, then the config, else ask', () => {
    expect(detectCommsMode({ piSetting: 'can', pcCopy: 'usb', links: mcuLinks(usbCfg) })).toEqual({ mode: 'can', from: 'pi-settings' });
    expect(detectCommsMode({ pcCopy: 'mix', links: mcuLinks(usbCfg) })).toEqual({ mode: 'mix', from: 'pc-copy' });
    expect(detectCommsMode({ links: mcuLinks(usbCfg) }).mode).toBe('usb');
    expect(detectCommsMode({ links: mcuLinks(canCfg) }).mode).toBe('can');
    expect(detectCommsMode({ links: mcuLinks(mixCfg) }).mode).toBe('mix');
    expect(detectCommsMode({})).toEqual({ mode: null, from: null });
  });
});

