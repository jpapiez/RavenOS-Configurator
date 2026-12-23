// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  fitToLists,
  optionsFrom,
  fromPrinterDefaults,
  listQueryConfig,
  pt1000Warning,
  boardOf,
  fourPinWhy,
  withFourPin,
  partsOf,
  sensorWired,
  needsBoard,
  withAllSensors,
  setHeadField,
  sourceOf,
  type HwLists,
  hwDefaultsFromData,
  hwListsFromData,
} from '../src/index.js';
import { libraryFanOfChoice } from '../src/fan-profiles.js';
import { FILES } from './library.js';

// The V-Core 4.1's defaults and the lists for an Octopus Pro H723 V1.1 with an EBB36 v1.2 on every toolhead.
const DEFAULTS = hwDefaultsFromData(FILES, 'v-core-4-1') as { toolheads: Record<string, unknown>[] };
const L = (n: number): HwLists => {
  const r = hwListsFromData(FILES, { controlboard: 'btt-octopus-pro-h723-11', toolheads: Array.from({ length: n }, () => ({ axis: 'x', toolNumber: 0, toolboard: 'btt-ebb36-12' })) });
  const o = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, optionsFrom(v)]));
  return { ...o(r), heads: r.heads.map(o) } as unknown as HwLists;
};
const head = L(1).heads[0]!;
const ctx = { printer: 'v-core-4-1', size: '300', controlboard: 'btt-octopus-pro-h723-11', toolboards: ['btt-ebb36-12'] };

