// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { FILES } from './library.js';
import { describe, expect, it } from 'vitest';
import { backupName, boardLinks, emptyMemory, idexPart, oldBackups, ravenosKept, restartKlipperIfIdle, reviewFiles, updateVaocNav, vaocCameraConf, VAOC_NAV, writeRavenFiles, MEMORY_KEY, MEMORY_NS } from '../src/config-save.js';
import { unifiedDiff } from '../src/merge.js';
import { saveLists } from '../src/summary.js';

const hw = (probe: string | null) => ({ heads: [{ probe }], performanceMode: false }) as never;

/** A Moonraker stand-in: config files, the database, restarts and the print state. */
function fakeMr(files: Record<string, string>, state = 'standby', db: unknown = null) {
  const calls: string[] = [];
  let mem = db;
  return {
    files,
    calls,
    get mem() {
      return mem;
    },
    downloadText: async (_r: string, p: string) => {
      if (!(p in files)) throw Object.assign(new Error('404'), { status: 404 });
      return files[p]!;
    },
    uploadFile: async (_r: string, p: string, t: string | Uint8Array) => {
      files[p] = String(t);
      calls.push(`up ${p}`);
    },
    deleteFile: async (_r: string, p: string) => {
      delete files[p];
      calls.push(`rm ${p}`);
    },
    listFiles: async () => Object.keys(files).map((path) => ({ path, modified: 0, size: 0 })),
    dbGet: async (ns: string, k: string) => (ns === MEMORY_NS && k === MEMORY_KEY ? mem : null),
    dbSet: async (_ns: string, _k: string, v: unknown) => void (mem = v),
    get: async <T,>() => ({ status: { print_stats: { state } } }) as T,
    post: async <T,>(p: string, q?: Record<string, string>) => (calls.push(`post ${p} ${q?.service ?? q?.script}`), {} as T),
  };
}

describe('boardLinks', () => {
  const serials = ['/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00', '/dev/serial/by-id/usb-Klipper_stm32f072xb_ldo-orbitool-o2s-t1-if00', '/dev/serial/by-id/usb-Beacon_Beacon_RevH_ABC-if00'];
  it('finds the main board, a toolboard by its -tN name and the Beacon', () => {
    const r = boardLinks({ main: { id: 'btt-octopus-pro-h723-11' }, toolboards: [null, { id: 'ldo-orbitool-o2s', bus: 'USB' }], serials, hw: hw('beacon') });
    expect(r.main).toEqual({ serial: serials[0] });
    expect(r.toolboards).toEqual([null, { serial: serials[1] }]);
    expect(r.probeSerial).toBe(serials[2]);
    expect(r.missing).toEqual([]);
  });
  it('CAN boards by UUID; a missing board or Beacon is listed', () => {
    const r = boardLinks({ main: { id: 'x', uuid: 'aabbccddeeff' }, toolboards: [{ id: 'ldo-orbitool-o2s', bus: 'USB' }, { id: 'y', bus: 'CAN' }], serials: [], hw: hw('beacon'), canInterface: 'can1' });
    expect(r.main).toEqual({ canbusUuid: 'aabbccddeeff', canbusInterface: 'can1' });
    expect(r.missing).toHaveLength(3);
  });
});

describe('IDEX part', () => {
  it('oozeguards come after the IDEX macros, or their default would win', () => {
    const t = idexPart('v-core-4-idex', FILES);
    expect(t.indexOf('[include RavenOS/macros/idex/*.cfg]')).toBeLessThan(t.indexOf('[gcode_macro T0]\nvariable_has_oozeguard: True'));
    expect(t).toContain('[gcode_macro T1]\nvariable_has_oozeguard: True');
    expect(idexPart('v-core-3-idex', FILES)).not.toContain('oozeguard');
  });
});

describe('review rows', () => {
  it('“Make editable”: the RavenOS.cfg kept is the merge, none when overwritten, else the Pi’s', () => {
    const L = (o: Partial<{ overwriteFiles: string[]; mergedFiles: { fileName: string; content: string }[] }> = {}) => ({ overwriteFiles: [], skipFiles: [], mergedFiles: [], ...o });
    expect(ravenosKept(true, 'mine', L())).toBe('mine');
    expect(ravenosKept(true, 'mine', L({ overwriteFiles: ['RavenOS.cfg'] }))).toBeNull();
    expect(ravenosKept(true, 'mine', L({ mergedFiles: [{ fileName: 'RavenOS.cfg', content: 'merged' }] }))).toBe('merged');
    expect(ravenosKept(false, 'mine', L())).toBeNull();
  });
  it('new file, unchanged file, and an edited file the app also changed', () => {
    const none = reviewFiles({ ravenos: 'A\n', top: 'T\n' }, { ravenos: null, top: 'T\n' }, emptyMemory());
    expect(none.map((r) => r.state)).toEqual(['created', 'unchanged']);
    const mem = { editable: true, lastSaved: { 'RavenOS.cfg': 'A\n' } };
    const r = reviewFiles({ ravenos: 'A2\n', top: 'T\n' }, { ravenos: 'A-mine\n', top: 'T\n' }, mem)[0]!;
    expect(r).toMatchObject({ state: 'changed', overwrite: false, changedOnDisk: true, lastSavedContent: 'A\n' });
    expect(r.diff).toContain('-A-mine');
    expect(r.diff).toContain('+A2');
  });
  it('switch off: RavenOS.cfg is overwritten without asking', () => {
    const r = reviewFiles({ ravenos: 'A2\n', top: 'T\n' }, { ravenos: 'A\n', top: 'T\n' }, { editable: false, lastSaved: { 'RavenOS.cfg': 'A\n' } })[0]!;
    expect(r).toMatchObject({ state: 'changed', overwrite: true, changedOnDisk: false });
  });
});

