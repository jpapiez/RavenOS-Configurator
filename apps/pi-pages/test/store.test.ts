// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { decode, encode, fileTime, type RecordingMeta } from '../src/store';
import type { Sample } from '../src/dsp';

describe('recording file', () => {
  it('round-trips meta and samples (time from each sequence start)', async () => {
    const a: Sample[] = [[100.5, 1, 2, 3], [100.75, -4, 5.5, 6]];
    const b: Sample[] = [[200, 7, 8, 9]];
    const meta: RecordingMeta = {
      macroId: 'm1', macroName: 'Belt check A/B', created: Date.UTC(2026, 11, 7, 4, 12),
      sequences: [
        { id: 's1', name: 'A belt', color: '#38bdf8', sensor: 'beacon', resonance: true, axis: '1,1', count: 2 },
        { id: 's2', name: 'B belt', color: '#72b41a', sensor: 'beacon', resonance: true, axis: '1,-1', count: 1 },
      ],
    };
    const r = decode(await encode(meta, [a, b]).arrayBuffer(), 'x.rec');
    expect(r.macroName).toBe('Belt check A/B');
    expect(r.data[0]).toEqual([[0, 1, 2, 3], [0.25, -4, 5.5, 6]]);
    expect(r.data[1]).toEqual([[0, 7, 8, 9]]);
  });
  it('reads the time back from the file name', () => {
    expect(fileTime('2026-12-07T04-12-00-000Z.rec')).toBe(Date.UTC(2026, 11, 7, 4, 12));
  });
});
