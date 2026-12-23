// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it, vi } from 'vitest';

// Units come only from our library (Raven Profiler); tests use stand-ins.
vi.mock('../src/library-mmus.js', () => import('./fixtures/library-mmus.js'));
import {
  addMmu,
  applyFileAction,
  emptyAddons,
  errorText,
  fileRow,
  saveLists,
  connectionLine,
  configFilesFrom,
  isGeneratedFile,
  issueCount,
  ownFiles,
  saveBlock,
  summaryIssues,
  unitLine,
  type ConfigFile,
  type HwHead,
  type HwLists,
  type HwState,
  type SummaryInput,
} from '../src/index.js';

const head = (p: Partial<HwHead> = {}): HwHead => ({
  hotend: 'rapido-plus-uhf',
  thermistor: 'PT1000',
  nozzleType: 'Regular',
  nozzle: 0.4,
  extruder: 'orbiter-2',
  probe: 'beacon',
  filamentSensor: null,
  xEndstop: 'endstop-toolboard',
  yEndstop: 'endstop',
  partFan: '4pin-toolboard',
  hotendFan: '2pin-toolboard',
  xAccelerometer: 'toolboard',
  yAccelerometer: 'toolboard',
  ...p,
});
const hw = (heads: HwHead[]): HwState => ({ heads, controllerFan: '2pin', chamberLighting: null, chamberAirFilter: null, toolheadAlignmentSystem: null, performanceMode: false, stealthchop: false, standstillStealth: false, picked: heads.flatMap((h, i) => (h.hotend ? [`T${i}.hotend`] : [])), moved: [] });
const lists = (fs: { id: string; connectedTo: string }[]): HwLists =>
  ({ hotends: [], extruders: [], probes: [], thermistors: [], controllerFan: [], chamberLighting: [], chamberAirFilter: [], toolheadAlignmentSystem: [], heads: [{ xEndstop: [], yEndstop: [], partFan: [], hotendFan: [], xAccelerometer: [], yAccelerometer: [], filamentSensor: fs.map((f) => ({ key: `${f.id}@${f.connectedTo}`, title: f.id, ...f })) }] }) as HwLists;
const base = (p: Partial<SummaryInput> = {}): SummaryInput => ({
  hw: hw([head()]),
  lists: lists([]),
  mainDetected: true,
  toolboards: [{ name: 'BTT EBB36 v1.2', detected: true }],
  motors: null,
  motionBoards: [],
  addons: emptyAddons(),
  addonNotFlashed: [],
  xEndstopKeep: [],
  ...p,
});

