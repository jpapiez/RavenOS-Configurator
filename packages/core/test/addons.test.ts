// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it, vi } from 'vitest';

// Units come only from our library (Raven Profiler); tests use stand-ins.
vi.mock('../src/library-mmus.js', () => import('./fixtures/library-mmus.js'));
import {
  addonScriptResult,
  addMmu,
  isPiAddonId,
  libraryAddons,
  cameraScreen,
  emptyAddons,
  githubName,
  macroDirError,
  macroDirFrom,
  macrosFromFolder,
  mmuKinds,
  mmuOption,
  ownIncludes,
  removeMmu,
  setMmu,
  toolMap,
  toolRange,
  unitName,
  willInstall,
  willRemove,
} from '../src/addons.js';

describe('MMUs', () => {
  it('adds any number of units, each with its own slot count, default feed T0', () => {
    let s = addMmu(emptyAddons(), 'acme-twin');
    s = addMmu(s, 'acme-rack');
    s = setMmu(s, 1, { slots: 8, feed: 1 });
    expect(s.mmus).toEqual([
      { type: 'acme-twin', slots: 4, feed: 0 },
      { type: 'acme-rack', slots: 8, feed: 1 },
    ]);
    expect(unitName(s.mmus, 1)).toBe('ACME Rack 2');
    expect(removeMmu(s, 0).mmus).toEqual([{ type: 'acme-rack', slots: 8, feed: 1 }]);
  });

  it('a unit not in our library is never added, and is dropped from saved progress', async () => {
    const { knownMmus } = await import('../src/addons.js');
    expect(addMmu(emptyAddons(), 'vivid').mmus).toEqual([]);
    const old = { ...emptyAddons(), mmus: [{ type: 'vivid', slots: 4, feed: 0 }, { type: 'acme-rack', slots: 4, feed: 0 }] };
    expect(knownMmus(old).mmus).toEqual([{ type: 'acme-rack', slots: 4, feed: 0 }]);
  });

  it('numbers tools across units (never a fixed T0–T3)', () => {
    const s = setMmu(addMmu(addMmu(emptyAddons(), 'acme-twin'), 'acme-rack'), 1, { slots: 8 });
    expect(toolRange(s.mmus, 0)).toEqual({ first: 0, last: 3 });
    expect(toolRange(s.mmus, 1)).toEqual({ first: 4, last: 11 });
    const m = toolMap(s.mmus);
    expect(m).toHaveLength(12);
    expect(m[0]).toEqual({ tool: 0, unit: 1, slot: 0 });
    expect(m[4]).toEqual({ tool: 4, unit: 2, slot: 0 });
    expect(m[11]).toEqual({ tool: 11, unit: 2, slot: 7 });
  });

  it('the Add list is our library, with slot ranges', () => {
    expect(mmuKinds().map(mmuOption)).toEqual(['ACME Twin · 4 slots', 'ACME Rack · 4–12 slots']);
  });
});

/** On every printer (Q605). */
const AUTOTUNE = { name: 'Klipper TMC Autotune', repo: 'andrewmcgr/klipper_tmc_autotune', forWhat: 'Driver tuning · GPL-3.0', piId: 'klipper_tmc_autotune' };

describe('Will also install', () => {
  it('only TMC Autotune without Beacon or MMU', () => {
    expect(willInstall(emptyAddons(), ['bltouch', null])).toEqual([AUTOTUNE]);
  });
  it('Beacon plugin, one plugin per unit kind from its library add-on, GitHub add-ons as Community', () => {
    let s = addMmu(addMmu(addMmu(emptyAddons(), 'acme-rack'), 'acme-twin'), 'acme-twin');
    s = { ...s, github: ['https://github.com/acme/leds'] };
    expect(willInstall(s, ['beacon', null])).toEqual([
      AUTOTUNE,
      { name: 'Beacon plugin', repo: 'beacon_klipper', forWhat: 'Beacon probe', piId: 'beacon' },
      { name: 'Rack plugin (rack-plugin)', repo: 'acme/rack-plugin', forWhat: 'ACME Rack · MIT', piId: 'rack-plugin' },
      { name: 'Twin plugin (ACME_TWIN)', repo: 'acme/ACME_TWIN', forWhat: 'ACME Twin · GPL-3.0', piId: 'ACME_TWIN' },
      { name: 'acme/leds', repo: 'https://github.com/acme/leds', forWhat: 'Community', community: true },
    ]);
  });
  it('the Pi installs Beacon, every library add-on (drivers and units), nothing else', () => {
    expect(libraryAddons().map((a) => a.name)).toEqual(['klipper_tmc_autotune', 'tmc-4671', 'ACME_TWIN', 'rack-plugin']);
    expect(['beacon', 'tmc-4671', 'ACME_TWIN', 'vivid', 'tmc4671'].map(isPiAddonId)).toEqual([true, true, true, false, false]);
  });
});

