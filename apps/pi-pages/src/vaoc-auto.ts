// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// One-click VAOC (Q627 = 1, design docs/design-q627-vaoc-auto.md): the pieces the page runs by itself.
//   autoFocus      each nozzle's sharp height by Z (the Rat Rig VAOC lens can't move, Q141)
//   searchPlan     where to look when a nozzle isn't in the picture (2 mm steps, X row first ±10, then Y ±2)
//   ratosChecks    RatOS's checks on the result: Z difference < 0.07 mm, X/Y offset within ±1 mm (warn, never fail)
//   centreMove     2026-12-21 fix: the move that puts a tip seen off the middle into the middle (two test moves)
// Printer and camera come in through `io`, so the tests run the same code with a made-up sharpness curve.
import { usableCams } from './run-watch';
import { learnScale } from './nozzle-finder';

export interface FocusIO {
  /** move the active tool to machine Z (the page adds G90/M400 and the tool's G-code offset) */
  moveZ(z: number): Promise<void>;
  /** sharpness of the picture now (after the move has settled); `phase` lets the page score the whole picture while
   *  searching and only the middle once the tip is centred */
  score(phase: 'coarse' | 'fine'): Promise<number>;
  stopped(): boolean;
  /** 2026-12-21 fix: is the nozzle tip in the picture now (anywhere)? Asked at every coarse step; the first yes ends the
   *  coarse search, because the tip (the nozzle's lowest part) comes into focus first on the way down */
  seen?(): Promise<boolean>;
  /** tip never seen: look around at the sharpest height (the tool is there); true = found and the tool is over it */
  search?(): Promise<boolean>;
  /** put the tip in the picture's middle (test moves, then one move); throws when it can't */
  centre?(): Promise<void>;
  report?(z: number, score: number, phase: 'coarse' | 'fine'): void;
}

export interface FocusOpt {
  /** where the coarse search starts (machine Z): the saved sharp height + span, or the setup's camera Z */
  start: number;
  /** never lower than this (machine Z) */
  floor: number;
  coarse: number;
  fine: number;
  /** the fine search covers best ± span */
  span: number;
  /** the coarse search stops once the score has fallen below this part of the best, `after` steps past it */
  dropTo: number;
  after: number;
  /** the best must be at least this many times the weakest picture, or there's no sharp nozzle in it */
  contrast: number;
  /** fine focus: the picture counts as clearly blurred below this part of the sharpest (smoothed) picture (Q633 = 2) */
  fineDrop: number;
  /** fine focus goes at most this far (mm) above and below where it started */
  reach: number;
  /** fine focus first brackets the sharp point in these steps (mm), then `fine` steps only around it */
  mid: number;
  /** 2026-12-21 T1 fix: the tip should be sharp at this height (T0's sharp height, for T1). Look only there: in the
   *  picture, else sideways (search), then centre and fine-focus around it. No coarse search downward. */
  at?: number;
}

export const FOCUS: Omit<FocusOpt, 'start' | 'floor'> = { coarse: 0.5, fine: 0.05, span: 0.6, dropTo: 0.5, after: 2, contrast: 1.6, fineDrop: 0.85, reach: 3, mid: 0.25 };

export interface FocusResult {
  ok: boolean;
  z?: number;
  score?: number;
  reason?: string;
  samples: { z: number; score: number; phase: 'coarse' | 'fine' }[];
}

class Stop extends Error {}

/**
 * Coarse: from `start` DOWN in `coarse` steps, until the picture got sharp and blurred again (so the nozzle never goes
 * lower than needed: the room under it isn't known on every printer). Fine (user 2026-12-21): from the top DOWN only,
 * comparing pictures, first in `mid` then in `fine` steps (one direction, so Z backlash doesn't move the result), T0 and T1
 * the same. The tool ends at the sharp height, reached from above.
 */
