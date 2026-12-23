// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The VAOC result at the end of a run (Q139 = 1, mock-up ?s=vaocresult|vaocresultbad): a pop-up on the VAOC page and
// the same three lines in the console (macro RAVEN_VAOC_RESULT, macros/idex/vaoc.cfg; keep both in step).
// Z uses RatOS's bands (zBand, switch-z.ts); X/Y "aligned" = Auto align's pass (last 2 checks within ±0.030 mm).
import { zBand } from './switch-z';

export type Verdict = 'ok' | 'warn' | 'bad';

export interface VaocResultIn {
  /** checked = Auto align passed; hand = T1 saved by hand (not checked by the camera) */
  xy: 'checked' | 'hand';
  offset: [number, number];
  /** how far T1's X/Y offset moved in this VAOC run, mm */
  change: number;
  /** T1's Z offset to T0 (idex_zoffset: + = T1 sits higher) */
  z: number;
  /** false = no Z measurement on the switch in this run (the saved value is rated) */
  zMeasured: boolean;
}

export interface VaocResultOut {
  title: string;
  sub: string;
  xyBadge: { text: string; v: Verdict };
  xyText: string;
  offsetText: string;
  zText: string;
  zBadge: { text: string; v: Verdict };
  single: { text: string; v: Verdict };
  copy: { text: string; v: Verdict };
  advice: string;
  againButton: boolean;
}

const sg = (v: number, d = 3) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(d)}`;

export function vaocResult(r: VaocResultIn): VaocResultOut {
  const band = zBand(r.z);
  const za = Math.abs(r.z).toFixed(3);
  const where = r.z > 0 ? 'higher' : 'lower';
  const zv: Verdict = band.word === 'perfect' || band.word === 'good' ? 'ok' : band.word === 'high' ? 'warn' : 'bad';
  const copy: { text: string; v: Verdict } =
    zv === 'ok' ? { text: 'OK', v: 'ok' }
      : band.word === 'high' ? { text: 'OK with a 0.3 mm first layer', v: 'warn' }
        : band.word === 'bad' ? { text: 'not recommended', v: 'bad' }
          : { text: "don't", v: 'bad' };
  const title = zv === 'ok' ? 'VAOC done: ready for every print mode'
    : band.word === 'high' ? 'VAOC done: copy and mirror need a 0.3 mm first layer'
      : band.word === 'bad' ? 'VAOC done: copy and mirror not recommended'
        : "VAOC done: don't print copy or mirror";
  const xyWord = r.xy === 'checked' ? 'X/Y is aligned' : 'X/Y was set by hand';
  const sub = zv === 'ok'
    ? (r.xy === 'checked' ? 'Both nozzles line up in X, Y and Z.' : 'X/Y was set by hand (not checked by the camera); Z lines up.')
    : `${xyWord}, but T1 sits ${za} mm ${where} than T0.`;
  const advice = zv === 'ok' ? 'Saved for this printer. Run VAOC again after changing a nozzle or hotend.'
    : band.word === 'high' ? 'Use at least a 0.3 mm first layer for copy and mirror prints, or level the nozzles (both screwed in fully, hotends at the same height) and run VAOC again.'
      : 'Level the nozzles (check both are screwed in fully and the hotends sit at the same height), then run VAOC again.';
  return {
    title,
    sub,
    xyBadge: r.xy === 'checked' ? { text: 'aligned', v: 'ok' } : { text: 'by hand', v: 'warn' },
    xyText: r.xy === 'checked' ? 'last 2 checks within ±0.030 mm' : 'saved by hand, not checked by the camera',
    offsetText: `X ${sg(r.offset[0])} · Y ${sg(r.offset[1])} (changed ${r.change.toFixed(3)} mm)`,
    zText: `${sg(r.z)} mm${r.zMeasured ? '' : ' (saved, not measured in this run)'}`,
    zBadge: { text: band.word, v: zv },
    single: { text: 'OK', v: 'ok' },
    copy,
    advice,
    againButton: zv !== 'ok',
  };
}
