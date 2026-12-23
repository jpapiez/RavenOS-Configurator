// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// VAOC Auto align run (T8 step D, design-t8-idex §3.6). Printer and camera come in through `io`,
// so the same loop runs on the page and in the tests with a simulated printer.
//
//   1. T0's nozzle: 5 snapshots, median; one missing or more than 2 px apart → one fresh set, then stop ("can't see it clearly")
//   2. camera scale: T0 +0.5 mm X, measure, back; +0.5 mm Y, measure, back
//   3. T0 onto the crosshair (≤ 4 moves, within 0.01 mm), then T0 is locked the same way as T1: away 1 mm and back,
//      measure, until two checks in a row land within ±0.030 mm of the same picture spot (6 rounds at most; a miss
//      takes the new spot and starts counting again). Then RAVEN_VAOC_SET_REFERENCE; that picture spot is the target
//   4. RAVEN_VAOC_LOAD_TOOL T=1, measure; off by more than ±0.030 mm → RAVEN_VAOC_ADJUST_OFFSET DX= DY=,
//      T1 back onto the reference; within → a check: away 1 mm and back, measure again
//   5. two checks in a row within ±0.030 mm → RAVEN_VAOC_ADJUST_OFFSET DONE=1, T0 back over the camera
//      6 rounds without that, Stop, or any error → RAVEN_VAOC_ADJUST_OFFSET UNDO=1 (the old offset stays)

import { learnScale, medianCircle, type Circle } from './nozzle-finder';

export interface AutoIO {
  gcode(script: string): Promise<void>;
  /** one snapshot → the nozzle circle in picture pixels, or null; also gives the picture size */
  snap(): Promise<{ circle: Circle | null; width: number; height: number }>;
  /** true once the user pressed Stop */
  stopped(): boolean;
  /** progress for the page */
  report(ev: AutoEvent): void;
  sleep(ms: number): Promise<void>;
  /** one-click VAOC (Q627): T1 has just come over the camera; the page finds it (search) and focuses it.
   *  Gets T0's nozzle ring; returns why it can't go on, or null */
  t1Loaded?(t0: Circle): Promise<string | null>;
}

export type AutoEvent =
  | { kind: 'step'; id: StepId; state: 'on' | 'ok' | 'bad'; text: string }
  | { kind: 'snap'; n: number; of: number; circle: Circle | null; target?: Circle | null; label?: string }
  | { kind: 'round'; tool: 0 | 1; n: number; dx: number; dy: number; pass: boolean; corrected: boolean };

export type StepId = 't0' | 'scale' | 'centre' | 't1' | 'checks' | 'save';

export interface AutoResult {
  ok: boolean;
  /** why it stopped (ok = false) */
  reason?: string;
  /** T1's rounds */
  rounds: { dx: number; dy: number; pass: boolean }[];
  /** T0's lock checks (away and back, against its own spot) */
  t0Rounds: { dx: number; dy: number; pass: boolean }[];
  pxPerMm?: number;
  tilt?: number;
}

export const AUTO = {
  snaps: 5,
  maxSpread: 2, // px
  testMove: 0.5, // mm
  centreTol: 0.01, // mm, T0 onto the crosshair
  centreMoves: 4,
  tol: 0.03, // mm
  needPasses: 2,
  maxRounds: 6,
  maxCorrection: 10, // mm, as Save (Q117: T1 may sit ~8 mm from T0)
  settleMs: 400,
  measureTries: 2, // a set with a missing or stray snapshot is taken once more before Auto align stops
  retryMs: 1000,
  ringTol: 0.3, // a ring more than ±30 % off T0's nozzle size is something else (hotend, a reflection): not used
};

class Stop extends Error {}

