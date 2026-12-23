// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  mainsailCanCompare,
  mainsailLeftOut,
  mainsailMissingMacros,
  mainsailOtherPrinter,
  mainsailParts,
  mainsailPrinterName,
  macrosFromObjects,
  readMainsailFile,
  restoreMainsailUi,
  mainsailThemeFirst,
  vaocWebcamPath,
  webcamItem,
  type MainsailUi,
} from '../src/index.js';

// The 500's own file (Mainsail → Settings → General → Backup, 2026-12-12).
const TEXT = readFileSync(new URL('./fixtures/backup-mainsail.json', import.meta.url), 'utf8');
const file = (): MainsailUi => readMainsailFile('backup-mainsail.json', TEXT) as MainsailUi;

function fakeMr() {
  const db: Record<string, unknown> = {};
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  return {
    db,
    posts,
    dbSet: async (ns: string, key: string, value: unknown) => void (db[`${ns}.${key}`] = value),
    postJson: async <T,>(path: string, body: unknown) => {
      posts.push({ path, body: body as Record<string, unknown> });
      return {} as T;
    },
  };
}

describe('readMainsailFile', () => {
  it('reads a Mainsail UI file', () => {
    expect(file().data.dashboard).toBeTruthy();
    expect(file().off).toEqual([]);
  });
  it('refuses what isn’t one, with a plain message', () => {
    expect(readMainsailFile('x.json', 'not json')).toEqual({ error: expect.stringContaining('can’t be read as JSON') });
    expect(readMainsailFile('x.json', '{"foo":{}}')).toEqual({ error: expect.stringContaining('Settings → General → Backup') });
    expect(readMainsailFile('x.json', '[1,2]')).toHaveProperty('error');
  });
});

describe('mainsailParts', () => {
  it('one line per part of the 500’s file', () => {
    const p = mainsailParts(file());
    expect(p.map((x) => x.id)).toEqual(['dashboard', 'macros', 'presets', 'look', 'controls', 'cameras']);
    expect(p.find((x) => x.id === 'dashboard')!.detail).toBe('4 screen sizes');
    expect(p.find((x) => x.id === 'macros')!.detail).toBe('5 groups · 25 buttons');
    expect(p.find((x) => x.id === 'presets')!.detail).toBe('3 presets');
    expect(p.find((x) => x.id === 'look')!.detail).toContain('“RatRig 500 IDEX”');
    expect(p.find((x) => x.id === 'cameras')!.detail).toBe('Watcher');
  });
  it('unknown Mainsail keys go with "other"; Moonraker data is left out (Q336 = 1)', () => {
    const ui = file();
    ui.data = { ...ui.data, editor: { tabSize: 2 }, timelapse: { enabled: true }, initVersion: { v: 1 } };
    expect(mainsailParts(ui).find((x) => x.id === 'other')!.detail).toBe('editor');
    expect(mainsailLeftOut(ui)).toEqual(['timelapse']);
  });
  it('a gcodeViewer with only the old cache is no part of its own', () => {
    const ui = file();
    ui.data = { gcodeViewer: ui.data.gcodeViewer, general: ui.data.general };
    expect(mainsailParts(ui).map((x) => x.id)).toEqual(['look']);
  });
});

describe('checks', () => {
  it('printer name from the file (Q338 = 2)', () => expect(mainsailPrinterName(file())).toBe('RatRig 500 IDEX'));
  it('buttons this printer lacks', () => {
    const have = ['LOAD_FILAMENT', 'unload_filament', 'ENABLE_DEBUG'];
    const miss = mainsailMissingMacros(file(), have);
    expect(miss).toContain('CHAMBER_HEATER_ON');
    expect(miss).not.toContain('UNLOAD_FILAMENT');
    expect(miss.filter((m) => m === 'CHAMBER_HEATER_ON')).toHaveLength(1);
  });
  it('macro names from Klipper’s objects list', () => expect(macrosFromObjects(['gcode_macro START_PRINT', 'extruder', 'gcode_macro T0'])).toEqual(['START_PRINT', 'T0']));
  it('another printer: kinematics or limits differ (RatOS and our names are the same)', () => {
    const ui = file();
    expect(mainsailOtherPrinter(ui, { kinematics: 'ratos_hybrid_corexy', axisMax: [500, 534.65, 500] })).toBe(false);
    expect(mainsailOtherPrinter(ui, { kinematics: 'corexy' })).toBe(true);
    expect(mainsailOtherPrinter(ui, { axisMax: [300, 300, 300] })).toBe(true);
  });
  it('the VAOC camera’s address from crowsnest.conf', () => {
    const conf = '[crowsnest]\nlog_level: quiet\n\n[cam 1]\nport: 8080\ndevice: /dev/RavenOS/vaoc-camera\n\n[cam 2]\nport: 8081\ndevice: /dev/video0\n';
    expect(vaocWebcamPath(conf, '/dev/RavenOS/vaoc-camera')).toBe('/webcam/');
    expect(vaocWebcamPath(conf.replace('[cam 1]', '[cam 3]'), '/dev/RavenOS/vaoc-camera')).toBe('/webcam3/');
    expect(vaocWebcamPath(null, '/dev/RavenOS/vaoc-camera')).toBeNull();
    expect(vaocWebcamPath('[cam 1]\ndevice: /dev/video0\n', '/dev/RavenOS/vaoc-camera')).toBeNull();
  });
  it('a Mainsail camera as Moonraker’s webcam API takes it', () => {
    const w = webcamItem('u1', { name: 'Watcher', urlStream: '/webcam2/?action=stream', flipX: true, targetFps: 10 });
    expect(w).toMatchObject({ uid: 'u1', name: 'Watcher', stream_url: '/webcam2/?action=stream', flip_horizontal: true, target_fps: 10 });
  });
});