describe('backups (RatOS: <name>-<date>.cfg, last 5)', () => {
  it('names and prunes', () => {
    expect(backupName('printer.cfg', new Date(2026, 11, 8, 9, 5, 7))).toBe('printer-20261208_090507.cfg');
    const L = ['printer.cfg', 'RavenOS.cfg', ...[1, 2, 3, 4, 5, 6, 7].map((d) => `printer-2026120${d}_000000.cfg`), 'RavenOS-20261201_000000.cfg'];
    expect(oldBackups('printer.cfg', L)).toEqual(['printer-20261201_000000.cfg', 'printer-20261202_000000.cfg']);
    expect(oldBackups('RavenOS.cfg', L)).toEqual([]);
  });
});

describe('writeRavenFiles', () => {
  it('backs up, writes, remembers the generated text, and keeps 5 backups', async () => {
    const old = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [`printer-2026110${d}_000000.cfg`, 'x']));
    const mr = fakeMr({ 'printer.cfg': 'old top\n', ...old });
    const rows = reviewFiles({ ravenos: 'R\n', top: 'new top\n' }, { ravenos: null, top: 'old top\n' }, emptyMemory());
    const res = await writeRavenFiles(mr as never, rows, saveLists(rows, [], [], {}), false, new Date(2026, 11, 8, 10, 0, 0));
    expect(res.map((r) => r.action)).toEqual(['created', 'overwritten']);
    expect(mr.files['printer-20261208_100000.cfg']).toBe('old top\n');
    expect(mr.files['printer.cfg']).toBe('new top\n');
    expect(mr.files['RavenOS.cfg']).toBe('R\n');
    expect(Object.keys(mr.files).filter((f) => /^printer-/.test(f))).toHaveLength(5);
    expect(mr.files['printer-20261101_000000.cfg']).toBeUndefined();
    expect(mr.mem).toEqual({ editable: false, lastSaved: { 'RavenOS.cfg': 'R\n', 'printer.cfg': 'new top\n' } });
  });
  it('editable + Keep mine leaves your file; Merge writes the merged text, the base stays the generated one', async () => {
    const mem = { editable: true, lastSaved: { 'RavenOS.cfg': 'A\n' } };
    const rows = reviewFiles({ ravenos: 'A2\n', top: 'T\n' }, { ravenos: 'mine\n', top: 'T\n' }, mem);
    const keep = fakeMr({ 'RavenOS.cfg': 'mine\n', 'printer.cfg': 'T\n' }, 'standby', mem);
    expect((await writeRavenFiles(keep as never, rows, saveLists(rows, [], ['RavenOS.cfg'], {}), true))[0]!.action).toBe('skipped');
    expect(keep.files['RavenOS.cfg']).toBe('mine\n');
    const merge = fakeMr({ 'RavenOS.cfg': 'mine\n', 'printer.cfg': 'T\n' }, 'standby', mem);
    await writeRavenFiles(merge as never, rows, saveLists(rows, [], [], { 'RavenOS.cfg': 'merged\n' }), true);
    expect(merge.files['RavenOS.cfg']).toBe('merged\n');
    expect((merge.mem as typeof mem).lastSaved['RavenOS.cfg']).toBe('A2\n');
  });
  it('printer.cfg: the remembered base is the one with the app\'s values where the user\'s stay (2026-12-21)', async () => {
    const mr = fakeMr({ 'printer.cfg': 'mine\n' });
    const rows = reviewFiles({ ravenos: 'R\n', top: 'mine\n', topBase: 'app\n' }, { ravenos: 'R\n', top: 'mine\n' }, emptyMemory());
    await writeRavenFiles(mr as never, rows, saveLists(rows, [], [], {}), false);
    expect((mr.mem as { lastSaved: Record<string, string> }).lastSaved).toEqual({ 'RavenOS.cfg': 'R\n', 'printer.cfg': 'app\n' });
    const mr2 = fakeMr({ 'printer.cfg': 'old\n' });
    const rows2 = reviewFiles({ ravenos: 'R\n', top: 'mine\n', topBase: 'app\n' }, { ravenos: null, top: 'old\n' }, emptyMemory());
    await writeRavenFiles(mr2 as never, rows2, saveLists(rows2, [], [], {}), false);
    expect(mr2.files['printer.cfg']).toBe('mine\n');
    expect((mr2.mem as { lastSaved: Record<string, string> }).lastSaved['printer.cfg']).toBe('app\n');
  });
  it('Q328: a new install keeps no backup copies', async () => {
    const mr = fakeMr({ 'printer.cfg': 'starter\n' });
    const rows = reviewFiles({ ravenos: 'R\n', top: 'new top\n' }, { ravenos: null, top: 'starter\n' }, emptyMemory());
    const res = await writeRavenFiles(mr as never, rows, saveLists(rows, [], [], {}), false, new Date(2026, 11, 12), { backups: false });
    expect(res.map((r) => r.backup)).toEqual([undefined, undefined]);
    expect(Object.keys(mr.files).sort()).toEqual(['RavenOS.cfg', 'printer.cfg']);
  });
});

