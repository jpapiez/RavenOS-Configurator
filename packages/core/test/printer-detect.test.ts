// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { detectPrinter, guessFromPath, includesOf } from '../src/printer-detect.js';

// Shape of the 500 IDEX's config on 2026-12-07 (RatOS layout).
const FILES: Record<string, string> = {
  'printer.cfg': '### Everything below [include RatOS.cfg] will override\n[include RatOS.cfg]\n# [include old/thing.cfg]\n[include ratos_generated/dc-endstop.cfg]   # Managed by macro\n',
  'RatOS.cfg': '[include RatOS/boards/rpi/config.cfg]\n[include RatOS/printers/v-core-4-idex/v-core-4-idex.cfg]\n[include RatOS/printers/v-core-4-idex/macros.cfg]\n[include RatOS/printers/v-core-4-idex/500.cfg]\n',
  'RatOS/boards/rpi/config.cfg': '[mcu rpi]\n',
  'ratos_generated/dc-endstop.cfg': '',
};
const reader = async (p: string) => FILES[p] ?? null;

describe('T3: which printer is this (from its running config)', () => {
  it('finds the V-Core 4 IDEX 500 through RatOS.cfg', async () => {
    const g = await detectPrinter(reader);
    expect(g.map(({ id, size }) => ({ id, size }))).toEqual([{ id: 'v-core-4-idex', size: '500' }]);
    expect(g[0]!.from).toBe('RatOS/printers/v-core-4-idex/500.cfg');
  });

  it('ignores commented includes and the "Everything below [include …]" comment', () => {
    expect(includesOf(FILES['printer.cfg']!, 'printer.cfg')).toEqual(['RatOS.cfg', 'ratos_generated/dc-endstop.cfg']);
  });

  it('resolves includes relative to the including file', () => {
    expect(includesOf('[include ../printers/v-core-4/300.cfg]', 'RavenOS/base/main.cfg')).toEqual(['RavenOS/printers/v-core-4/300.cfg']);
    expect(includesOf('[include ../../escape.cfg]', 'a.cfg')).toEqual([]);
  });

  it("doesn't take the printer's own file or its macros as a size", () => {
    expect(guessFromPath('RatOS/printers/v-core-4-idex/v-core-4-idex.cfg')).toBeNull();
    expect(guessFromPath('RatOS/printers/v-core-4-idex/macros.cfg')).toBeNull();
    expect(guessFromPath('RavenOS/printers/v-core-4/400.cfg')).toMatchObject({ id: 'v-core-4', size: '400' });
  });

  it('returns nothing for a hand-written config and survives include loops', async () => {
    const loop: Record<string, string> = { 'printer.cfg': '[include a.cfg]', 'a.cfg': '[include printer.cfg]\n[stepper_x]' };
    expect(await detectPrinter(async (p) => loop[p] ?? null)).toEqual([]);
    expect(await detectPrinter(async () => null)).toEqual([]);
  });
});
