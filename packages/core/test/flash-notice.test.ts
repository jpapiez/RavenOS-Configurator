// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { flashNeedsAttention, flashPollMs, flashView, shortKlipper, type UpdateFlashState } from '../src/flash-notice.js';

type S = 'todo' | 'running' | 'done' | 'failed';
const boards = (...st: [S, S, S, S]): UpdateFlashState['boards'] => [
  { role: 'mcu', name: 'Main board', what: 'stm32h723xx · USB', how: 'usb', status: st[0], seconds: st[0] === 'done' ? 17 : undefined },
  { role: 'toolboard_t1', name: 'Toolhead T1', what: 'stm32f072xb · USB', how: 'usb', status: st[1], step: 'Flashing firmware…', pct: 40 },
  { role: 'toolboard_t0', name: 'Toolhead T0', what: 'stm32f072xb · USB', how: 'usb', status: st[2], error: st[2] === 'failed' ? 'not found on USB' : null },
  { role: 'rpi', name: 'This Pi', what: 'klipper_mcu', how: 'host', status: st[3], seconds: st[3] === 'done' ? 6 : undefined },
];
const now = new Date('2026-12-08T12:00:00+11:00');
const text = (p: { t: string }[][]) => p.map((x) => x.map((s) => s.t).join('')).join('\n');

describe('flash notice (Q101, same text on the page and in the app)', () => {
  it('needed: the agreed wording, Start + Cancel, Beacon not touched, a dialog in the app', () => {
    const v = flashView({ state: 'needed', from: 'v0.14.0-7-ge6c3e65', to: 'v0.14.0-8-gf7e0207c4', boards: boards('todo', 'todo', 'todo', 'todo') }, { beacon: true, now });
    expect(v.title).toBe('Your boards need flashing');
    expect(text(v.paras)).toContain('This Klipper update requires your boards to be flashed. This happens automatically when you press Start.');
    expect(v.paras[0]![0]!.b).toBe(true);
    expect(v.ver).toBe('Klipper v0.14.0-7 → v0.14.0-8');
    expect(v.rows.map((r) => [r.mark, r.txt])).toEqual([['1', 'will be flashed'], ['2', 'will be flashed'], ['3', 'will be flashed'], ['4', 'will be rebuilt'], ['–', 'not touched']]);
    expect(v.buttons.map((b) => b.act)).toEqual(['start', 'cancel']);
    expect(v.modal).toBe(true);
  });

  it('flashing: progress per board, no Beacon row, board n of m', () => {
    const v = flashView({ state: 'flashing', boards: boards('done', 'running', 'todo', 'todo'), log: ['a', 'b'] }, { beacon: true, showLog: true, now });
    expect(v.rows.map((r) => r.cls)).toEqual(['done', 'run', '', '']);
    expect(v.rows[0]!.txt).toBe('done · 17 s');
    expect(v.rows[1]).toMatchObject({ txt: 'Flashing firmware…', pct: 40, mark: '' });
    expect(v.rows[2]!.txt).toBe('next');
    expect(v.note).toBe('Board 2 of 4 · about 2 min left');
    expect(v.log).toEqual(['a', 'b']);
    expect(v.buttons[0]).toMatchObject({ act: 'log', label: 'Hide details' });
  });

  it('manual: names the board, its reason, Try again', () => {
    const v = flashView({ state: 'manual', boards: boards('done', 'done', 'failed', 'done') }, { now });
    expect(v.title).toBe('One board needs you');
    expect(text(v.paras)).toBe("3 of 4 flashed. Toolhead T0 wasn't flashed. Klipper can't start until every board runs the new firmware.");
    expect(v.howto).toHaveLength(1);
    expect(v.howto[0]).toMatchObject({ title: 'Flash Toolhead T0 by hand', why: 'not found on USB' });
    expect(v.buttons.map((b) => b.label)).toEqual(['Try again', 'Later', 'Show details']);
  });

  it("manual with every board done = Klipper didn't start", () => {
    const v = flashView({ state: 'manual', boards: boards('done', 'done', 'done', 'done'), klipper_error: 'mcu protocol error' }, { now });
    expect(v.title).toBe("Klipper didn't start");
    expect(text(v.paras)).toContain('mcu protocol error');
  });

  it('done: ready, Close only; cancelled: the slim bar, not a dialog; none: nothing to show', () => {
    const d = flashView({ state: 'done', to: 'v0.14.0-8-gf7e0207c4', boards: boards('done', 'done', 'done', 'done') }, { now });
    expect(d.ok).toBe(true);
    expect(d.rows[3]!.txt).toBe('rebuilt · 6 s');
    expect(d.buttons.map((b) => b.act)).toEqual(['close']);
    const c = flashView({ state: 'cancelled', to: 'v0.14.0-8' }, { now });
    expect(c).toMatchObject({ kind: 'slim', modal: false });
    expect(c.buttons[0]).toMatchObject({ act: 'start', label: 'Start flashing' });
    expect(flashNeedsAttention({ state: 'none' })).toBe(false);
    expect(flashNeedsAttention({ state: 'cancelled' })).toBe(true);
  });

  it('polls fast only while something runs', () => {
    expect(flashPollMs({ state: 'flashing' })).toBe(1000);
    expect(flashPollMs({ state: 'waiting' })).toBe(1000);
    expect(flashPollMs({ state: 'needed' })).toBe(5000);
    expect(flashPollMs(null)).toBe(5000);
    expect(shortKlipper('v0.14.0-8-gf7e0207c4-dirty')).toBe('v0.14.0-8');
  });
});
