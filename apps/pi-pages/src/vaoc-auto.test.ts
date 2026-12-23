// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { FOCUS, autoFocus, centreMove, printerCams, ratosChecks, searchPlan, type FocusIO } from './vaoc-auto';

/** a made-up printer: sharpness peaks at `peak` (machine Z), a little noise floor; logs every Z move */
function rig(peak: number, width = 0.6, floorScore = 20, top = 300) {
  let z = 10;
  const moves: number[] = [];
  const io: FocusIO = {
    moveZ: async (v) => void (moves.push(v), (z = v)),
    score: async () => floorScore + top * Math.exp(-(((z - peak) / width) ** 2)),
    stopped: () => false,
  };
  return { io, moves, z: () => z };
}

describe('auto focus (Q627)', () => {
  it('finds the 500\'s sharp height −3.9 from the setup\'s camera Z 10, never going lower than needed', async () => {
    const r = rig(-3.9);
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 3.9)).toBeLessThanOrEqual(0.05);
    expect(Math.min(...r.moves)).toBeGreaterThanOrEqual(-6);
    // the coarse search stopped soon after the peak, not at the floor
    expect(Math.min(...res.samples.filter((s) => s.phase === 'coarse').map((s) => s.z))).toBeGreaterThan(-5.5);
    // user 2026-12-21 (after run 6): from the top DOWN only, comparing pictures; first 0.25 mm steps, then 0.05 mm steps
    // across the sharp point; never an upward measuring sweep; the tool reaches the result from above
    const fine = res.samples.filter((s) => s.phase === 'fine').map((s) => s.z);
    const small = fine.filter((v, i) => i > 0 && Math.abs(fine[i - 1]! - v - 0.05) < 1e-6);
    expect(small.length).toBeGreaterThan(5);
    expect(Math.max(...small)).toBeGreaterThan(-3.9);
    expect(Math.min(...small)).toBeLessThan(-3.9 - 0.1);
    expect(res.samples.length).toBeLessThan(60);
    expect(r.moves.at(-1)).toBe(res.z);
    expect(r.moves.at(-2)!).toBeGreaterThan(res.z!);
  });
  it('a later run starts just above the saved height and is quick', async () => {
    const r = rig(-3.92);
    const res = await autoFocus(r.io, { ...FOCUS, start: -3.9 + 1.5, floor: -6 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 3.92)).toBeLessThanOrEqual(0.05);
    expect(res.samples.length).toBeLessThan(40);
  });
  it('no nozzle in the picture (flat score) stops with a reason', async () => {
    const r = rig(-3.9, 0.6, 20, 0);
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/No sharp nozzle/);
  });
  it('still getting sharper at the floor = the camera height is wrong, stops', async () => {
    const r = rig(-8, 3);
    const res = await autoFocus(r.io, { ...FOCUS, start: 0, floor: -6 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/lowest allowed/);
    expect(Math.min(...r.moves)).toBeGreaterThanOrEqual(-6);
  });
  it('Q633 = 2: T1 sharp 1.4 mm above T0\'s height (outside the old ±0.6 window) is still found by comparing pictures', async () => {
    const r = rig(-2.5, 0.6);
    r.io.seen = async () => true;
    const res = await autoFocus(r.io, { ...FOCUS, start: -3.9 + 1.5, floor: -6, at: -3.9 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 2.5)).toBeLessThanOrEqual(0.05);
  });
  it('Q633 = 2: T1 sharp 1.2 mm below T0\'s height is found too, never under the floor', async () => {
    const r = rig(-5.1, 0.6);
    r.io.seen = async () => true;
    const res = await autoFocus(r.io, { ...FOCUS, start: -3.9 + 1.5, floor: -6, at: -3.9 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 5.1)).toBeLessThanOrEqual(0.05);
    expect(Math.min(...r.moves)).toBeGreaterThanOrEqual(-6);
  });
  it('sharp point above the start height (only blurrier going down) = stops with a reason', async () => {
    const r = rig(0, 0.6);
    r.io.seen = async () => true;
    const res = await autoFocus(r.io, { ...FOCUS, start: -3.9 + 1.5, floor: -6, at: -3.9 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/sharp point is higher|no sharp nozzle tip/);
  });
  it('run 6 (2026-12-21): tip seen 2.5 mm above sharp, floor 0.15 mm under it: found quickly, not 140 tiny steps', async () => {
    const r = rig(-3.9, 0.6);
    r.io.seen = async () => true;
    const res = await autoFocus(r.io, { ...FOCUS, start: -1.4, floor: -4.05 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 3.9)).toBeLessThanOrEqual(0.05);
    expect(res.samples.length).toBeLessThan(40);
    expect(Math.min(...r.moves)).toBeGreaterThanOrEqual(-4.05);
    // the 0.05 mm sweep goes only upward and stays near the sharp point
    const fine = res.samples.filter((s) => s.phase === 'fine').map((s) => s.z);
    const small = fine.filter((v, i) => i > 0 && Math.abs(v - fine[i - 1]!) < 0.06);
    expect(Math.max(...small) - Math.min(...small)).toBeLessThan(1.2);
  });
  it('Stop ends it at once', async () => {
    const r = rig(-3.9);
    let n = 0;
    r.io.stopped = () => ++n > 3;
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/Stopped/);
  });
});

