// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { afterEach, describe, expect, it } from 'vitest';
import { addOwn, emptyAddons, looseNameError, macroDirErrorAt, normAddons, ownIncludes, ownNamesError, MoonrakerClient, ownFiles, ownRowView, planOwnFiles, withOwnIncludes, writeOwnFiles, macroNameOk, motorConstantClashes, parseMotorDb, summaryIssues, type AddonState } from '../src/index.js';
import { defaultState, startFakeMoonraker } from './fake-moonraker.js';

const PCFG = '# printer.cfg\n[include RavenOS.cfg]\n\n### Everything below overrides\n[stepper_x]\nposition_max: 300\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# [beacon]\n';
const st = (x: Partial<AddonState>): AddonState => ({ ...emptyAddons(), ...x });
const macros = (files: [string, string][], dir = 'macros-personal') => [{ name: 'mine', dir, files: files.map(([name, text]) => ({ name, text })) }];

describe('withOwnIncludes', () => {
  it('adds our lines right under [include RavenOS.cfg]', () => {
    const out = withOwnIncludes(PCFG, st({ configLines: 'x', macros: macros([['a.cfg', '']]) }));
    expect(out.split('\n').slice(1, 4)).toEqual(['[include RavenOS.cfg]', '[include macros-personal/*.cfg]', '[include r3dtech-own.cfg]']);
  });
  it('is idempotent and removes lines no longer needed', () => {
    const both = withOwnIncludes(PCFG, st({ configLines: 'x', macros: macros([['a.cfg', '']]) }));
    expect(withOwnIncludes(both, st({ configLines: 'x', macros: macros([['a.cfg', '']]) }))).toBe(both);
    const one = withOwnIncludes(both, st({ configLines: 'x' }));
    expect(one).not.toContain('macros-personal');
    expect(one).toContain('[include r3dtech-own.cfg]');
    expect(withOwnIncludes(one, st({}))).toBe(PCFG);
  });
  it('Q326: a renamed macro folder swaps its include line (the last saved name and the old fixed one go)', () => {
    const before = PCFG.replace('[include RavenOS.cfg]\n', '[include RavenOS.cfg]\n[include old-name/*.cfg]\n[include macros-personal/*.cfg]\n');
    const out = withOwnIncludes(before, st({ macros: macros([['a.cfg', '']], 'include-macros') }), ['[include old-name/*.cfg]']);
    expect(out.split('\n').slice(1, 3)).toEqual(['[include RavenOS.cfg]', '[include include-macros/*.cfg]']);
    expect(out).not.toContain('old-name');
    expect(out).not.toContain('macros-personal');
    // A user's own include of some other folder is never ours to remove.
    const theirs = PCFG.replace('[stepper_x]', '[include extras/*.cfg]\n[stepper_x]');
    expect(withOwnIncludes(theirs, st({}), ['[include old-name/*.cfg]'])).toBe(theirs);
  });
  it('without a RavenOS.cfg include: before the SAVE_CONFIG block', () => {
    const cfg = '[printer]\nkinematics: corexy\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# x\n';
    const out = withOwnIncludes(cfg, st({ configLines: 'x' })).split('\n');
    expect(out[2]).toBe('[include r3dtech-own.cfg]');
    expect(out[3]).toMatch(/SAVE_CONFIG/);
  });
});