describe('ravenos-addon.sh answer', () => {
  const run = (...l: string[]) => l.map((x) => `ravenos-addon: ${x}`).join('\n');
  it('installed = something changed, already = nothing did', () => {
    expect(addonScriptResult(0, run('downloading the Beacon plugin', 'linked beacon.py into Klipper', 'beacon installed'))).toEqual({ state: 'installed' });
    expect(addonScriptResult(0, run('beacon already installed'))).toEqual({ state: 'already' });
  });
  it('a failure shows the last line printed', () => {
    expect(addonScriptResult(3, run("unknown add-on 'x'"))).toEqual({ error: "unknown add-on 'x'" });
    expect(addonScriptResult(128, run('downloading the Beacon plugin') + '\nfatal: unable to access github.com')).toEqual({ error: 'fatal: unable to access github.com' });
    expect(addonScriptResult(0, run('linked beacon.py into Klipper'))).toEqual({ error: 'linked beacon.py into Klipper' });
    expect(addonScriptResult(1, 'pip: error')).toEqual({ error: 'pip: error' });
    expect(addonScriptResult(1, '')).toEqual({ error: 'The add-on installer stopped (exit 1).' });
  });
});

describe('own files', () => {
  it('copies only .cfg files and names the folder', () => {
    const m = macrosFromFolder([
      { path: 'my-macros/start.cfg', text: '[gcode_macro START]' },
      { path: 'my-macros/README.md', text: '#' },
      { path: 'my-macros/sub/park.cfg', text: '' },
    ]);
    expect(m).toEqual({
      name: 'my-macros',
      dir: 'my-macros',
      files: [
        { name: 'start.cfg', text: '[gcode_macro START]' },
        { name: 'sub/park.cfg', text: '' },
      ],
    });
    expect(macrosFromFolder([{ path: 'x/readme.txt', text: '' }])).toBeNull();
  });
  it('Q326: the folder on the Pi takes the picked folder’s name, made safe; ours are refused', () => {
    expect(macroDirFrom('my-macros')).toBe('my-macros');
    expect(macroDirFrom('My Klipper Macros!')).toBe('My-Klipper-Macros');
    expect(macroDirFrom('  .hidden')).toBe('hidden');
    expect(macroDirFrom('***')).toBe('macros');
    expect(macroDirFrom('RavenOS')).toBe('RavenOS-macros');
    expect(macroDirError('include-macros')).toBeNull();
    expect(macroDirError('')).toMatch(/name/);
    expect(macroDirError('a b')).toMatch(/no spaces/);
    expect(macroDirError('a/b')).toMatch(/no spaces/);
    expect(macroDirError('..')).toBeTruthy();
    expect(macroDirError('mmu')).toMatch(/RavenOS or an add-on/);
  });
  it('one include line each', () => {
    const s = { ...emptyAddons(), macros: [{ name: 'm', dir: 'macros-personal', files: [] }], configLines: '[gcode_macro X]\n' };
    expect(ownIncludes(s)).toEqual(['[include macros-personal/*.cfg]', '[include r3dtech-own.cfg]']);
    expect(ownIncludes(emptyAddons())).toEqual([]);
  });
  it('reads GitHub links', () => {
    expect(githubName('https://github.com/Arksine/moonraker.git')).toBe('Arksine/moonraker');
    expect(githubName('github.com/a/b/tree/main')).toBe('a/b');
    expect(githubName('https://gitlab.com/a/b')).toBeNull();
  });
});

describe('camera & screen', () => {
  it('from the update manager', () => {
    expect(cameraScreen(['klipper', 'crowsnest', 'KlipperScreen'])).toEqual({ camera: 'crowsnest', screen: 'KlipperScreen' });
    expect(cameraScreen(['klipper', 'beacon'])).toEqual({ camera: 'none', screen: 'none' });
  });
});

describe('A4: driver add-ons (TMC4671)', () => {
  it('a motor on the TMC4671 brings its library add-on (beta); no TMC4671 → removed on save', async () => {
    const { willInstall, willRemove, emptyAddons, addonScriptResult } = await import('../src/addons.js');
    const w = willInstall(emptyAddons(), [], ['BTT-TMC2209-13', 'TMC4671', 'TMC4671']);
    expect(w).toEqual([AUTOTUNE, { name: 'TMC4671 plugin', repo: 'andrewmcgr/tmc-4671', forWhat: 'TMC4671 driver · GPL-3.0', beta: true, piId: 'tmc-4671' }]);
    expect(willRemove(w)).toEqual(['ACME_TWIN', 'rack-plugin']);
    expect(willRemove(willInstall(emptyAddons(), ['beacon']))).toEqual(['tmc-4671', 'ACME_TWIN', 'rack-plugin']);
    expect(addonScriptResult(0, 'ravenos-addon: unlinked tmc4671.py from Klipper\nravenos-addon: tmc-4671 removed')).toEqual({ state: 'removed' });
    expect(addonScriptResult(0, 'ravenos-addon: tmc-4671 not installed')).toEqual({ state: 'absent' });
  });
});

