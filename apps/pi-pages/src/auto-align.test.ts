// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { AUTO, runAutoAlign, type AutoEvent, type AutoIO } from './auto-align';

/**
 * A simulated 500: the toolhead's machine X/Y, T1's real nozzle shift against T0 (`true1`), T1's saved offset
 * (`off`, RatOS's idex_xoffset sign: T1 lands at reference − offset), and a camera that's rotated, mirrored
 * and a little noisy. The VAOC macros behave as macros/idex/vaoc.cfg.
 */
function sim(o: { true1: [number, number]; off?: [number, number]; t0At?: [number, number]; noise?: number; stopAt?: number; lostAt?: number; blinkAt?: number; r1?: number; drift?: number; wobble?: number; wobble0?: number }) {
  const cam = [212.5, 530.5];
  const k = 205, t = (2.5 * Math.PI) / 180;
  let tool = 0;
  const pos = [...(o.t0At ?? [212.8, 530.3])] as [number, number];
  const off = [...(o.off ?? [0, 0])] as [number, number];
  let before: [number, number] | null = null;
  let ref = [...cam];
  let snaps = 0;
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 2;
  const log: string[] = [];
  const io: AutoIO = {
    async gcode(s) {
      log.push(s);
      const m = /_RAVEN_VAOC_MOVE DX=(\S+) DY=(\S+)/.exec(s);
      if (m) {
        pos[0] += +m[1]!;
        pos[1] += +m[2]!;
        if (tool === 1 && o.wobble) pos[0] += o.wobble * rnd(); // a carriage that doesn't land the same twice
        if (tool === 0 && o.wobble0 && +m[1]! < 0) pos[0] += o.wobble0 * rnd(); // T0's carriage, on the way back
        return;
      }
      if (s === 'RAVEN_VAOC_SET_REFERENCE') ref = [...pos];
      else if (s === 'RAVEN_VAOC_LOAD_TOOL T=1') ((tool = 1), (pos[0] = ref[0]! - off[0] + (o.wobble ?? 0) * rnd()), (pos[1] = ref[1]! - off[1]));
      else if (s === 'RAVEN_VAOC_LOAD_TOOL T=0') ((tool = 0), (pos[0] = ref[0]!), (pos[1] = ref[1]!));
      else if (s.startsWith('RAVEN_VAOC_ADJUST_OFFSET DX=')) {
        const [, dx, dy] = /DX=(\S+) DY=(\S+)/.exec(s)!;
        if (Math.abs(+dx!) > 5) throw new Error('more than 5 mm');
        before ??= [...off];
        off[0] += +dx!;
        off[1] += +dy!;
      } else if (s === 'RAVEN_VAOC_ADJUST_OFFSET UNDO=1') {
        if (before) ((off[0] = before[0]), (off[1] = before[1]));
        before = null;
      } else if (s === 'RAVEN_VAOC_ADJUST_OFFSET DONE=1') before = null;
    },
    async snap() {
      snaps++;
      if (o.blinkAt === snaps) return { circle: null, width: 1920, height: 1080 };
      if (o.lostAt && snaps >= o.lostAt) return { circle: null, width: 1920, height: 1080 };
      const nx = pos[0] + (tool === 1 ? o.true1[0] : 0) + (o.drift ?? 0) * snaps;
      const ny = pos[1] + (tool === 1 ? o.true1[1] : 0);
      const dx = nx - cam[0]!, dy = ny - cam[1]!;
      const n = o.noise ?? 0.2;
      // camera: x right = machine X (rotated), picture y down = machine Y up (mirrored)
      const x = 960 + k * (Math.cos(t) * dx - Math.sin(t) * dy) + n * rnd();
      const y = 540 - k * (Math.sin(t) * dx + Math.cos(t) * dy) + n * rnd();
      return { circle: { x, y, r: tool === 1 ? (o.r1 ?? 120) : 120, score: 0.8 }, width: 1920, height: 1080 };
    },
    stopped: () => (o.stopAt ? snaps >= o.stopAt : false),
    report: (e: AutoEvent) => void events.push(e),
    sleep: async () => {},
  };
  const events: AutoEvent[] = [];
  return { io, off, pos, log, events, ref: () => ref, tool: () => tool };
}