describe('summary checks', () => {
  it('no controller fan picked: a warning that still lets you save (Q333-1)', () => {
    expect(summaryIssues(base()).general.some((i) => i.title === 'No MCU cooling fan')).toBe(false);
    for (const controllerFan of [undefined, 'none']) {
      const w = summaryIssues(base({ hw: { ...hw([head()]), controllerFan } })).general.find((i) => i.title === 'No MCU cooling fan');
      expect(w).toMatchObject({ level: 'warning', fixIn: 5 });
    }
  });
  it('sensorless homing: reminder to tune, error where it can’t work', () => {
    const one = summaryIssues(base({ hw: hw([head({ yEndstop: 'sensorless' })]) })).T0!;
    expect(one.find((i) => /Y homes sensorless/.test(i.title ?? ''))?.level).toBe('warning');
    const two = summaryIssues(base({ hw: hw([head({ xEndstop: 'sensorless' }), head()]) })).T0!;
    expect(two.find((i) => /X can’t home sensorless/.test(i.title ?? ''))?.level).toBe('error');
  });
  it('PT1000 on a toolboard is a warning, never blocks', () => {
    const I = summaryIssues(base());
    expect(I.T0!.map((i) => i.title)).toEqual(['PT1000 on a toolboard: check the jumper']);
    expect(issueCount(I, 'error')).toBe(0);
  });
  it('boards not detected', () => {
    const I = summaryIssues(base({ mainDetected: false, toolboards: [{ name: 'EBB36', detected: false }] }));
    expect(I.general[0]!.text).toMatch(/can’t see your main board/);
    expect(I.T0![0]!.text).toMatch(/can’t see your toolboard/);
  });
  it('X endstop on the main board with a toolboard: asks; "No" keeps it', () => {
    const x = base({ hw: hw([head({ xEndstop: 'endstop', thermistor: 'NTC 100K' })]) });
    expect(summaryIssues(x).T0![0]!.xEndstopAsk).toBe(0);
    expect(summaryIssues({ ...x, xEndstopKeep: [0] }).T0).toEqual([]);
  });
  it('an unwired filament sensor is an error', () => {
    const x = base({ hw: hw([head({ thermistor: 'NTC 100K', filamentSensor: { id: 'orbiter-smart-sensor', connectedTo: 'toolboard' } })]) });
    const I = summaryIssues(x);
    expect(I.T0![0]!.level).toBe('error');
    expect(saveBlock(I, [])).toBe('Fix the 1 error first (red sections).');
    const ok = summaryIssues({ ...x, lists: lists([{ id: 'orbiter-smart-sensor', connectedTo: 'toolboard' }]) });
    expect(ok.T0).toEqual([]);
  });
  it('Q376: T0 with a filament sensor and T1 without warns on T1; single head or both the same: no warning', () => {
    const fs = { id: 'orbiter-smart-sensor', connectedTo: 'toolboard' };
    const L = lists([fs]);
    L.heads.push(L.heads[0]!);
    const two = (a: boolean, b: boolean) =>
      summaryIssues(base({ hw: hw([head({ thermistor: 'NTC 100K', filamentSensor: a ? fs : null }), head({ thermistor: 'NTC 100K', filamentSensor: b ? fs : null })]), lists: L, toolboards: [{ name: 'EBB', detected: true }, { name: 'EBB', detected: true }] }));
    const I = two(true, false);
    expect(I.T0).toEqual([]);
    expect(I.T1).toHaveLength(1);
    expect(I.T1![0]).toMatchObject({ level: 'warning', fixIn: 5, title: 'No filament sensor on this toolhead' });
    expect(I.T1![0]!.text).toMatch(/^T0 has a filament sensor, T1 has none/);
    expect(saveBlock(I, [])).toBeNull();
    expect(two(false, true).T0![0]!.text).toMatch(/^T1 has a filament sensor, T0 has none/);
    expect(two(true, true).T1).toEqual([]);
    expect(two(false, false).T1).toEqual([]);
    expect(summaryIssues(base({ hw: hw([head({ thermistor: 'NTC 100K' })]) })).T0).toEqual([]);
  });
  it('a filament sensor whose board nobody picked blocks saving (nothing is guessed, run 3 2026-12-12)', () => {
    const both = lists([{ id: 'orbiter-smart-sensor', connectedTo: 'controlboard' }, { id: 'orbiter-smart-sensor', connectedTo: 'toolboard' }]);
    const x = base({ hw: hw([head({ thermistor: 'NTC 100K', filamentSensor: { id: 'orbiter-smart-sensor', connectedTo: '' } })]), lists: both });
    const I = summaryIssues(x);
    expect(I.T0).toHaveLength(1);
    expect(I.T0![0]).toMatchObject({ level: 'error', fixIn: 5 });
    expect(I.T0![0]!.title).toMatch(/pick its board/);
    expect(saveBlock(I, [])).toBe('Fix the 1 error first (red sections).');
    const lit = summaryIssues(base({ hw: { ...hw([head({ thermistor: 'NTC 100K' })]), chamberLighting: { id: 'dayspring', connectedTo: '' } } }));
    expect(lit.general.some((g) => /Chamber lighting: pick its board/.test(g.title ?? ''))).toBe(true);
  });
  it('the printer’s default hotend blocks saving until you confirm it’s yours (build checks, 2026-12-23)', () => {
    const h = base().hw;
    const ask = (x: SummaryInput) => summaryIssues(x).T0?.find((i) => i.hotendAsk === 0);
    expect(ask(base({ hw: { ...h, picked: [] } }))?.level).toBe('error');
    expect(ask(base())).toBeUndefined();
  });
  it('a part the printer defaults leave out is an error until picked, never filled with the first option', () => {
    const L1 = lists([]);
    L1.hotends = [{ key: 'revo', id: 'revo', title: 'Revo' }];
    L1.heads[0]!.partFan = [{ key: '2pin', id: '2pin', title: '2pin' }];
    const x = base({ hw: hw([head({ thermistor: 'NTC 100K', hotend: undefined, partFan: undefined })]), lists: L1 });
    const titles = (summaryIssues(x).T0 ?? []).map((i) => i.title);
    expect(titles).toContain('Hotend: not picked');
    expect(titles).toContain('Part cooling fan: not picked');
    expect(titles).not.toContain('Extruder: not picked'); // empty list: nothing to pick from
  });
  it('main board set to CAN: no UUID yet = flash it in Board preparation; with a UUID it needs our engine', () => {
    const noUuid = summaryIssues(base({ mainOnCan: true, canSave: true })).general;
    expect(noUuid.map((i) => [i.level, i.fixIn])).toContainEqual(['error', 4]);
    expect(summaryIssues(base({ mainOnCan: true, mainCanUuid: '027a94e7a31e', canSave: true })).general.filter((i) => i.level === 'error')).toEqual([]);
  });
  it('add-on boards not flashed: warning in the MMU section', () => {
    expect(summaryIssues(base({ addonNotFlashed: ['BTT ViViD buffer'] })).mmu[0]!.text).toMatch(/^BTT ViViD buffer not flashed yet/);
  });
});