describe('one click, camera spot off (2026-12-21 fix)', () => {
  // the 500 on 2026-12-21: the whole-picture score peaks at the flat face (−5.35), the tip is sharp at −3.9 and is seen
  // by the finder from about 0.6 mm above that
  function rig500() {
    let z = 10;
    const moves: number[] = [];
    const calls: string[] = [];
    const whole = (v: number) => 20 + 150 * Math.exp(-(((v + 3.9) / 0.6) ** 2)) + 300 * Math.exp(-(((v + 5.35) / 0.6) ** 2));
    const middle = (v: number) => 20 + 300 * Math.exp(-(((v + 3.9) / 0.6) ** 2));
    let centred = false;
    const io: FocusIO = {
      moveZ: async (v) => void (moves.push(v), (z = v)),
      score: async (ph) => (ph === 'coarse' ? whole(z) : centred ? middle(z) : whole(z)),
      stopped: () => false,
      seen: async () => Math.abs(z + 3.9) <= 0.6,
      centre: async () => void (calls.push(`centre at ${z}`), (centred = true)),
    };
    return { io, moves, calls };
  }
  it('stops the coarse search at the tip, centres, then focuses the tip (not the flat face)', async () => {
    const r = rig500();
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(true);
    expect(Math.abs(res.z! + 3.9)).toBeLessThanOrEqual(0.05);
    expect(r.calls.length).toBe(1);
    // never went down to the flat face's height
    expect(Math.min(...r.moves)).toBeGreaterThan(-5);
  });
  it('tip never seen: searches at the sharpest height, then centres', async () => {
    const r = rig500();
    r.io.seen = async () => false;
    let searched: number | null = null;
    r.io.search = async () => ((searched = r.moves.at(-1)!), true);
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(searched).not.toBeNull();
    expect(r.calls.length).toBe(1);
    expect(res.ok).toBe(true);
  });
  it('tip never seen and the search finds nothing: stops with a reason, no centring', async () => {
    const r = rig500();
    r.io.seen = async () => false;
    r.io.search = async () => false;
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/isn't in the picture/);
    expect(r.calls.length).toBe(0);
  });
  it('a centring failure stops with its own words', async () => {
    const r = rig500();
    r.io.centre = async () => { throw new Error('Centre: T0\'s tip left the picture'); };
    const res = await autoFocus(r.io, { ...FOCUS, start: 10, floor: -6 });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('T0\'s tip left the picture');
  });
});

describe('T1 at T0\'s sharp height (2026-12-21 T1 fix)', () => {
  // the rehearsal: T1's tip off the picture over the camera, sharp 0.2 mm below T0 (−4.45)
  function rigT1(found: boolean) {
    let z = 10;
    let inView = false;
    const moves: number[] = [];
    const calls: string[] = [];
    const io: FocusIO = {
      moveZ: async (v) => void (moves.push(v), (z = v)),
      score: async () => 20 + 300 * Math.exp(-(((z + 4.65) / 0.6) ** 2)),
      stopped: () => false,
      seen: async () => inView,
      search: async () => (calls.push(`search at ${z}`), (inView = found)),
      centre: async () => void calls.push(`centre at ${z}`),
    };
    return { io, moves, calls };
  }
  it('searches sideways at T0\'s height, never goes down to look, fine-focuses within ±1 mm', async () => {
    const r = rigT1(true);
    const res = await autoFocus(r.io, { ...FOCUS, start: -2.95, floor: -6, at: -4.45, span: 1 });
    expect(res.ok).toBe(true);
    expect(r.calls).toEqual(['search at -4.45', 'centre at -4.45']);
    expect(Math.abs(res.z! + 4.65)).toBeLessThanOrEqual(0.05);
    expect(Math.min(...r.moves)).toBeGreaterThanOrEqual(-5.45 - 1e-9);
    expect(res.samples.filter((s) => s.phase === 'coarse').map((s) => s.z)).toEqual([-4.45]);
  });
  it('tip already in the picture: no search, centres at once', async () => {
    const r = rigT1(true);
    r.io.seen = async () => true;
    const res = await autoFocus(r.io, { ...FOCUS, start: -2.95, floor: -6, at: -4.45, span: 1 });
    expect(res.ok).toBe(true);
    expect(r.calls).toEqual(['centre at -4.45']);
  });
  it('not found sideways: stops with a reason, no going down, no centring', async () => {
    const r = rigT1(false);
    const res = await autoFocus(r.io, { ...FOCUS, start: -2.95, floor: -6, at: -4.45, span: 1 });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/T0's sharp height/);
    expect(r.calls).toEqual(['search at -4.45']);
    expect(Math.min(...r.moves)).toBe(-4.45);
  });
});