describe('hardware & add-ons', () => {
  it('reads engine options with their board tag; the same sensor on two boards gets two keys', () => {
    const fs = head.filamentSensor;
    expect(fs[0]).toMatchObject({ id: 'orbiter-smart-sensor', connectedTo: 'controlboard', badge: { text: 'Octopus Pro H723 V1.1', color: 'purple' } });
    expect(new Set(fs.map((o) => o.key)).size).toBe(fs.length);
    expect(L(1).hotends.find((o) => o.id === 'revo')?.thermistor).toMatch(/104NT/);
  });

  it('starts from the printer defaults; T1 copies T0 but its probe is None', () => {
    const s = fromPrinterDefaults(DEFAULTS, ['T0', 'T1']);
    expect(s.heads[0]).toMatchObject({ hotend: 'rapido-plus-uhf', thermistor: 'PT1000', extruder: 'orbiter-2', probe: 'beacon', partFan: '4pin-dedicated-toolboard' });
    expect(s.heads[1]).toMatchObject({ hotend: 'rapido-plus-uhf', probe: null });
    expect(s.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
  });

  it('keeps the default filament sensor; without a toolboard it is never moved to the main board: the user picks', () => {
    const s = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), L(1));
    expect(s.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
    expect(sourceOf(s, 'T0.filamentSensor')).toBe('default');
    const mainOnly = L(1);
    mainOnly.heads = [{ ...head, filamentSensor: head.filamentSensor.filter((o) => o.connectedTo === 'controlboard') }];
    const m = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), mainOnly);
    // 2026-12-12: no guessed main board pins (run 3: Klipper shut down on the Octopus's empty sensor input)
    expect(m.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: '' });
    expect(needsBoard(m.heads[0]!.filamentSensor)).toBe(true);
    expect(sourceOf(m, 'T0.filamentSensor')).toBe('moved');
    // 500 IDEX 2026-12-06: the toolboard turns up after the first lists: the sensor goes back to it.
    const back = fitToLists(m, L(1));
    expect(back.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
    expect(sourceOf(back, 'T0.filamentSensor')).toBe('default');
    expect(back.wanted?.['T0.filamentSensor']).toBeUndefined();
    // Your own pick of the main board stays, even when the toolboard is there.
    const mine = fitToLists(setHeadField(m, 0, 'filamentSensor', { id: 'orbiter-smart-sensor', connectedTo: 'controlboard' }), L(1));
    expect(mine.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'controlboard' });
    // …and so does your pick of the toolboard.
    const tb = fitToLists(setHeadField(m, 0, 'filamentSensor', { id: 'orbiter-smart-sensor', connectedTo: 'toolboard' }), L(1));
    expect(tb.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
  });

  it('fresh setup (run 3, 2026-12-12): a default without a board is never guessed; filled only when one board can take it', () => {
    const noBoard = { ...DEFAULTS, toolheads: [{ ...DEFAULTS.toolheads[0]!, filamentSensor: { id: 'orbiter-smart-sensor' } }] };
    const raw = fromPrinterDefaults(noBoard, ['T0', 'T1']);
    expect(raw.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: '' });
    // T0: main board and Toolhead T0 both offer it → an Orbiter sensor goes on Toolhead T0 (user, 2026-12-16); T1: only its toolboard → that one.
    const t1 = { ...head, filamentSensor: head.filamentSensor.filter((o) => o.connectedTo === 'toolboard') };
    const lists = L(2);
    lists.heads = [head, t1];
    const s = fitToLists(raw, lists);
    expect(s.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
    expect(s.heads[1]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
    // A sensor that isn't an Orbiter still waits for the user's pick.
    const gen = { ...raw, heads: raw.heads.map((h, i) => (i ? h : { ...h, filamentSensor: { id: 'generic', connectedTo: '' } })) };
    const glists = L(2);
    glists.heads = [{ ...head, filamentSensor: [...head.filamentSensor, { key: 'generic@controlboard', id: 'generic', title: 'Generic Filament Sensor', connectedTo: 'controlboard' }, { key: 'generic@toolboard', id: 'generic', title: 'Generic Filament Sensor', connectedTo: 'toolboard' }] }, t1];
    expect(needsBoard(fitToLists(gen, glists).heads[0]!.filamentSensor)).toBe(true);
    const picked = fitToLists(setHeadField(s, 0, 'filamentSensor', { id: 'orbiter-smart-sensor', connectedTo: 'toolboard' }), lists);
    expect(needsBoard(picked.heads[0]!.filamentSensor)).toBe(false);
    expect(sourceOf(picked, 'T0.filamentSensor')).toBe('you');
  });

  it('lists every filament sensor like the hotends; one no board has pins for stays picked, unwired', () => {
    const live = head.filamentSensor.filter((o) => o.connectedTo === 'controlboard' && o.id.startsWith('generic'));
    const all = withAllSensors(live);
    expect(all.map((o) => o.id)).toEqual(['generic-inverted', 'generic', 'orbiter-smart-sensor', 'orbiter-sensor']);
    expect(all.find((o) => o.id === 'orbiter-smart-sensor')).toMatchObject({ unwired: true });
    const skrat = L(1);
    skrat.heads = [{ ...head, filamentSensor: all }];
    const s = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), skrat);
    expect(s.heads[0]!.filamentSensor).toEqual({ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' });
    expect(sourceOf(s, 'T0.filamentSensor')).toBe('default');
    expect(sensorWired(s.heads[0]!.filamentSensor, all)).toBe(false);
    expect(sensorWired({ id: 'generic', connectedTo: 'controlboard' }, all)).toBe(true);
  });

  it('groups options into parts by title; the board comes from connectedTo or the tag colour', () => {
    const parts = partsOf(head.partFan.filter((o) => !libraryFanOfChoice(o.id)));
    expect(parts.map((p) => p.title)).toEqual(['Input Voltage PWM', 'Digital PWM on 2-pin port']);
    expect(parts[0]!.variants.map(boardOf)).toEqual(['controlboard', 'toolboard']);
  });

  it('moves a default the boards can’t do to the nearest option and says so (EBB36 has no 4-pin port)', () => {
    const s = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), L(1));
    expect(s.heads[0]!.partFan).toBe('2pin-toolboard');
    expect(s.heads[0]!.xEndstop).toBe('endstop-toolboard');
    expect(sourceOf(s, 'T0.partFan')).toBe('moved');
    expect(sourceOf(s, 'T0.hotend')).toBe('default');
  });

  it('picking a hotend sets its thermistor and marks both as yours', () => {
    let s = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), L(1));
    s = setHeadField(s, 0, 'hotend', 'revo', L(1));
    expect(s.heads[0]!.thermistor).toBe('ATC Semitec 104NT-4-R025H42G');
    expect(sourceOf(s, 'T0.thermistor')).toBe('you');
    expect(pt1000Warning(s.heads[0]!, true)).toBe(false);
  });

  it('the lists query uses values that always fit', () => {
    const s = fitToLists(fromPrinterDefaults(DEFAULTS, ['T0']), L(1));
    const q = listQueryConfig(s, ctx) as { toolheads: Record<string, unknown>[] };
    // with a toolboard: the toolboard's endstop and fans (the main board's aren't offered on the dual carriage, 500 IDEX 2026-12-06)
    expect(q.toolheads[0]).toMatchObject({ axis: 'x', toolboard: 'btt-ebb36-12', partFan: '2pin-toolboard', hotendFan: '2pin-toolboard', xEndstop: 'endstop-toolboard' });
    const bare = listQueryConfig(s, { ...ctx, toolboards: [] }) as { toolheads: Record<string, unknown>[] };
    expect(bare.toolheads[0]).toMatchObject({ toolboard: null, partFan: '2pin', xEndstop: 'endstop' });
    // No controller fan in the printer's defaults: left empty, never the list's first option (2026-12-12).
    expect(s.controllerFan).toBeUndefined();
    expect(sourceOf(s, 'controllerFan')).toBe('default');
  });
});