describe('writeOwnFiles (fake Moonraker)', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => close?.());

  it('writes own lines + macros, keeps printer files it has no record of (Q348), adds the includes', async () => {
    const state = defaultState();
    state.files.set('config/printer.cfg', PCFG);
    state.files.set('config/macros-personal/old.cfg', '[gcode_macro OLD]\n');
    state.files.set('config/macros-personal/keep.cfg', 'old text');
    const fake = await startFakeMoonraker(state);
    close = fake.close;
    const mr = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key' });
    const r = await writeOwnFiles(mr, st({ configLines: '[gcode_macro MINE]\ngcode:\n  M117 hi\n\n\n', macros: macros([['keep.cfg', 'new text'], ['sub/x.cfg', ''], ['../evil.cfg', '']]) }));
    expect(r.written).toEqual(['r3dtech-own.cfg']);
    expect(r.removed).toEqual([]);
    expect(r.kept).toEqual([
      { path: 'macros-personal/keep.cfg', kind: 'edited' },
      { path: 'macros-personal/old.cfg', kind: 'extra' },
    ]);
    expect(r.skipped).toEqual(['macros-personal/sub/x.cfg', 'macros-personal/../evil.cfg']);
    expect(r.printerCfg).toBe('changed');
    expect(state.files.get('config/r3dtech-own.cfg')).toBe('[gcode_macro MINE]\ngcode:\n  M117 hi\n');
    expect(state.files.get('config/macros-personal/keep.cfg')).toBe('old text');
    expect(state.files.has('config/macros-personal/old.cfg')).toBe(true);
    expect(state.files.get('config/printer.cfg')).toContain('[include RavenOS.cfg]\n[include macros-personal/*.cfg]\n[include r3dtech-own.cfg]\n');
    // Second run: nothing changes in printer.cfg.
    expect((await writeOwnFiles(mr, st({ configLines: 'x', macros: macros([['keep.cfg', 'new text']]) }))).printerCfg).toBe('unchanged');
  });

  it('Q326: writes to the chosen folder, remembers it, refuses a bad name', async () => {
    const files = new Map<string, string>([['printer.cfg', PCFG.replace('[include RavenOS.cfg]\n', '[include RavenOS.cfg]\n[include old-name/*.cfg]\n')]]);
    const db = new Map<string, unknown>([['macros_dir', 'old-name']]);
    const mr = {
      uploadFile: async (_r: string, p: string, t: Uint8Array | string) => void files.set(p, String(t)),
      deleteFile: async (_r: string, p: string) => void files.delete(p),
      downloadText: async (_r: string, p: string) => files.get(p) ?? '',
      listFiles: async () => [...files.keys()].map((path) => ({ path, modified: 0, size: 0, permissions: 'rw' })),
      dbGet: async (_n: string, k: string) => db.get(k),
      dbSet: async (_n: string, k: string, v: unknown) => void db.set(k, v),
    };
    const r = await writeOwnFiles(mr, st({ macros: macros([['a.cfg', 'x']], 'include-macros') }));
    expect(r.written).toEqual(['include-macros/a.cfg']);
    expect(files.get('printer.cfg')).toContain('[include RavenOS.cfg]\n[include include-macros/*.cfg]\n');
    expect(files.get('printer.cfg')).not.toContain('old-name');
    expect(db.get('own_includes')).toEqual(['[include include-macros/*.cfg]']);
    await expect(writeOwnFiles(mr, st({ macros: macros([['a.cfg', 'x']], 'RavenOS') }))).rejects.toThrow(/used by RavenOS/);
  });

  it('nothing of yours: printer.cfg untouched, macro folder left alone', async () => {
    const state = defaultState();
    state.files.set('config/printer.cfg', PCFG);
    state.files.set('config/macros-personal/old.cfg', 'x');
    const fake = await startFakeMoonraker(state);
    close = fake.close;
    const mr = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key' });
    const r = await writeOwnFiles(mr, st({}));
    expect(r).toEqual({ written: [], removed: [], skipped: [], printerCfg: 'unchanged' });
    expect(state.files.has('config/macros-personal/old.cfg')).toBe(true);
  });

  it('Q348: a file you changed on the printer is kept and listed; "Use Configurator’s" takes the PC copy', async () => {
    const files = new Map<string, string>([['printer.cfg', PCFG]]);
    const db = new Map<string, unknown>();
    const mr = {
      uploadFile: async (_r: string, p: string, t: Uint8Array | string) => void files.set(p, String(t)),
      deleteFile: async (_r: string, p: string) => void files.delete(p),
      downloadText: async (_r: string, p: string) => files.get(p) ?? '',
      listFiles: async () => [...files.keys()].map((path) => ({ path, modified: 0, size: 0, permissions: 'rw' })),
      dbGet: async (_n: string, k: string) => db.get(k),
      dbSet: async (_n: string, k: string, v: unknown) => void db.set(k, v),
    };
    const s1 = st({ configLines: 'x', macros: macros([['a.cfg', 'A1'], ['b.cfg', 'B1']]) });
    expect((await writeOwnFiles(mr, s1)).written).toEqual(['r3dtech-own.cfg', 'macros-personal/a.cfg', 'macros-personal/b.cfg']);
    // Same again: nothing written (no needless Klipper restart).
    expect(await writeOwnFiles(mr, s1)).toEqual({ written: [], removed: [], skipped: [], printerCfg: 'unchanged' });
    // You edit a.cfg on the printer and add c.cfg there; on the PC a.cfg and b.cfg change.
    files.set('macros-personal/a.cfg', 'A-printer');
    files.set('macros-personal/c.cfg', 'C');
    const s2 = st({ configLines: 'x', macros: macros([['a.cfg', 'A2'], ['b.cfg', 'B2']]) });
    expect((await planOwnFiles(mr, s2)).notes).toEqual([
      { path: 'macros-personal/a.cfg', kind: 'edited' },
      { path: 'macros-personal/c.cfg', kind: 'extra' },
    ]);
    const r = await writeOwnFiles(mr, s2);
    expect(r.written).toEqual(['macros-personal/b.cfg']);
    expect(r.removed).toEqual([]);
    expect(files.get('macros-personal/a.cfg')).toBe('A-printer');
    expect(files.get('macros-personal/c.cfg')).toBe('C');
    // Still listed on the next save (until you decide).
    expect((await planOwnFiles(mr, s2)).notes.map((n) => n.path)).toEqual(['macros-personal/a.cfg', 'macros-personal/c.cfg']);
    // b.cfg leaves your folder: it's still what the app wrote, so it goes.
    const s3 = st({ configLines: 'x', macros: macros([['a.cfg', 'A2']]) });
    expect((await writeOwnFiles(mr, s3)).removed).toEqual(['macros-personal/b.cfg']);
    // Use Configurator's: the PC copy of a.cfg, c.cfg removed.
    const r2 = await writeOwnFiles(mr, s3, ['macros-personal/a.cfg', 'macros-personal/c.cfg']);
    expect(r2.written).toEqual(['macros-personal/a.cfg']);
    expect(r2.removed).toEqual(['macros-personal/c.cfg']);
    expect(files.get('macros-personal/a.cfg')).toBe('A2');
    expect((await planOwnFiles(mr, s3)).notes).toEqual([]);
    // Your own config lines follow the same rule.
    files.set('r3dtech-own.cfg', 'edited on the printer\n');
    expect((await planOwnFiles(mr, st({ configLines: 'y', macros: macros([['a.cfg', 'A2']]) }))).notes).toEqual([{ path: 'r3dtech-own.cfg', kind: 'edited' }]);
  });

  it('A13: each file gets a state, and the Summary row says "No updates" when all are the same on the printer', async () => {
    const files = new Map<string, string>([['printer.cfg', PCFG]]);
    const db = new Map<string, unknown>();
    const mr = {
      uploadFile: async (_r: string, p: string, t: Uint8Array | string) => void files.set(p, String(t)),
      deleteFile: async (_r: string, p: string) => void files.delete(p),
      downloadText: async (_r: string, p: string) => files.get(p) ?? '',
      listFiles: async () => [...files.keys()].map((path) => ({ path, modified: 0, size: 0, permissions: 'rw' })),
      dbGet: async (_n: string, k: string) => db.get(k),
      dbSet: async (_n: string, k: string, v: unknown) => void db.set(k, v),
    };
    const s1 = st({ configLines: 'x', macros: macros([['a.cfg', 'A1'], ['b.cfg', 'B1']]) });
    const row = (s: AddonState, states: Record<string, never> | Awaited<ReturnType<typeof planOwnFiles>>['states']) => ownFiles(s).map((o) => ownRowView(o, states).badge);
    // Nothing on the printer yet: all new.
    const p0 = await planOwnFiles(mr, s1);
    expect(p0.states).toEqual({ 'r3dtech-own.cfg': 'new', 'macros-personal/a.cfg': 'new', 'macros-personal/b.cfg': 'new' });
    expect(row(s1, p0.states)).toEqual(['New file', 'New file']);
    // Not read yet: the plain rows as before.
    expect(row(s1, {})).toEqual(['New file', 'New file']);
    await writeOwnFiles(mr, s1);
    // Byte for byte the same on the printer (also when the app has no record of writing them).
    db.clear();
    const p1 = await planOwnFiles(mr, s1);
    expect(Object.values(p1.states)).toEqual(['same', 'same', 'same']);
    expect(row(s1, p1.states)).toEqual(['No updates', 'No updates']);
    // One file changed on the PC, one edited on the printer.
    await writeOwnFiles(mr, s1);
    files.set('macros-personal/b.cfg', 'B-printer');
    const s2 = st({ configLines: 'x', macros: macros([['a.cfg', 'A2'], ['b.cfg', 'B1'], ['c.cfg', 'C']]) });
    const p2 = await planOwnFiles(mr, s2);
    expect(p2.states).toEqual({ 'r3dtech-own.cfg': 'same', 'macros-personal/a.cfg': 'update', 'macros-personal/b.cfg': 'edited', 'macros-personal/c.cfg': 'new' });
    expect(ownRowView(ownFiles(s2)[0]!, p2.states)).toEqual({ badge: 'Pending changes', text: '1 new · 1 updated.' });
    expect(row(s2, p2.states)[1]).toBe('No updates');
  });

  it('macro names', () => {
    expect(macroNameOk('My Macros.cfg')).toBe(true);
    expect(macroNameOk('a/b.cfg')).toBe(false);
    expect(macroNameOk('..cfg')).toBe(false);
    expect(macroNameOk('x.txt')).toBe(false);
  });
});