describe('restoreMainsailUi', () => {
  it('writes the parts into the mainsail namespace, without the old cache or missing buttons (Q337 = 2)', async () => {
    const mr = fakeMr();
    const have = ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF', 'LOAD_FILAMENT'];
    const r = await restoreMainsailUi(mr, file(), have, '/webcam/');
    expect(r.written).toEqual(['dashboard', 'macros', 'presets', 'general', 'uiSettings', 'control', 'console', 'view']);
    expect(mr.db['mainsail.gcodeViewer']).toBeUndefined();
    const groups = Object.values((mr.db['mainsail.macros'] as { macrogroups: Record<string, { name: string; macros: { name: string; pos: number }[] }> }).macrogroups);
    const chamber = groups.find((g) => g.name === 'Chamber')!;
    expect(chamber.macros.map((m) => [m.pos, m.name])).toEqual([
      [1, 'CHAMBER_FILTER_ON'],
      [2, 'CHAMBER_FILTER_OFF'],
    ]);
    expect(groups.find((g) => g.name === 'Calibration')!.macros).toEqual([]);
    expect(r.removedMacros).toContain('CHAMBER_HEATER_ON');
    expect((mr.db['mainsail.general'] as { printername: string }).printername).toBe('RatRig 500 IDEX');
    expect(r.cameras).toEqual(['Watcher']);
    // No old uid: Moonraker would only update a camera with that uid, which a fresh printer doesn't have (run 4).
    expect(mr.posts[0]).toMatchObject({ path: '/server/webcams/item', body: { name: 'Watcher', stream_url: '/webcam2/?action=stream' } });
    expect((mr.posts[0] as { body: Record<string, unknown> }).body).not.toHaveProperty('uid');
  });
  it('skips switched-off parts and the VAOC camera (Q330 = 1)', async () => {
    const mr = fakeMr();
    const ui = { ...file(), off: ['dashboard', 'presets'] as MainsailUi['off'] };
    ui.data = { ...ui.data, webcams: { a: { name: 'Top', urlStream: '/webcam/?action=stream' }, b: { name: 'VAOC', urlStream: '/webcam5/' }, c: { name: 'Side', urlStream: '/webcam2/' } } };
    const r = await restoreMainsailUi(mr, ui, [], '/webcam/');
    expect(r.written).not.toContain('dashboard');
    expect(r.written).not.toContain('presets');
    expect(r.cameras).toEqual(['Side']);
    expect(r.skippedCameras).toEqual(['Top', 'VAOC']);
  });

  it('Q367: a new Mainsail namespace gets our theme first, then the file on top; an existing one is left to the file', async () => {
    const theme = { general: { displayCancelPrint: true }, console: { height: 500 }, control: { style: 'cross' }, uiSettings: { primary: '#72b41a' }, webcams: { w1: { name: 'Cam' } } };
    const mk = (spaces: string[]) => {
      const m = fakeMr();
      return { ...m, databaseNamespaces: async () => spaces, downloadText: async () => JSON.stringify(theme) };
    };
    const fresh = mk(['moonraker']);
    expect(await mainsailThemeFirst(fresh)).toEqual(['general', 'console', 'control', 'uiSettings', 'webcams']);
    expect(fresh.db['mainsail.uiSettings']).toEqual({ primary: '#72b41a' });
    expect(fresh.db['webcams.w1']).toEqual({ name: 'Cam' });
    await restoreMainsailUi(fresh, file(), [], null);
    expect((fresh.db['mainsail.console'] as { height: number }).height).toBe(320); // the file wins
    expect((fresh.db['mainsail.control'] as { style: string }).style).toBe('circle');
    expect((fresh.db['mainsail.general'] as { printername: string }).printername).toBe('RatRig 500 IDEX');
    const used = mk(['moonraker', 'mainsail']);
    expect(await mainsailThemeFirst(used)).toEqual([]);
    expect(used.db).toEqual({});
  });

  it('no comparison while the Pi runs its starter config (run 2: 24 buttons "missing" before the Summary saved)', () => {
    expect(mainsailCanCompare(null)).toBe(false);
    expect(mainsailCanCompare({ macros: ['RAVENOS_STARTER'], kinematics: 'none', axisMax: [0, 0, 0] })).toBe(false);
    expect(mainsailCanCompare({ macros: [] })).toBe(false);
    expect(mainsailCanCompare({ macros: ['IDEX_COPY'], kinematics: 'raven_hybrid_corexy', axisMax: [500, 534.65, 500] })).toBe(true);
  });
});