export async function autoFocus(io: FocusIO, o: FocusOpt): Promise<FocusResult> {
  const samples: FocusResult['samples'] = [];
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  const at = async (z: number, phase: 'coarse' | 'fine') => {
    if (io.stopped()) throw new Stop('Stopped by you');
    await io.moveZ(r4(z));
    const s = await io.score(phase);
    samples.push({ z: r4(z), score: s, phase });
    io.report?.(r4(z), s, phase);
    return s;
  };
  try {
    if (o.start < o.floor) throw new Stop(`Focus: the start height Z ${o.start.toFixed(2)} is below the lowest allowed Z ${o.floor.toFixed(2)}`);
    // coarse, downward
    let best = { z: o.start, s: -1 };
    let low = Infinity;
    let since = 0;
    let tipZ: number | null = null;
    if (o.at !== undefined) {
      if (o.at < o.floor) throw new Stop(`Focus: Z ${o.at.toFixed(2)} is below the lowest allowed Z ${o.floor.toFixed(2)}`);
      const s = await at(o.at, 'coarse');
      if (!(io.seen && (await io.seen())) && !(io.search && (await io.search())))
        throw new Stop(`The nozzle tip isn't in the picture at T0's sharp height (Z ${o.at.toFixed(2)}), even 10 mm to each side (2 mm in Y). Check the LED, that the nozzle tip is clean and T1's X endstop.`);
      ((tipZ = o.at), (best = { z: o.at, s }));
    }
    for (let z = o.start; o.at === undefined && z >= o.floor - 1e-9; z -= o.coarse) {
      const s = await at(z, 'coarse');
      low = Math.min(low, s);
      if (s > best.s) ((best = { z, s }), (since = 0));
      else since++;
      if (io.seen && (await io.seen())) {
        tipZ = z;
        break;
      }
      if (since >= o.after && s < best.s * o.dropTo) break;
    }
    if (tipZ === null) {
      if (!(best.s > 0) || best.s < low * o.contrast)
        throw new Stop(`No sharp nozzle between Z ${o.start.toFixed(2)} and Z ${o.floor.toFixed(2)}: is the nozzle over the camera, the LED on and the nozzle tip clean?`);
      if (best.z <= o.floor + 1e-9 && samples.length > 1)
        throw new Stop(`The picture was still getting sharper at the lowest allowed Z ${o.floor.toFixed(2)}: check the camera height in the setup`);
      if (io.search) {
        await io.moveZ(r4(best.z));
        if (io.stopped()) throw new Stop('Stopped by you');
        if (!(await io.search())) throw new Stop('The nozzle tip isn\'t in the picture, even 10 mm to each side (2 mm in Y). Check the VAOC camera spot in the setup, the LED and that the nozzle tip is clean.');
      }
    }
    if (io.centre) {
      if (io.stopped()) throw new Stop('Stopped by you');
      await io.centre();
    }
    if (tipZ !== null) best = { z: tipZ, s: best.s };
    // fine (user 2026-12-21, after run 6): "99.8 % it goes down as we come from the top. Go down and compare which is
    // better until you can see the nozzle hole perfectly." DOWN only, T0 and T1 the same: from the top, compare each
    // picture with the sharpest so far, stop once it has clearly blurred (below `fineDrop` of the sharpest, `after` steps in
    // a row). First in `mid` steps to find it, then the same in `fine` steps from just above it. The tool ends there,
    // reached from above as measured. T1 starts from the top too (`start`), after its tip was brought into the picture.
    const smooth = (pts: { z: number; s: number }[]) => pts.map((p, i) => {
      const n = pts.slice(Math.max(0, i - 1), i + 2);
      return { z: p.z, s: n.reduce((a, b) => a + b.s, 0) / n.length };
    });
    const blurredAfterPeak = (pts: { z: number; s: number }[]) => {
      const peak = Math.max(...pts.map((p) => p.s));
      return pts.length > o.after && pts.slice(-o.after).every((p) => p.s < peak * o.fineDrop);
    };
    const down = async (top: number, step: number, bottom: number) => {
      const pts: { z: number; s: number }[] = [];
      for (let z = top; ; z = Math.max(bottom, z - step)) {
        pts.push({ z, s: await at(z, 'fine') });
        if (blurredAfterPeak(step === o.fine ? smooth(pts) : pts)) return { pts, blurred: true };
        if (z <= bottom + 1e-9) break;
      }
      return { pts, blurred: false };
    };
    // the top: the start height (1.5 mm above the saved sharp height), T0 and T1 alike; only when the tip was found more
    // than `reach` below it (a fresh printer starting at the camera Z), one coarse step above where it was found
    const top0 = best.z >= o.start - o.reach - 1e-9 ? o.start : tipZ !== null ? best.z + o.coarse : best.z + o.reach;
    const bottom = Math.max(o.floor, Math.min(top0 - o.reach, best.z - o.coarse));
    const c = await down(top0, o.mid, bottom);
    const cPeak = c.pts.reduce((a, b) => (b.s > a.s ? b : a));
    if (cPeak.s < Math.min(...c.pts.map((p) => p.s)) * o.contrast)
      throw new Stop(`Focus: no sharp nozzle tip between Z ${top0.toFixed(2)} and Z ${c.pts.at(-1)!.z.toFixed(2)}: check the LED, that the nozzle tip is clean and the camera height in the setup`);
    if (!c.blurred && cPeak.z <= c.pts.at(-1)!.z + 1e-9)
      throw new Stop(bottom <= o.floor + 1e-9
        ? `Focus: the picture was still getting sharper at the lowest allowed Z ${o.floor.toFixed(2)}: check the camera height in the setup`
        : `Focus: the picture was still getting sharper ${o.reach} mm below where it started (Z ${bottom.toFixed(2)}): check the camera height in the setup`);
    const f = await down(cPeak.z + o.mid, o.fine, Math.max(o.floor, cPeak.z - o.mid - o.span));
    const sm = smooth(f.pts);
    const top = sm.reduce((a, b) => (b.s > a.s ? b : a));
    if (top.z >= f.pts[0]!.z - 1e-9)
      throw new Stop(`Focus: the picture was sharpest at the top, Z ${top.z.toFixed(2)}, and only got blurrier going down: the sharp point is higher, check the camera height in the setup`);
    if (!f.blurred && top.z <= f.pts.at(-1)!.z + 1e-9)
      throw new Stop(`Focus: the picture was still getting sharper at Z ${top.z.toFixed(2)}: check the camera height in the setup`);
    // reach it from above, as the steps did
    await io.moveZ(r4(top.z + 0.3));
    await io.moveZ(r4(top.z));
    return { ok: true, z: r4(top.z), score: top.s, samples };
  } catch (e) {
    return { ok: false, reason: e instanceof Stop ? e.message : (e as Error).message.startsWith('Centre:') ? (e as Error).message.slice(8) : `Printer error: ${(e as Error).message}`, samples };
  }
}