describe('Q329: crowsnest [cam 1] = VAOC camera', () => {
  const head = '#### header\n\n[crowsnest]\nlog_level: verbose\n\n';
  it("moves crowsnest's camera off [cam 1] and puts the VAOC there (ustreamer on a Pi 5)", () => {
    const r = vaocCameraConf(head + '[cam 1]\nmode: ustreamer\nport: 8080\ndevice: /dev/v4l/by-id/usb-X-video-index0\n', true)!;
    expect(r.moved).toEqual({ from: 1, to: 2 });
    expect(r.text).toContain('[cam 1]\n# VAOC camera');
    expect(r.text).toContain('mode: ustreamer\nport: 8080\ndevice: /dev/RavenOS/vaoc-camera');
    expect(r.text).toContain('[cam 2]\nmode: ustreamer\nport: 8081\ndevice: /dev/v4l/by-id/usb-X-video-index0');
    expect(r.text.startsWith(head)).toBe(true);
  });
  it('camera-streamer on other Pis, nothing to do when the VAOC is already [cam 1]', () => {
    const r = vaocCameraConf(head, false)!;
    expect(r.moved).toBeNull();
    expect(r.text).toContain('mode: camera-streamer');
    expect(vaocCameraConf(r.text, false)).toBeNull();
  });
});

describe('VAOC in Mainsail’s sidebar (hardware decides)', () => {
  const RATOS_VAOC = { title: 'VAOC', href: '/configure/calibration', target: '', position: 82, icon: 'x' };
  const OURS = { title: 'Realtime Analysis', href: '/r3dtech/analysis/', target: '', position: 81, icon: 'y' };
  it('IDEX with a VAOC: our page replaces RatOS’s entry, the rest stays', async () => {
    const mr = fakeMr({ '.theme/navi.json': JSON.stringify([RATOS_VAOC, OURS]) });
    expect(await updateVaocNav(mr as never, true)).toBe(true);
    expect(JSON.parse(mr.files['.theme/navi.json']!)).toEqual([OURS, VAOC_NAV]);
    expect(await updateVaocNav(mr as never, true)).toBe(false);
  });
  it('no VAOC: the entry goes; nothing to take out = file untouched (also when missing)', async () => {
    const mr = fakeMr({ '.theme/navi.json': JSON.stringify([OURS, VAOC_NAV]) });
    expect(await updateVaocNav(mr as never, false)).toBe(true);
    expect(JSON.parse(mr.files['.theme/navi.json']!)).toEqual([OURS]);
    expect(await updateVaocNav(mr as never, false)).toBe(false);
    const none = fakeMr({});
    expect(await updateVaocNav(none as never, false)).toBe(false);
    expect(none.files['.theme/navi.json']).toBeUndefined();
  });
});

describe('restart (Q31: never during a print)', () => {
  it('restarts the Klipper service when idle, waits while printing', async () => {
    const idle = fakeMr({});
    expect(await restartKlipperIfIdle(idle as never)).toBe('restarted');
    // Q501: the app's save beats the performance switch's saved position
    expect(idle.calls).toEqual(['post /printer/gcode/script RAVEN_PERFORMANCE_RESET', 'post /machine/services/restart klipper']);
    const busy = fakeMr({}, 'printing');
    expect(await restartKlipperIfIdle(busy as never)).toBe('printing');
    expect(busy.calls).toEqual([]);
  });
});

describe('unifiedDiff', () => {
  it('hunk with context', () => {
    expect(unifiedDiff('a\nb\nc\n', 'a\nB\nc\n')).toBe('@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n \n');
    expect(unifiedDiff('x', 'x')).toBe('');
  });
});
