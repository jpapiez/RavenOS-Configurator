// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { changesLabel, configChanges, configSaved, configSnapshot, configuratorName } from '../src/configure.js';

// The bench Pi 5's config folder (2026-12-05), shortened.
const BENCH = [
  { path: 'printer.cfg', modified: 1796400000 },
  { path: 'moonraker.conf', modified: 1796300000 },
  { path: 'ratos-variables.cfg', modified: 1796300000 },
  { path: '.theme/default.json', modified: 1796300000 },
  { path: 'RatOS/printers/v-core-4/v-core-4.cfg', modified: 1796300000 },
];

describe('step 7: noticing a saved configuration', () => {
  it('keeps config files only and leaves out software folders', () => {
    expect(configSnapshot(BENCH, ['RatOS'])).toEqual({ 'printer.cfg': 1796400000, 'moonraker.conf': 1796300000, 'ratos-variables.cfg': 1796300000 });
  });

  it('nothing changed = not saved', () => {
    const s = configSnapshot(BENCH, ['RatOS']);
    expect(configChanges(s, s)).toEqual([]);
    expect(configSaved([])).toBe(false);
  });

  it('a new printer.cfg date and new files count; printer.cfg comes first', () => {
    const before = configSnapshot(BENCH, ['RatOS']);
    const after = { ...before, 'printer.cfg': 1796400100, 'RatOS.cfg': 1796400100, 'macros.cfg': 1796400100 };
    const ch = configChanges(before, after);
    expect(ch).toEqual(['printer.cfg', 'macros.cfg', 'RatOS.cfg']);
    expect(configSaved(ch)).toBe(true);
    expect(changesLabel(ch)).toBe('printer.cfg + 2 more');
  });

  it('other files alone are not a saved configuration', () => {
    const before = configSnapshot(BENCH, ['RatOS']);
    const ch = configChanges(before, { ...before, 'moonraker.conf': 1796400100 });
    expect(ch).toEqual(['moonraker.conf']);
    expect(configSaved(ch)).toBe(false);
    expect(changesLabel(ch)).toBe('moonraker.conf');
  });

  it('names the configurator from its page title', () => {
    expect(configuratorName('<html><head><title>RatOS Configurator</title>')).toBe('RatOS Configurator');
    expect(configuratorName('<html>')).toBe('Configurator');
  });
});