const f = (p: Partial<ConfigFile>): ConfigFile => ({ fileName: 'x.cfg', state: 'created', diff: null, exists: false, ...p });

describe('file rows (port of RatOS file-changes.tsx)', () => {
  it('Q522: only RavenOS.cfg is the generated file with the "Make editable" switch', () => {
    expect(isGeneratedFile('RavenOS.cfg')).toBe(true);
    expect(isGeneratedFile('RatOS.cfg')).toBe(false);
  });

  it('RavenOS.cfg: rewritten, no actions', () => {
    const r = fileRow(f({ fileName: 'RavenOS.cfg', state: 'changed', overwrite: true, exists: true }), false, false);
    expect(r).toMatchObject({ intent: 'success', badge: 'Pending changes', actions: [], needsDecision: false });
    expect(r.text).toMatch(/replaces it/);
  });
  it('printer.cfg: updated by itself, can be left out and put back', () => {
    const p = f({ fileName: 'printer.cfg', state: 'changed', overwrite: true, exists: true, changedOnDisk: true });
    const r = fileRow(p, false, false);
    expect(r).toMatchObject({ intent: 'success', badge: 'Pending changes', changedOnDisk: true, needsDecision: false, text: expect.stringMatching(/you wrote yourself stay/) });
    expect(r.actions.map((a) => a.title)).toEqual(['Skip']);
    const skip = applyFileAction(r.actions[0]!.action, 'printer.cfg', [], []);
    expect(skip).toEqual({ ow: [], ig: ['printer.cfg'] });
    const left = fileRow(p, false, true);
    expect(left).toMatchObject({ intent: 'warning', text: expect.stringMatching(/keeps the file it has/) });
    expect(applyFileAction(left.actions[0]!.action, 'printer.cfg', skip.ow, skip.ig)).toEqual({ ow: [], ig: [] });
  });
  it('a new file is added; an unchanged one needs nothing', () => {
    expect(fileRow(f({}), false, false)).toMatchObject({ intent: 'success', badge: 'New file', text: expect.stringMatching(/the save adds it/) });
    expect(fileRow(f({}), false, true)).toMatchObject({ intent: 'warning', text: expect.stringMatching(/won’t get this file/) });
    expect(fileRow(f({ state: 'unchanged', exists: true }), false, false)).toMatchObject({ badge: 'No updates', actions: [], needsDecision: false });
  });
  it('a choice puts a file on one list only', () => {
    expect(applyFileAction('accept', 'p', [], ['p', 'q'])).toEqual({ ow: ['p'], ig: ['q'] });
    expect(applyFileAction('keep', 'p', ['p'], [])).toEqual({ ow: [], ig: ['p'] });
    expect(applyFileAction('write', 'p', [], ['p'])).toEqual({ ow: [], ig: [] });
    expect(applyFileAction('merge', 'p', ['p'], ['p'])).toEqual({ ow: [], ig: [] });
  });
  it('blocks saving while a file needs a decision', () => {
    const r = fileRow(f({ fileName: 'RavenOS.cfg', state: 'changed', exists: true, overwrite: false, changedOnDisk: true }), false, false);
    expect(r.needsDecision).toBe(true);
    expect(saveBlock({ general: [], motion: [], mmu: [], addons: [] }, [r])).toMatch(/Review changes/);
  });
  it('reads the rows as sent, in their order', () => {
    const L = configFilesFrom([
      { fileName: 'printer.cfg', state: 'changed', order: 1, diff: '@@', exists: true, overwrite: false },
      { fileName: 'RavenOS.cfg', state: 'changed', order: 0, diff: null, exists: true, overwrite: true },
      { nope: 1 },
    ]);
    expect(L.map((x) => x.fileName)).toEqual(['RavenOS.cfg', 'printer.cfg']);
  });
});