describe('hardware defaults beyond the toolheads', () => {
  it('takes the chamber light from the printer; the VAOC only on an IDEX', () => {
    expect(fromPrinterDefaults(DEFAULTS, ['T0']).chamberLighting).toEqual({ id: 'dayspring', connectedTo: 'controlboard' });
    expect(fromPrinterDefaults(DEFAULTS, ['T0']).toolheadAlignmentSystem).toBeNull();
    for (const id of ['v-core-4-idex', 'v-core-4-1-idex']) {
      const d = hwDefaultsFromData(FILES, id);
      expect(fromPrinterDefaults(d, ['T0']).toolheadAlignmentSystem).toBeNull();
      expect(fromPrinterDefaults(d, ['T0', 'T1']).toolheadAlignmentSystem).toEqual({ id: 'rat-rig-vaoc', connectedTo: 'controlboard' });
    }
  });
});

describe('fans: Digital PWM on 4-pin port', () => {
  const oct = { name: 'Octopus Pro H723 V1.1', count: 0 };
  const skrat = { name: 'SKRat', count: 2 };
  const ebb = { name: 'EBB36 v1.2', count: 0 };
  const sb = { name: 'SB2209', count: 1 };
  it('no port on the boards', () => {
    expect(fourPinWhy('partFan', { main: oct, toolboard: ebb }, { hotendFans: [] })).toEqual({
      short: 'no 4-pin port',
      long: 'The Octopus Pro H723 V1.1 has no 4-pin fan port. The EBB36 v1.2 has no 4-pin fan port.',
    });
  });
  it('offered when a board has the port (RatOS rules)', () => {
    expect(fourPinWhy('partFan', { main: oct, toolboard: sb }, { hotendFans: [] })).toBeUndefined();
    expect(fourPinWhy('controllerFan', { main: skrat, toolboard: null }, { hotendFans: ['2pin'] })).toBeUndefined();
    expect(fourPinWhy('hotendFan', { main: skrat, toolboard: null }, { controllerFan: '2pin', hotendFans: [] })).toBeUndefined();
  });
  it('port in use by the other fan', () => {
    const w = fourPinWhy('controllerFan', { main: skrat, toolboard: null }, { hotendFans: ['4pin-dedicated'] });
    expect(w?.short).toBe('port in use');
    expect(w?.long).toMatch(/hotend fan is on the SKRat/);
  });
  it('one port is not enough for the hotend fan on a toolboard', () => {
    expect(fourPinWhy('hotendFan', { main: oct, toolboard: sb }, { hotendFans: [] })?.long).toMatch(/SB2209 has one 4-pin fan port; it’s offered for the hotend fan only on boards with two or more/);
  });
  it('adds the greyed option before "No fan", only when missing', () => {
    const L = [
      { key: '2pin', id: '2pin', title: 'Input Voltage PWM' },
      { key: 'none', id: 'none', title: 'No fan' },
    ];
    const out = withFourPin(L, 'controllerFan', { main: oct, toolboard: null }, { hotendFans: [] });
    expect(out.map((o) => o.title)).toEqual(['2- or 3-wire fan · Input Voltage PWM', '4-wire fan on 4-pin port · Digital PWM', 'No fan']);
    expect(out[1]!.why).toBe('no 4-pin port');
    const has = [...L, { key: '4pin-dedicated', id: '4pin-dedicated', title: 'Digital PWM on 4-pin port' }];
    expect(withFourPin(has, 'controllerFan', { main: skrat, toolboard: null }, { hotendFans: [] }).map((o) => o.id)).toEqual(['2pin', 'none', '4pin-dedicated']);
  });
  it('Q332: the choices say what is plugged in, on the main board and on a toolboard', () => {
    const L = ['2pin-toolboard', '4pin-toolboard', '4pin-dedicated-toolboard', 'none'].map((id) => ({ key: id, id, title: 'RatOS title' }));
    expect(withFourPin(L, 'hotendFan', { main: oct, toolboard: sb }, { hotendFans: [] }).map((o) => o.title)).toEqual([
      '2- or 3-wire fan · Input Voltage PWM',
      '4-wire fan on 2-pin port · Digital PWM',
      '4-wire fan on 4-pin port · Digital PWM',
      'RatOS title',
    ]);
  });
});
