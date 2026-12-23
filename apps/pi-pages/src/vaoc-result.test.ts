// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { vaocResult } from './vaoc-result';

const base = { xy: 'checked' as const, offset: [0.1102, -0.1023] as [number, number], change: 0.295, zMeasured: true };

describe('VAOC result (Q139, mock-up ?s=vaocresult|vaocresultbad)', () => {
  it('good Z: every print mode, no "again" button', () => {
    const r = vaocResult({ ...base, z: 0.0225 });
    expect(r.title).toBe('VAOC done: ready for every print mode');
    expect(r.sub).toBe('Both nozzles line up in X, Y and Z.');
    expect(r.xyBadge).toEqual({ text: 'aligned', v: 'ok' });
    expect(r.offsetText).toBe('X +0.110 · Y −0.102 (changed 0.295 mm)');
    expect(r.zText).toBe('+0.022 mm'); // 0.0225 in binary is just below: same as the macro's '%.3f'
    expect(r.zBadge).toEqual({ text: 'good', v: 'ok' });
    expect(r.copy).toEqual({ text: 'OK', v: 'ok' });
    expect(r.againButton).toBe(false);
  });
  it("RatOS's bands decide copy and mirror", () => {
    expect(vaocResult({ ...base, z: 0.01 }).zBadge.text).toBe('perfect');
    const high = vaocResult({ ...base, z: -0.07 });
    expect(high.copy).toEqual({ text: 'OK with a 0.3 mm first layer', v: 'warn' });
    expect(high.sub).toBe('X/Y is aligned, but T1 sits 0.070 mm lower than T0.');
    const bad = vaocResult({ ...base, z: 0.142 });
    expect(bad.title).toBe('VAOC done: copy and mirror not recommended');
    expect(bad.sub).toBe('X/Y is aligned, but T1 sits 0.142 mm higher than T0.');
    expect(bad.copy.v).toBe('bad');
    expect(bad.againButton).toBe(true);
    expect(vaocResult({ ...base, z: 0.25 }).copy.text).toBe("don't");
    expect(vaocResult({ ...base, z: 0.25 }).single).toEqual({ text: 'OK', v: 'ok' });
  });
  it('X/Y by hand and Z not measured are said', () => {
    const r = vaocResult({ ...base, xy: 'hand', z: 0.01, zMeasured: false });
    expect(r.xyBadge).toEqual({ text: 'by hand', v: 'warn' });
    expect(r.sub).toContain('set by hand');
    expect(r.zText).toBe('+0.010 mm (saved, not measured in this run)');
  });
});
