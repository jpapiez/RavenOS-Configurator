// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q667 = 1 / Q668 = 1 (user 2026-12-22, docs/design-q667-running-webcam-console.md): the "Running" box shows the printer's
// webcam and a read-only console. Pure parts here (tested): which cameras may be used, and the console lines.

import type { Webcam } from './vaoc-auto';

export const VAOC_DEVICE = '/dev/RavenOS/vaoc-camera';

/** crowsnest.conf → the port of the [cam …] section on the VAOC camera's device, or null */
export function vaocCamPort(crowsnest: string | null): number | null {
  if (!crowsnest) return null;
  for (const sec of crowsnest.split(/^\[/m).slice(1)) {
    if (!/^cam\b/i.test(sec)) continue;
    const val = (k: string) => sec.match(new RegExp(`^\\s*${k}\\s*[:=]\\s*([^#;\\r\\n]*)`, 'mi'))?.[1]?.trim();
    if (val('device') !== VAOC_DEVICE) continue;
    const port = Number(val('port'));
    return Number.isInteger(port) && port > 0 ? port : null;
  }
  return null;
}

/** our nginx (r3dtech-install.sh): port 8080 → /webcam/, 8081 → /webcam2/, 8082 → /webcam3/, 8083 → /webcam4/ */
function onPort(url: string, port: number): boolean {
  const n = port - 8079;
  const path = n === 1 ? '/webcam/' : n >= 2 && n <= 4 ? `/webcam${n}/` : null;
  let u: URL;
  try {
    u = new URL(url, 'http://printer.local');
  } catch {
    return false;
  }
  if (u.port === String(port)) return true;
  return path !== null && u.pathname.startsWith(path);
}

/** user 2026-12-22: every camera except the VAOC camera (crowsnest's /dev/RavenOS/vaoc-camera entry); no name guessing */
export function usableCams<T extends Webcam>(cams: T[], crowsnest: string | null): T[] {
  const port = vaocCamPort(crowsnest);
  return cams.filter((c) => c.enabled !== false && !!c.snapshot_url && (port === null || !onPort(c.snapshot_url, port)));
}

export interface ConLine {
  text: string;
  kind: 'klipper' | 'us' | 'err';
}

const SWEEP = /^(?:\/\/\s*)?Testing frequency (\d+(?:\.\d+)?) Hz\s*$/;

/** Q668 = 1: Klipper's one-line-per-Hz sweep becomes one line updating in place: "Sweep X: 57 Hz of 133" */
export class ConsoleLines {
  lines: ConLine[] = [];
  /** Q670: the Hz of the running sweep's last "Testing frequency" line, null when no sweep line came yet */
  hz: number | null = null;
  private sweepAt = -1;
  constructor(private max = 300) {}

  /** a step of ours (green); also ends the current sweep line */
  step(text: string): void {
    this.sweepAt = -1;
    this.hz = null;
    this.add({ text, kind: 'us' });
  }

  /** a Klipper reply; sweep = the running sequence's axis and end frequency, if it sweeps */
  klipper(raw: string, sweep?: { axis: string; end: number }): void {
    const text = raw.replace(/\s+$/, '');
    if (!text) return;
    const m = sweep && text.match(SWEEP);
    if (m && sweep) {
      this.hz = Number(m[1]);
      const line: ConLine = { text: `Sweep ${sweep.axis.toUpperCase()}: ${Math.round(Number(m[1]))} Hz of ${sweep.end}`, kind: 'klipper' };
      if (this.sweepAt >= 0 && this.sweepAt < this.lines.length) this.lines[this.sweepAt] = line;
      else this.sweepAt = this.add(line);
      return;
    }
    this.sweepAt = -1;
    this.add({ text: text.replace(/^\/\/\s?/, ''), kind: text.startsWith('!!') ? 'err' : 'klipper' });
  }

  private add(l: ConLine): number {
    this.lines.push(l);
    if (this.lines.length > this.max) {
      const cut = this.lines.length - this.max;
      this.lines.splice(0, cut);
      if (this.sweepAt >= 0) this.sweepAt -= cut;
    }
    return this.lines.length - 1;
  }
}

/** Q670 (user 2026-12-22): the Running box's real progress bar. A sweep = (end − start) steps, one per Hz Klipper reports;
 *  a sequence without a sweep = 1 step. */
export interface ProgSeq {
  resonance: boolean;
  freqStart: number;
  freqEnd: number;
}

const seqSteps = (q: ProgSeq) => (q.resonance ? Math.max(1, Math.round(q.freqEnd - q.freqStart)) : 1);

/** total steps, and where each sequence ends (for the marks between sequences, in %) */
export function progressPlan(seqs: ProgSeq[]): { total: number; marks: number[] } {
  const total = seqs.reduce((n, q) => n + seqSteps(q), 0);
  const marks: number[] = [];
  let at = 0;
  for (const q of seqs.slice(0, -1)) {
    at += seqSteps(q);
    marks.push((at / total) * 100);
  }
  return { total, marks };
}

/** steps done: all sequences before `index`, plus the running sweep's Hz (or `finished` = this sequence is done too) */
export function progressDone(seqs: ProgSeq[], index: number, hz: number | null, finished = false): number {
  let n = 0;
  for (let i = 0; i < index && i < seqs.length; i++) n += seqSteps(seqs[i]!);
  const q = seqs[index];
  if (!q) return n;
  if (finished) return n + seqSteps(q);
  if (q.resonance && hz !== null) n += Math.min(seqSteps(q), Math.max(0, Math.round(hz - q.freqStart)));
  return n;
}
