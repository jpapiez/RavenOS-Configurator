// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { abSafetyPollMs, abSafetyView, type AbSafetyStatus } from '../src/ab-safety.js';

const base: AbSafetyStatus = {
  ab: true, side: 'A', onTrial: false, armed: false, bootChanged: false, due: 'current', nextCopy: null, paused: false,
  failedKind: '', spare: 'copy', result: 'ok', reason: '', when: 100, preparing: false, stage: '', error: '', step: 'done',
  pct: 100, checks: null,
};
const fmt = (s: number) => `T${s}`;
const v = (over: Partial<AbSafetyStatus>, printing = false) => abSafetyView({ ...base, ...over }, fmt, printing);
const btn = (view: ReturnType<typeof abSafetyView>, act: string) => view.buttons.find((b) => b.act === act);

describe('abSafetyView', () => {
  it('up to date: green, Go back offered, Copy now still pressable (not the main button)', () => {
    const x = v({});
    expect(x.tone).toBe('ok');
    expect(x.title).toMatch(/up to date/);
    expect(x.lines[0]).toContain('T100');
    expect(btn(x, 'back')?.disabled).toBe(false);
    expect(btn(x, 'copy')).toMatchObject({ disabled: false, primary: false });
    expect(x.sides.map((s) => s.side)).toEqual(['A', 'B']);
    expect(x.sides[1]?.label).toBe('Safety copy');
  });

  it('a change waits: shows the time and Copy now is the main button', () => {
    const x = v({ due: 'wait', nextCopy: 500 });
    expect(x.title).toBe('Next safety copy after T500');
    expect(btn(x, 'copy')).toMatchObject({ primary: true, disabled: false });
  });

  it('copying: progress, paused while printing, buttons greyed with the reason', () => {
    const x = v({ preparing: true, step: 'copy', pct: 40, spare: 'incomplete', due: 'due' });
    expect(x.tone).toBe('busy');
    expect(x.pct).toBe(40);
    expect(btn(x, 'copy')?.why).toMatch(/Wait/);
    expect(btn(x, 'back')).toBeUndefined(); // the spare side is being overwritten: nothing to go back to
    expect(v({ preparing: true, step: 'copy', paused: true }).title).toMatch(/paused/);
  });

  it('armed: warns, Copy now blocked, Go back skips the update', () => {
    const x = v({ armed: true, bootChanged: true });
    expect(x.tone).toBe('warn');
    expect(btn(x, 'copy')?.why).toMatch(/Restart the Pi first/);
    expect(btn(x, 'back')?.confirm).toMatch(/without trying the update/);
  });

  it('failed update: reason, Try again first, then Go back hidden (spare is the failed side)', () => {
    const x = v({ side: 'B', spare: 'failed', failedKind: 'update', result: 'failed', reason: "Moonraker doesn't answer", nextCopy: 900, due: 'wait' });
    expect(x.tone).toBe('bad');
    expect(x.lines[0]).toContain("Moonraker doesn't answer");
    expect(x.lines[1]).toContain('T900');
    expect(x.buttons.map((b) => b.act)).toEqual(['again']);
    expect(x.buttons[0]?.restarts).toBe(true);
  });

  it('after Go back: the left side is kept until the next copy', () => {
    const x = v({ side: 'B', spare: 'previous', due: 'wait', nextCopy: 700 });
    expect(x.sides[0]).toMatchObject({ side: 'A', label: 'The system you left' });
    expect(btn(x, 'back')?.confirm).toMatch(/system you left/);
  });

  it('on trial: checks shown, nothing to press', () => {
    const x = v({ onTrial: true, checks: 2 });
    expect(x.lines[0]).toMatch(/^2 of 3/);
    expect(x.buttons.every((b) => b.disabled)).toBe(true);
  });

  it('no copy yet with an untried kernel: warns', () => {
    const x = v({ spare: 'none', due: 'now', bootChanged: true, when: null });
    expect(x.title).toMatch(/waits for a restart/);
    expect(btn(x, 'back')).toBeUndefined();
  });

  it('printing greys Go back', () => {
    expect(btn(v({}, true), 'back')).toMatchObject({ disabled: true, why: 'Not while the printer prints.' });
  });

  it('a copy that failed says why', () => {
    const x = v({ error: 'the system changed while it was copied (an update?). The copy is made again later', spare: 'incomplete', due: 'due' });
    expect(x.lines[0]).toMatch(/^The system changed/);
  });

  it('after Go back to another Klipper, says to flash a refused board again (Q288)', () => {
    expect(v({ spare: 'previous', due: 'wait', klipperChanged: true }).lines.at(-1)).toMatch(/different Klipper.*flash that board again/);
    expect(v({ spare: 'previous', due: 'wait' }).lines.join(' ')).not.toMatch(/different Klipper/);
    expect(v({ onTrial: true, klipperChanged: true }).lines.join(' ')).not.toMatch(/different Klipper/);
  });

  it('names the RavenOS files kept as the user changed them, and a move that failed (§10a)', () => {
    expect(v({ spare: 'previous', due: 'wait', ravenosKept: ['macros/park.cfg', 'macros/new.cfg'] }).lines.join(' '))
      .toMatch(/Kept as you changed it: macros\/park\.cfg, macros\/new\.cfg\./);
    expect(v({ spare: 'previous', due: 'wait', ravenosError: "git couldn't move the RavenOS folder: x" }).lines.join(' '))
      .toMatch(/RavenOS stayed at its newer version: git couldn't/);
    expect(v({ spare: 'previous', due: 'wait', ravenosKept: [] }).lines.join(' ')).not.toMatch(/RavenOS/);
    expect(btn(v({ spare: 'copy', due: 'current', when: 1 }), 'back')?.confirm).toMatch(/RavenOS goes back/);
  });
});

describe('abSafetyPollMs', () => {
  it('fast while busy', () => {
    expect(abSafetyPollMs({ ...base, preparing: true })).toBe(2000);
    expect(abSafetyPollMs(base)).toBe(15000);
    expect(abSafetyPollMs(null)).toBe(15000);
  });
});