/**
 * Where to look for a nozzle that isn't in the picture: offsets (mm) from where it is, starting at 0/0.
 * 2026-12-21 (user, rehearsal 2): a T1 off the camera is off SIDEWAYS (X), so the whole X row (Y 0) comes first, nearest
 * first, left before right; only then the rows in front and behind. X ±10 stays inside the VAOC move window (±12).
 */
export function searchPlan(step = 2, maxX = 10, maxY = 2): [number, number][] {
  const pts: [number, number][] = [];
  for (let x = -maxX; x <= maxX + 1e-9; x += step) for (let y = -maxY; y <= maxY + 1e-9; y += step) pts.push([x, y]);
  return pts.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]) || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0] || a[1] - b[1]);
}

/**
 * 2026-12-21 fix: the move (mm, machine X/Y) that brings the tip from `p0` to the picture's middle, from two test moves
 * of `dx` mm in X and `dy` mm in Y (either sign: a test move that lost the tip was done the other way). Null when the
 * test moves don't make sense (tip didn't move, or the two moves point the same way in the picture).
 */
export function centreMove(p0: { x: number; y: number }, pX: { x: number; y: number }, pY: { x: number; y: number }, dx: number, dy: number, w: number, h: number): [number, number] | null {
  const d = Math.abs(dx);
  const sx = Math.sign(dx), sy = (Math.abs(dy) / d) * Math.sign(dy);
  // as if both test moves had gone +d
  const qX = { x: p0.x + (pX.x - p0.x) * sx, y: p0.y + (pX.y - p0.y) * sx };
  const qY = { x: p0.x + (pY.x - p0.x) / sy, y: p0.y + (pY.y - p0.y) / sy };
  const sc = learnScale(p0, qX, qY, d);
  if (!sc || Math.abs(sc.skewCos) > 0.5) return null;
  const [mx, my] = sc.toMm(w / 2 - p0.x, h / 2 - p0.y);
  return [Math.round(mx * 1000) / 1000, Math.round(my * 1000) / 1000];
}

export interface Check {
  text: string;
  ok: boolean;
}

/** RatOS's checks (Rat Rig wiki, V-Core 4.1 IDEX calibration): Z difference < 0.07 mm, X/Y offset within ±1 mm. Warnings only. */
export function ratosChecks(offset: [number, number], z: number, zMeasured: boolean): Check[] {
  const out: Check[] = [];
  if (zMeasured)
    out.push(Math.abs(z) < 0.07
      ? { text: `Z difference ${Math.abs(z).toFixed(3)} mm: below 0.07 mm`, ok: true }
      : { text: `Z difference ${Math.abs(z).toFixed(3)} mm: 0.07 mm or more. One nozzle sits higher: check both are screwed in fully and the hotends sit at the same height.`, ok: false });
  const big = Math.max(Math.abs(offset[0]), Math.abs(offset[1]));
  out.push(big <= 1
    ? { text: `X/Y offset within ±1 mm (X ${offset[0].toFixed(3)}, Y ${offset[1].toFixed(3)})`, ok: true }
    : { text: `X/Y offset more than ±1 mm (X ${offset[0].toFixed(3)}, Y ${offset[1].toFixed(3)}). It works, but T1 loses that much reach: check T1's endstop and that both hotends are mounted the same.`, ok: false });
  return out;
}

export interface Webcam {
  name: string;
  enabled?: boolean;
  snapshot_url: string;
  flip_horizontal?: boolean;
  flip_vertical?: boolean;
  rotation?: number;
  target_fps?: number;
}

/** Q630 = 1: the printer's own webcams for the live view: enabled, with a snapshot, not the camera picked for VAOC, and
 * (user 2026-12-22) never the VAOC camera from crowsnest.conf (device /dev/RavenOS/vaoc-camera); no guessing by name. */
export function printerCams(cams: Webcam[], vaocUrl: string, crowsnest: string | null): Webcam[] {
  return usableCams(cams, crowsnest).filter((c) => c.snapshot_url !== vaocUrl);
}