describe('runAutoAlign', () => {
  it('lines T1 up on T0 and keeps the new offset', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0] });
    const r = await runAutoAlign(s.io);
    expect(r.ok, r.reason).toBe(true);
    expect(Math.abs(s.off[0] - 0.43)).toBeLessThan(0.01);
    expect(Math.abs(s.off[1] + 0.16)).toBeLessThan(0.01);
    expect(r.rounds.at(-1)!.pass && r.rounds.at(-2)!.pass).toBe(true);
    expect(r.pxPerMm!).toBeCloseTo(205, 0);
    // T0 was centred on the crosshair before the reference was taken, and is back there at the end
    expect(Math.abs(s.ref()[0]! - 212.5)).toBeLessThan(0.012);
    expect(Math.abs(s.ref()[1]! - 530.5)).toBeLessThan(0.012);
    expect(s.tool()).toBe(0);
    expect(s.log).toContain('RAVEN_VAOC_ADJUST_OFFSET DONE=1');
    expect(s.log).not.toContain('RAVEN_VAOC_ADJUST_OFFSET UNDO=1');
  });

  it('a good offset passes in two checks without a correction', async () => {
    const s = sim({ true1: [0.2, 0.1], off: [0.2, 0.1] });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(true);
    expect(r.rounds.length).toBe(2);
    expect(s.log.some((l) => l.startsWith('RAVEN_VAOC_ADJUST_OFFSET DX='))).toBe(false);
  });

  it('Stop puts the old offset back and says so', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0], stopAt: 32 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/Stopped by you/);
    expect(s.off).toEqual([0.1, 0.0]);
    expect(s.log.at(-1)).toBe('RAVEN_VAOC_ADJUST_OFFSET UNDO=1');
  });

  it('a nozzle that disappears stops with a clear message, old offset kept', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0], lostAt: 33 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/missing in|No nozzle/);
    expect(s.off).toEqual([0.1, 0.0]);
  });

  it('one missing snapshot (camera adjusting to the LED) takes a fresh set and goes on', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0], blinkAt: 1 });
    const r = await runAutoAlign(s.io);
    expect(r.ok, r.reason).toBe(true);
    expect(Math.abs(s.off[0] - 0.43)).toBeLessThan(0.01);
  });

  it('a ring far off T0\'s nozzle size (the hotend, a reflection) is not taken for T1, old offset kept', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0], r1: 170 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/T1 · round 1: the ring found is 42 % bigger than T0's nozzle/);
    expect(s.off).toEqual([0.1, 0.0]);
    expect(s.log.some((g) => g.startsWith('RAVEN_VAOC_ADJUST_OFFSET DX='))).toBe(false);
  });

  it('T1 a little bigger or smaller than T0 (within ±30 %) is fine', async () => {
    for (const r1 of [90, 150]) {
      const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0], r1 });
      const r = await runAutoAlign(s.io);
      expect(r.ok, r.reason).toBe(true);
    }
  });

  it('a blurry nozzle (snapshots disagree) stops before anything moves', async () => {
    const s = sim({ true1: [0, 0], noise: 6 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/disagree/);
    expect(s.log.filter((l) => l.startsWith('_RAVEN_VAOC_MOVE')).length).toBe(0);
  });

  it(`gives up after ${AUTO.maxRounds} rounds when T1 never lands the same twice`, async () => {
    const s = sim({ true1: [0.3, 0.1], wobble: 0.15 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/rounds without two checks/);
    expect(r.rounds.length).toBe(AUTO.maxRounds);
    expect(s.off).toEqual([0, 0]);
  });

  it('locks T0 with two checks in a row before the reference is taken', async () => {
    const s = sim({ true1: [0.43, -0.16], off: [0.1, 0.0] });
    const r = await runAutoAlign(s.io);
    expect(r.ok, r.reason).toBe(true);
    expect(r.t0Rounds.length).toBeGreaterThanOrEqual(AUTO.needPasses);
    expect(r.t0Rounds.slice(-AUTO.needPasses).every((x) => x.pass)).toBe(true);
    const iRef = s.log.indexOf('RAVEN_VAOC_SET_REFERENCE');
    // away and back (1 mm) happened before the reference
    expect(s.log.slice(0, iRef).filter((l) => l.includes('DX=1.0000 DY=1.0000')).length).toBe(r.t0Rounds.length);
    expect(s.events.filter((e) => e.kind === 'round' && e.tool === 0).length).toBe(r.t0Rounds.length);
  });

  it('stops when T0 never lands the same twice, nothing changed', async () => {
    const s = sim({ true1: [0.3, 0.1], wobble0: 0.2 });
    const r = await runAutoAlign(s.io);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/T0 didn't land on the same spot/);
    expect(r.t0Rounds.length).toBe(AUTO.maxRounds);
    expect(s.log).not.toContain('RAVEN_VAOC_SET_REFERENCE');
    expect(s.off).toEqual([0, 0]);
  });
});