describe('A5: units from the library (plugin, maker config, include line)', () => {
  it('a unit brings its add-on; removing the unit removes it on save', async () => {
    const { willInstall, willRemove, emptyAddons, addMmu, removeMmu } = await import('../src/addons.js');
    const s = addMmu(emptyAddons(), 'acme-twin');
    expect(willRemove(willInstall(s, []))).toEqual(['tmc-4671', 'rack-plugin']);
    expect(willRemove(willInstall(removeMmu(s, 0), []))).toEqual(['tmc-4671', 'ACME_TWIN', 'rack-plugin']);
  });
  it("printer.cfg gets the unit's include line while picked and loses it without", async () => {
    const { withOwnIncludes, emptyAddons, addMmu } = await import('../src/index.js');
    const cfg = '[include RavenOS.cfg]\n\n[printer]\n';
    const withV = withOwnIncludes(cfg, addMmu(emptyAddons(), 'acme-twin'));
    expect(withV).toBe(`[include RavenOS.cfg]\n[include acme-twin/twin.cfg]\n\n[printer]\n`);
    expect(withOwnIncludes(withV, addMmu(addMmu(emptyAddons(), 'acme-twin'), 'acme-twin'))).toBe(withV);
    expect(withOwnIncludes(withV, emptyAddons())).toBe(cfg);
  });
  it("the Summary lists the maker's config folder once, even with two units", async () => {
    const { ownFiles } = await import('../src/summary.js');
    const { emptyAddons, addMmu } = await import('../src/addons.js');
    const f = ownFiles(addMmu(addMmu(addMmu(emptyAddons(), 'acme-twin'), 'acme-twin'), 'acme-rack'));
    expect(f.map((x) => x.fileName)).toEqual(['acme-twin/']);
  });
});

describe('Q536: one row per kind with a Units counter (1–4)', () => {
  it('groups units of the same kind and toolhead; Units adds/removes at the end of the row', async () => {
    const { mmuRows, setRowUnits, addRow, removeRow, rowName, rowTools, addableKinds, setRow } = await import('../src/addons.js');
    let s = addRow(emptyAddons(), 'acme-twin');
    s = addRow(s, 'acme-rack');
    expect(addRow(s, 'acme-twin')).toBe(s); // one toolhead: a kind gets one row
    expect(addableKinds(s).map((k) => k.id)).not.toContain('acme-twin');
    s = setRowUnits(s, 0, 2);
    expect(mmuRows(s.mmus)).toEqual([
      { type: 'acme-twin', feed: 0, first: 0, count: 2 },
      { type: 'acme-rack', feed: 0, first: 2, count: 1 },
    ]);
    expect(rowName(s.mmus, mmuRows(s.mmus)[0]!)).toBe('Twin · units 1–2');
    expect(rowName(s.mmus, mmuRows(s.mmus)[1]!)).toMatch(/· unit 3$/);
    expect(rowTools(s.mmus, mmuRows(s.mmus)[0]!)).toEqual({ first: 0, last: 7, slots: 8 });
    expect(setRowUnits(s, 0, 9).mmus.filter((u) => u.type === 'acme-twin')).toHaveLength(4);
    expect(setRowUnits(s, 0, 0).mmus.filter((u) => u.type === 'acme-twin')).toHaveLength(1);
    expect(removeRow(s, 0).mmus.map((u) => u.type)).toEqual(['acme-rack']);
    // IDEX: the same kind may feed the other toolhead as its own row; feed applies to the whole row
    const i = addRow(addRow(emptyAddons(), 'acme-twin', 2), 'acme-twin', 2);
    expect(i.mmus.map((u) => u.feed)).toEqual([0, 1]);
    expect(mmuRows(setRow(setRowUnits(i, 0, 2), 0, { feed: 1 }).mmus).map((r) => r.count)).toEqual([3]);
  });
});

describe('Q516 mock-up: Macros choice per row', () => {
  it('offers the sets the profile lists; the pick applies to the whole row and survives Units changes', async () => {
    const { addRow, setRow, setRowUnits, macroSets, macroLabel, mmuKind } = await import('../src/addons.js');
    expect(macroSets(mmuKind('acme-twin'))).toEqual(['maker']); // no list = no choice shown
    expect(macroSets({ ...mmuKind('acme-twin')!, macros: ['ravenos', 'maker'] })).toEqual(['ravenos', 'maker']);
    expect(macroLabel({ ...mmuKind('acme-twin')!, maker: 'BIGTREETECH' }, 'maker')).toBe('BTT’s own macros');
    expect(macroLabel(mmuKind('acme-twin'), 'ravenos')).toBe('RavenOS MMU macros (beta)');
    const s = setRowUnits(setRow(addRow(emptyAddons(), 'acme-twin'), 0, { macros: 'ravenos' }), 0, 3);
    expect(s.mmus.map((u) => u.macros)).toEqual(['ravenos', 'ravenos', 'ravenos']);
  });
});