describe('our files and MMU lines', () => {
  it("the unit's config folder from its library add-on, the macro folder, own lines", () => {
    const a = { ...addMmu(addMmu(emptyAddons(), 'acme-twin'), 'acme-rack'), macros: [{ name: 'm', dir: 'macros-personal', files: [{ name: 'a.cfg', text: '' }] }], configLines: 'x' };
    expect(ownFiles(a).map((x) => [x.fileName, x.from])).toEqual([
      ['acme-twin/', 'ACME Twin add-on · the maker’s config, copied only when not there yet'],
      ['macros-personal/ (1 file)', 'your macros'],
      ['r3dtech-own.cfg', 'your config lines'],
    ]);
    expect(unitLine(a, 1, ['T0'])).toBe('4 slots · feeds T0 · tools T4–T7 → slots 0–3');
  });
});

describe('error text', () => {
  it('drops the IPC prefix', () => {
    expect(errorText("Error invoking remote method 'raven-save': Error: Bad configuration.")).toBe('Bad configuration.');
    expect(errorText('plain')).toBe('plain');
  });
});

describe('editable RavenOS.cfg (decision 38)', () => {
  const ed = (x: Partial<ConfigFile>): ConfigFile => ({ fileName: 'RavenOS.cfg', state: 'changed', diff: '…', exists: true, overwrite: false, ...x });
  it('not edited by you: written without asking, and put on the overwrite list for the save', () => {
    const f1 = ed({ changedOnDisk: false });
    expect(fileRow(f1, false, false)).toMatchObject({ needsDecision: false, intent: 'success' });
    expect(saveLists([f1], [], [], {}).overwriteFiles).toEqual(['RavenOS.cfg']);
  });
  it('edited by you and changed by the configurator: Keep mine · Merge… · Take theirs', () => {
    const f2 = ed({ changedOnDisk: true, diskContent: 'a', newContent: 'b', lastSavedContent: 'c' });
    const r = fileRow(f2, false, false);
    expect(r.needsDecision).toBe(true);
    expect(r.actions.map((a) => a.title)).toEqual(['Keep mine', 'Merge…', 'Take theirs']);
    expect(fileRow(ed({ changedOnDisk: true }), false, false).actions.map((a) => a.title)).toEqual(['Keep mine', 'Take theirs']); // no base: no merge
    expect(fileRow(f2, false, false, true)).toMatchObject({ needsDecision: false, intent: 'success' });
    expect(saveLists([f2], [], ['RavenOS.cfg'], { 'RavenOS.cfg': 'merged' })).toEqual({ overwriteFiles: [], skipFiles: [], mergedFiles: [{ fileName: 'RavenOS.cfg', content: 'merged' }] });
  });
});

describe('CAN toolboards', () => {
  const can = { name: 'EBB36 v1.2', detected: true, bus: 'CAN' as const, uuid: '81d04be6a2c3' };
  it('shows how each board connects', () => {
    expect(connectionLine([can])).toBe('Controlboard: USB · T0 toolboard: CAN (can0) · 81d04be6a2c3');
    expect(connectionLine([null], 'can0', '0a1b2c3d4e5f')).toBe('Controlboard: CAN (can0) · 0a1b2c3d4e5f');
  });
  it('no CAN support or a missing UUID blocks the save with the reason', () => {
    expect(summaryIssues(base({ toolboards: [can] })).T0?.some((i) => i.level === 'error' && /configurator update/.test(i.text))).toBe(true);
    expect(summaryIssues(base({ toolboards: [can], canSave: true })).T0?.some((i) => i.level === 'error')).toBe(false);
    expect(summaryIssues(base({ toolboards: [{ ...can, uuid: undefined }], canSave: true })).T0?.some((i) => /no CAN UUID/.test(i.title ?? ''))).toBe(true);
  });
});
