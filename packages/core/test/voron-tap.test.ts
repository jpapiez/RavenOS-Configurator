// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Voron Tap (VoronDesign/Voron-Tap@29e9000, config/tap_klipper_instructions.md): the nozzle is the probe, so Z homes on
 * it (probe:z_virtual_endstop, no position_endstop), offsets 0, and the nozzle cools to 150 °C before it touches the bed.
 */
import { describe, expect, it } from 'vitest';
import { ravenFiles, type RavenSaveState } from '../src/config-save.js';
import { buildChecks } from '../src/build-check.js';
import { slotLookup } from '../src/config-writer.js';
import { fromPrinterDefaults, setHeadField, type HwLists, type HwState } from '../src/hardware.js';
import { hwDefaultsFromData, hwListsFromData } from '../src/hw-lists.js';
import { motorsFromDefaults } from '../src/motion.js';
import { defaultSockets, guideSlots } from '../src/wiring.js';
import { FILES } from './library.js';

const ID = 'voron-trident';
const AXES = ['x', 'y', 'z', 'z1', 'z2', 'extruder'];
const SWITCH_AT = '120,240';

/** A new Trident setup on its default board (an Octopus 1.1): Klipper's config has no steppers yet, so the guide's sockets. */
function newSetup(size: string, hwChange: Partial<RavenSaveState['hw']> = {}): RavenSaveState {
  const d = hwDefaultsFromData(FILES, ID) as { rails: { axis: string }[]; board: string };
  const axes = d.rails.map((r) => r.axis);
  const { slots, map } = defaultSockets({ guide: guideSlots(d, d.board, axes), board: slotLookup(FILES, d.board, axes, false), printer: 'none' });
  const motors = motorsFromDefaults(d.rails, { toolboards: [null], toolboardDrivers: [undefined], slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v ?? undefined])), idex: false, performanceMode: false });
  return { printer: { id: ID, size }, hw: { ...fromPrinterDefaults(d, ['T0']), ...hwChange }, motors, main: { id: d.board }, toolboards: [null], motorMap: map } as RavenSaveState;
}

function write(st: RavenSaveState): string {
  const g = ravenFiles({ files: FILES, printer: st.printer, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: [], editable: false, autotune: null }, null, []);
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

const TAP = 'voron-tap';
const withTap = (st: RavenSaveState): RavenSaveState => ({ ...st, hw: { ...st.hw, zHome: 'probe', heads: st.hw.heads.map((h, i) => (i === 0 ? { ...h, probe: TAP } : h)) } });

describe('Voron Tap on a Trident', () => {
  it('Z homes on the nozzle: virtual endstop, no position_endstop, offsets 0, cool-down to 150 °C', () => {
    const text = write(withTap(newSetup('250')));
    const p = sec(text, 'probe');
    expect(p.pin).toBe('^probe_pin');
    expect(p.x_offset).toBe('0');
    expect(p.y_offset).toBe('0');
    expect(p.activate_gcode).toMatch(/PROBE_TEMP = 150/);
    expect(p.activate_gcode).toMatch(/M109 T0 S\{ PROBE_TEMP \}/);
    const z = sec(text, 'stepper_z');
    expect(z.endstop_pin).toBe('probe:z_virtual_endstop');
    expect(z.position_endstop).toBeUndefined();
  });
  it('is listed as a nozzle probe; picking it on T0 takes “Z homes on” off the switch', () => {
    const probes = hwListsFromData(FILES, { controlboard: 'btt-octopus-11' }).probes as { id: string; homesZ?: boolean }[];
    expect(probes.find((p) => p.id === TAP)?.homesZ).toBe(true);
    expect(probes.find((p) => p.id === 'voron-inductive')?.homesZ).toBeUndefined();
    const L = { probes: probes.map((p) => ({ ...p, key: p.id, title: p.id })) } as unknown as HwLists;
    const s = { ...newSetup('250').hw, picked: [], moved: [] } as unknown as HwState;
    expect(s.zHome).toBe('switch');
    const t = setHeadField(s, 0, 'probe', TAP, L);
    expect(t.zHome).toBe('probe');
    expect(t.picked).toContain('zHome');
    // another probe, or T1's: the switch stays
    expect(setHeadField(s, 0, 'probe', 'voron-inductive', L).zHome).toBe('switch');
    expect(setHeadField(s, 1, 'probe', TAP, L).zHome).toBe('switch');
  });
  it('a saved Tap with Z on the switch is refused by the probe check', () => {
    const st = { ...withTap(newSetup('250', { zSwitchXY: SWITCH_AT })), hw: { ...withTap(newSetup('250', { zSwitchXY: SWITCH_AT })).hw, zHome: 'switch' as const } };
    const c = buildChecks(FILES, st, write(st)).find((c) => c.id === 'probe')!;
    expect(c.wrong).toContain('With the Voron Tap (the nozzle is the probe) the nozzle is the probe: Z homes on it, not on the Z switch. Pick “The probe” for “Z homes on” in Hardware.');
    // Tap on the probe: no such line
    const ok = withTap(newSetup('250'));
    expect(buildChecks(FILES, ok, write(ok)).find((c) => c.id === 'probe')!.wrong ?? []).not.toContainEqual(expect.stringMatching(/nozzle is the probe: Z homes on it/));
  });
});