describe('motorConstantClashes (the 500, 2026-12-12)', () => {
  const db = parseMotorDb('[motor_constants ldo-42sth60-3004ah]\nresistance: 1.2\nsteps_per_revolution: 200\n');
  const files = [
    { name: 'tmc_autotune.cfg', text: '[motor_constants LDO-42STH60-3004AH]\nresistance: 1.2\n\n[motor_constants acme-42x]\nresistance: 1\n' },
    { name: 'macros.cfg', text: '[gcode_macro HI]\ngcode: M118 hi\n' },
  ];
  const s: AddonState = { ...emptyAddons(), macros: [{ name: 'R3DTech', dir: 'R3DTech', files }] };
  it('finds a motor Autotune already has, not one it lacks', () => {
    expect(motorConstantClashes(s, db)).toEqual([{ file: 'R3DTech/tmc_autotune.cfg', motor: 'LDO-42STH60-3004AH' }]);
    expect(motorConstantClashes(s, null)).toEqual([]);
  });
  it('blocks the save on the Summary (Klipper would not start)', () => {
    const issues = (addons: AddonState) => summaryIssues({ hw: { heads: [], chamberLighting: null, chamberAirFilter: null, toolheadAlignmentSystem: null, performanceMode: false, stealthchop: false, standstillStealth: false, picked: [], moved: [] } as never, lists: null, mainDetected: true, toolboards: [], motors: null, motionBoards: [], addons, addonNotFlashed: [], xEndstopKeep: [], autotune: db }).addons;
    expect(issues(s)).toEqual([expect.objectContaining({ level: 'error', title: expect.stringMatching(/defined twice/), fixIn: 7 })]);
  });
});

