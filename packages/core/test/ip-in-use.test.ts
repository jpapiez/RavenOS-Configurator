// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { ipInUseText, ROUTER_RESERVATION_NOTE } from '../src/discovery.js';

describe('Q298: static IP already in use', () => {
  it('free address: no note', () => {
    expect(ipInUseText({ inUse: false }, '192.168.0.70', 'ratrig-500-idex')).toBeNull();
  });
  it('another device: a warning, with its name when Moonraker gave one', () => {
    const w = ipInUseText({ inUse: true, hostname: 'r3dtech-testbench' }, '192.168.0.63', 'ratrig-500-idex')!;
    expect(w.level).toBe('warn');
    expect(w.text).toMatch(/already answers at 192\.168\.0\.63 \(r3dtech-testbench\)/);
    expect(ipInUseText({ inUse: true }, '192.168.0.63', 'ratrig-500-idex')!.text).not.toMatch(/\(/);
  });
  it('the same printer again (a re-install): fine, info only', () => {
    expect(ipInUseText({ inUse: true, hostname: 'RatRig-500-IDEX' }, '192.168.0.63', 'ratrig-500-idex')).toMatchObject({ level: 'info' });
  });
  it('explains router reservations', () => {
    expect(ROUTER_RESERVATION_NOTE).toMatch(/leave Static IP off/);
  });
});