export async function runAutoAlign(io: AutoIO, opt = AUTO): Promise<AutoResult> {
  const rounds: AutoResult['rounds'] = [];
  const t0Rounds: AutoResult['t0Rounds'] = [];
  let W = 0;
  let H = 0;
  let target: Circle | null = null;
  const check = () => {
    if (io.stopped()) throw new Stop('Stopped by you, nothing saved');
  };
  const g = async (s: string) => {
    check();
    await io.gcode(s);
  };
  // every move through the guarded macro (2026-12-21): it refuses below Z 0 away from the camera/switch
  const jog = (dx: number, dy: number) => g(`_RAVEN_VAOC_MOVE DX=${dx.toFixed(4)} DY=${dy.toFixed(4)} F=600`);

  // T0's nozzle size from its first picture set: every later ring must be within ±ringTol of it
  let ringR = 0;
  async function measure(label: string): Promise<Circle> {
    let m: ReturnType<typeof medianCircle> = { circle: null, spread: Infinity, missing: opt.snaps };
    let wrong: Circle | null = null;
    // a set with one bad snapshot (camera still adjusting to the LED, a reflection) gets one fresh set before it stops
    for (let tries = 0; tries < opt.measureTries && !m.circle; tries++) {
      await io.sleep(tries ? opt.retryMs : opt.settleMs);
      const list: (Circle | null)[] = [];
      for (let i = 0; i < opt.snaps; i++) {
        check();
        const s = await io.snap();
        W = s.width;
        H = s.height;
        const odd = !!(s.circle && ringR && Math.abs(s.circle.r - ringR) > opt.ringTol * ringR);
        if (odd) wrong = s.circle;
        list.push(odd ? null : s.circle);
        io.report({ kind: 'snap', n: i + 1, of: opt.snaps, circle: odd ? null : s.circle, target, label });
      }
      m = medianCircle(list, opt.maxSpread);
    }
    if (!m.circle) {
      if (wrong && m.missing === opt.snaps) {
        const pc = Math.round((Math.abs(wrong.r - ringR) / ringR) * 100);
        throw new Stop(`${label}: the ring found is ${pc} % ${wrong.r > ringR ? 'bigger' : 'smaller'} than T0's nozzle, so it isn't the nozzle tip (more than ±${Math.round(opt.ringTol * 100)} %). Clean the nozzle tip, check the LED and Z focus, or jog by hand.`);
      }
      if (m.missing === opt.snaps) throw new Stop('No nozzle found in the picture. Check the LED and Z focus, or jog it into the picture.');
      throw new Stop(m.missing ? `Can't see the nozzle clearly: it was missing in ${m.missing} of ${opt.snaps} snapshots. Clean the nozzle tip, check Z focus, or jog by hand.`
        : `Can't see the nozzle clearly: the ${opt.snaps} snapshots disagree by ${m.spread.toFixed(1)} px. Clean the nozzle tip, check Z focus, or jog by hand.`);
    }
    io.report({ kind: 'snap', n: opt.snaps, of: opt.snaps, circle: m.circle, target, label });
    return m.circle;
  }

  try {
    // 1) T0
    io.report({ kind: 'step', id: 't0', state: 'on', text: 'Finding T0\'s nozzle…' });
    const p0 = await measure('T0');
    ringR = p0.r;
    io.report({ kind: 'step', id: 't0', state: 'ok', text: `T0 nozzle found (${opt.snaps} snapshots)` });

    // 2) scale
    io.report({ kind: 'step', id: 'scale', state: 'on', text: 'Learning the camera scale…' });
    await jog(opt.testMove, 0);
    const px = await measure('T0 +X');
    await jog(-opt.testMove, opt.testMove);
    const py = await measure('T0 +Y');
    await jog(0, -opt.testMove);
    const sc = learnScale(p0, px, py, opt.testMove);
    if (!sc) throw new Stop('The test moves didn\'t show in the picture: is the camera picture live, and is the nozzle in focus?');
    io.report({ kind: 'step', id: 'scale', state: 'ok', text: `Camera scale learnt: ${sc.pxPerMm.toFixed(1)} px/mm, tilt ${sc.tilt.toFixed(1)}°` });

    // 3) T0 onto the crosshair, then it's the reference
    io.report({ kind: 'step', id: 'centre', state: 'on', text: 'Centring T0 on the crosshair…' });
    let c = p0;
    for (let i = 0; ; i++) {
      const [ex, ey] = sc.toMm(c.x - W / 2, c.y - H / 2);
      if (Math.abs(ex) <= opt.centreTol && Math.abs(ey) <= opt.centreTol) break;
      if (Math.abs(ex) > opt.maxCorrection || Math.abs(ey) > opt.maxCorrection) throw new Stop(`T0 is ${ex.toFixed(2)} / ${ey.toFixed(2)} mm from the crosshair: more than ${opt.maxCorrection} mm, jog it closer first.`);
      if (i >= opt.centreMoves) break; // close enough: the reference is wherever T0 really is
      await jog(-ex, -ey);
      c = await measure('T0');
    }
    // T0 locked: it must land on the same picture spot twice in a row after moving away, as T1 has to
    let t0Passes = 0;
    for (let n = 1; n <= opt.maxRounds; n++) {
      io.report({ kind: 'step', id: 'centre', state: 'on', text: `Locking T0, check ${n}: away and back…` });
      await jog(1, 1);
      await jog(-1, -1);
      const m = await measure(`T0 · check ${n}`);
      const [dx, dy] = sc.toMm(m.x - c.x, m.y - c.y);
      const pass = Math.abs(dx) <= opt.tol && Math.abs(dy) <= opt.tol;
      t0Passes = pass ? t0Passes + 1 : 0;
      t0Rounds.push({ dx, dy, pass });
      io.report({ kind: 'round', tool: 0, n, dx, dy, pass, corrected: false });
      if (!pass) c = m; // it landed somewhere else: that's the new spot, count again from there
      if (t0Passes >= opt.needPasses) break;
    }
    if (t0Passes < opt.needPasses) throw new Stop(`T0 didn't land on the same spot twice in a row in ${opt.maxRounds} checks (±${opt.tol.toFixed(3)} mm): check the belts and that the nozzle is clean, then try again.`);
    await g('RAVEN_VAOC_SET_REFERENCE');
    target = c;
    io.report({ kind: 'step', id: 'centre', state: 'ok', text: `T0 centred and locked (${t0Rounds.length} checks), reference saved` });

    // 4) T1 rounds
    io.report({ kind: 'step', id: 't1', state: 'on', text: 'Loading T1…' });
    await g('RAVEN_VAOC_LOAD_TOOL T=1');
    if (io.t1Loaded) {
      const why = await io.t1Loaded(p0);
      if (why) throw new Stop(why);
      check();
    }
    let passes = 0;
    for (let n = 1; n <= opt.maxRounds; n++) {
      io.report({ kind: 'step', id: 't1', state: 'on', text: `Round ${n}: measuring T1…` });
      const p1 = await measure(`T1 · round ${n}`);
      const [dx, dy] = sc.toMm(p1.x - target.x, p1.y - target.y);
      const pass = Math.abs(dx) <= opt.tol && Math.abs(dy) <= opt.tol;
      passes = pass ? passes + 1 : 0;
      rounds.push({ dx, dy, pass });
      io.report({ kind: 'round', tool: 1, n, dx, dy, pass, corrected: !pass });
      if (passes >= opt.needPasses) break;
      io.report({ kind: 'step', id: 'checks', state: 'on', text: `Two checks in a row within ±${opt.tol.toFixed(3)} mm (${passes} of ${opt.needPasses})` });
      if (pass) {
        // a check: away and back, so the next picture proves it lands there again
        await jog(1, 1);
        await jog(-1, -1);
      } else {
        await g(`RAVEN_VAOC_ADJUST_OFFSET DX=${dx.toFixed(4)} DY=${dy.toFixed(4)}`);
        await g('RAVEN_VAOC_LOAD_TOOL T=1');
      }
    }
    if (passes < opt.needPasses) throw new Stop(`${opt.maxRounds} rounds without two checks within ±${opt.tol.toFixed(3)} mm: the old offset is kept.`);
    io.report({ kind: 'step', id: 't1', state: 'ok', text: `T1 aligned in ${rounds.length} rounds` });
    io.report({ kind: 'step', id: 'checks', state: 'ok', text: `Two checks in a row within ±${opt.tol.toFixed(3)} mm` });

    // 5) keep it, T0 back
    await io.gcode('RAVEN_VAOC_ADJUST_OFFSET DONE=1');
    await io.gcode('RAVEN_VAOC_LOAD_TOOL T=0');
    io.report({ kind: 'step', id: 'save', state: 'ok', text: 'T1 offset saved, T0 back over the camera' });
    return { ok: true, rounds, t0Rounds, pxPerMm: sc.pxPerMm, tilt: sc.tilt };
  } catch (e) {
    const reason = e instanceof Stop ? e.message : `Printer error: ${(e as Error).message}`;
    // whatever happened: the offset from before comes back (nothing moves; harmless when nothing was corrected)
    await io.gcode('RAVEN_VAOC_ADJUST_OFFSET UNDO=1').catch(() => {});
    return { ok: false, reason, rounds, t0Rounds };
  }
}