describe('several macro folders + loose files (design-own-macros-multi, Q455 = 2)', () => {
  const two = (): AddonState =>
    st({
      macros: [
        { name: 'A', dir: 'A', files: [{ name: 'a.cfg', text: 'A' }] },
        { name: 'B', dir: 'B', files: [{ name: 'b.cfg', text: 'B' }] },
      ],
      looseFiles: [{ name: 'park.cfg', text: 'P' }],
    });
  it('one include line per folder and per loose file, in order', () => {
    expect(ownIncludes(two())).toEqual(['[include A/*.cfg]', '[include B/*.cfg]', '[include park.cfg]']);
    const out = withOwnIncludes(PCFG, two()).split('\n');
    expect(out.slice(1, 5)).toEqual(['[include RavenOS.cfg]', '[include A/*.cfg]', '[include B/*.cfg]', '[include park.cfg]']);
  });
  it('removing a folder or a file drops only its line (the last save wrote it)', () => {
    const both = withOwnIncludes(PCFG, two());
    const s = two();
    const less = { ...s, macros: [s.macros[1]!], looseFiles: [] };
    const out = withOwnIncludes(both, less, ownIncludes(s));
    expect(out).not.toContain('[include A/*.cfg]');
    expect(out).not.toContain('[include park.cfg]');
    expect(out).toContain('[include B/*.cfg]');
  });
  it('writes both folders and the loose file into config/, and records the lines', async () => {
    const files = new Map<string, string>([['printer.cfg', PCFG]]);
    const db = new Map<string, unknown>();
    const mr = {
      uploadFile: async (_r: string, p: string, t: Uint8Array | string) => void files.set(p, String(t)),
      deleteFile: async (_r: string, p: string) => void files.delete(p),
      downloadText: async (_r: string, p: string) => files.get(p) ?? '',
      listFiles: async () => [...files.keys()].map((path) => ({ path, modified: 0, size: 0, permissions: 'rw' })),
      dbGet: async (_n: string, k: string) => db.get(k),
      dbSet: async (_n: string, k: string, v: unknown) => void db.set(k, v),
    };
    const r = await writeOwnFiles(mr, two());
    expect(r.written).toEqual(['A/a.cfg', 'B/b.cfg', 'park.cfg']);
    expect(db.get('own_includes')).toEqual(['[include A/*.cfg]', '[include B/*.cfg]', '[include park.cfg]']);
    // Folder A removed: its line goes, its files stay on the Pi.
    const s = two();
    await writeOwnFiles(mr, { ...s, macros: [s.macros[1]!] });
    expect(files.get('printer.cfg')).not.toContain('[include A/*.cfg]');
    expect(files.get('A/a.cfg')).toBe('A');
  });
  it('a loose file the app never wrote is kept and listed (Q348)', async () => {
    const files = new Map<string, string>([['printer.cfg', PCFG], ['park.cfg', 'theirs']]);
    const mr = {
      downloadText: async (_r: string, p: string) => files.get(p) ?? '',
      listFiles: async () => [...files.keys()].map((path) => ({ path, modified: 0, size: 0, permissions: 'rw' })),
      dbGet: async () => undefined,
    };
    const p = await planOwnFiles(mr, two());
    expect(p.notes).toEqual([{ path: 'park.cfg', kind: 'edited' }]);
    expect(p.uploads.map((u) => u.path)).not.toContain('park.cfg');
  });
  it('names: same folder twice, a reserved file, a clash, refused before writing', async () => {
    const s = two();
    expect(macroDirErrorAt([...s.macros, { ...s.macros[0]!, name: 'X', dir: 'a' }], 2)).toMatch(/already uses/);
    expect(looseNameError([{ name: 'printer.cfg', text: '' }], 0)).toMatch(/written by RavenOS/);
    expect(looseNameError([{ name: 'RavenOS.cfg', text: '' }], 0)).toMatch(/written by RavenOS/);
    expect(looseNameError([{ name: 'my park.cfg', text: '' }], 0)).toMatch(/plain file name/);
    expect(looseNameError([{ name: 'a.cfg', text: '' }, { name: 'A.cfg', text: '' }], 1)).toMatch(/already uses/);
    expect(ownNamesError({ ...s, looseFiles: [{ name: 'printer.cfg', text: '' }] })).toMatch(/printer\.cfg/);
    const mr = { downloadText: async () => '', listFiles: async () => [], dbGet: async () => undefined };
    await expect(planOwnFiles(mr, { ...s, looseFiles: [{ name: 'printer.cfg', text: '' }] })).rejects.toThrow(/written by RavenOS/);
  });
  it('adding: same folder name replaces its files, same file name its text; names made valid', () => {
    let s = addOwn(st({}), [{ name: 'A', dir: 'A', files: [{ name: 'a.cfg', text: '1' }] }], [{ name: 'My Park.cfg', text: 'x' }]);
    s = addOwn(s, [{ name: 'A', dir: 'A', files: [{ name: 'a2.cfg', text: '2' }] }, { name: 'B', dir: 'B', files: [] }], [{ name: 'My Park.cfg', text: 'y' }]);
    expect(s.macros.map((m) => [m.dir, m.files.map((f) => f.name)])).toEqual([
      ['A', ['a2.cfg']],
      ['B', []],
    ]);
    expect(s.looseFiles).toEqual([{ name: 'My-Park.cfg', text: 'y' }]);
  });
  it('older saved progress (one folder or none) reads as a list', () => {
    const old = { ...st({}), macros: { name: 'm', dir: 'm', files: [] } } as unknown as AddonState;
    expect(normAddons(old).macros).toEqual([{ name: 'm', dir: 'm', files: [] }]);
    expect(normAddons({ ...st({}), macros: null } as unknown as AddonState).macros).toEqual([]);
  });
});