describe('centreMove', () => {
  // a camera at 240 px/mm, mirrored in X and turned 3°: picture = M · machine mm
  const k = 240, a = (3 * Math.PI) / 180;
  const M = [[-k * Math.cos(a), k * Math.sin(a)], [k * Math.sin(a), k * Math.cos(a)]];
  const pic = (p: { x: number; y: number }, mx: number, my: number) => ({ x: p.x + M[0]![0]! * mx + M[0]![1]! * my, y: p.y + M[1]![0]! * mx + M[1]![1]! * my });
  const p0 = { x: 1826, y: 485 };
  it('brings the 500\'s tip at the picture edge to the middle', () => {
    const m = centreMove(p0, pic(p0, 0.5, 0), pic(p0, 0, 0.5), 0.5, 0.5, 1920, 1080)!;
    const end = pic(p0, m[0], m[1]);
    expect(Math.abs(end.x - 960)).toBeLessThan(1);
    expect(Math.abs(end.y - 540)).toBeLessThan(1);
  });
  it('works when a test move had to go the other way', () => {
    const m = centreMove(p0, pic(p0, -0.5, 0), pic(p0, 0, -0.5), -0.5, -0.5, 1920, 1080)!;
    const end = pic(p0, m[0], m[1]);
    expect(Math.abs(end.x - 960)).toBeLessThan(1);
    expect(Math.abs(end.y - 540)).toBeLessThan(1);
  });
  it('the tip not moving gives no answer', () => {
    expect(centreMove(p0, p0, p0, 0.5, 0.5, 1920, 1080)).toBeNull();
  });
});

describe('nozzle search pattern', () => {
  it('starts where it is, the whole X row first (nearest first), then Y ±2; X ±10 in 2 mm steps', () => {
    const p = searchPlan();
    expect(p[0]).toEqual([0, 0]);
    expect(p.length).toBe(11 * 3);
    expect(p.slice(1, 5)).toEqual([[-2, 0], [2, 0], [-4, 0], [4, 0]]);
    // all 11 X spots at Y 0 before any Y move
    expect(p.slice(0, 11).every((q) => q[1] === 0)).toBe(true);
    expect(p.slice(9, 11)).toEqual([[-10, 0], [10, 0]]);
    expect(Math.max(...p.map((q) => Math.abs(q[0])))).toBe(10);
    expect(Math.max(...p.map((q) => Math.abs(q[1])))).toBe(2);
  });
});

describe("RatOS's checks on the result", () => {
  it('Z below 0.07 and X/Y within ±1 pass; otherwise a warning with what to check', () => {
    expect(ratosChecks([0.11, -0.1], 0.0225, true).every((c) => c.ok)).toBe(true);
    const bad = ratosChecks([-6.62, -0.12], 0.08, true);
    expect(bad.map((c) => c.ok)).toEqual([false, false]);
    expect(bad[0]!.text).toMatch(/screwed in/);
    expect(ratosChecks([0, 0], 0.5, false).length).toBe(1);
  });
});

describe('printerCams (Q630)', () => {
  const cam = (name: string, url: string, enabled = true) => ({ name, snapshot_url: url, enabled });
  it('shows the chamber camera, never the VAOC camera', () => {
    const list = [cam('Chamber', '/webcam2/?action=snapshot'), cam('VAOC', '/webcam/?action=snapshot')];
    expect(printerCams(list, '/webcam/?action=snapshot', null).map((c) => c.name)).toEqual(['Chamber']);
  });
  it('leaves out the camera picked for VAOC and disabled ones; no guessing by name (user 2026-12-22)', () => {
    const list = [cam('Chamber', '/webcam2/?action=snapshot'), cam('Top', '/webcam3/?action=snapshot', false), cam('Nozzle cam', '/webcam4/?action=snapshot')];
    expect(printerCams(list, '/webcam2/?action=snapshot', null).map((c) => c.name)).toEqual(['Nozzle cam']);
  });
  it('never the VAOC camera from crowsnest.conf, even when another camera is picked for VAOC', () => {
    const cn = '[cam 1]\nport: 8080\ndevice: /dev/RavenOS/vaoc-camera\n';
    const list = [cam('Chamber', '/webcam2/?action=snapshot'), cam('Camera 1', '/webcam/?action=snapshot')];
    expect(printerCams(list, '/webcam3/?action=snapshot', cn).map((c) => c.name)).toEqual(['Chamber']);
  });
  it('no webcams: nothing to show', () => expect(printerCams([], '/webcam/?action=snapshot', null)).toEqual([]));
});
