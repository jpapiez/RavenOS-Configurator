// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Analysis macros live in Moonraker's database (every PC and phone sees the same list);
// recordings are files in config/Analysis/<macro id>/ (Q70: own folder; Moonraker write-protects RavenOS/).

import { mr } from './moonraker';
import type { Sample } from './dsp';

export type Axis = 'x' | 'y' | '1,1' | '1,-1';

export interface Sequence {
  id: string;
  name: string;
  color: string;
  /** Klipper object of the accelerometer, e.g. "beacon", "adxl345 toolboard_t0" */
  sensor: string;
  /** true: Klipper's TEST_RESONANCES sweep; false: the G-code below is run while recording */
  resonance: boolean;
  axis: Axis;
  freqStart: number;
  freqEnd: number;
  before: string;
  /** G-code after recording (Q73: e.g. back to the T0 carriage); also runs when the sweep fails */
  after?: string;
  gcode: string;
}

export interface Macro {
  id: string;
  name: string;
  description: string;
  sequences: Sequence[];
  lastRun?: number;
}

export const COLORS: [string, string][] = [
  ['#38bdf8', 'Blue'],
  ['#72b41a', 'Green'],
  ['#f59e0b', 'Orange'],
  ['#ef4444', 'Red'],
  ['#a78bfa', 'Purple'],
  ['#f472b6', 'Pink'],
];

export const AXES: [Axis, string][] = [
  ['x', 'X axis'],
  ['y', 'Y axis'],
  ['1,1', 'Diagonal 1,1 (A belt on CoreXY)'],
  ['1,-1', 'Diagonal 1,-1 (B belt on CoreXY)'],
];

const NS = 'ravenos';
const KEY = 'analysis_macros';
export const LIVE_ID = 'live';
/** Q645: SHAPER_GRAPHS / BELT_GRAPH from the console save here (RavenOS klippy/extras/raven_graphs.py) */
export const CONSOLE_ID = 'console';
const DIR = 'Analysis';

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function newSequence(sensor: string, n: number): Sequence {
  return {
    id: newId(),
    name: `Sequence ${n}`,
    color: COLORS[(n - 1) % COLORS.length]![0],
    sensor,
    resonance: true,
    axis: 'x',
    freqStart: 5,
    freqEnd: 133,
    before: '',
    after: '',
    gcode: '',
  };
}

/** The starter macros a new printer gets (once). */
export function defaultMacros(sensor: string, corexy: boolean): Macro[] {
  const seq = (name: string, color: string, axis: Axis): Sequence => ({ ...newSequence(sensor, 1), id: newId(), name, color, axis });
  const list: Macro[] = [
    {
      id: newId(),
      name: 'Input shaper X/Y',
      description: 'Resonance sweep 5–133 Hz on X and Y',
      sequences: [seq('X axis', '#38bdf8', 'x'), seq('Y axis', '#72b41a', 'y')],
    },
  ];
  if (corexy)
    list.unshift({
      id: newId(),
      name: 'Belt check A/B',
      description: 'Diagonal sweeps, isolates the A and B belt (CoreXY)',
      sequences: [seq('A belt', '#38bdf8', '1,1'), seq('B belt', '#72b41a', '1,-1')],
    });
  return list;
}

/** Mock-up starter: no moves, the part fan steps 0 → 100 % while recording (finds fan vibration). */
export function fanNoise(sensor: string): Macro {
  const steps = [0, 25, 50, 75, 100].map((p) => `M106 S${Math.round((p / 100) * 255)}\nG4 P3000`).join('\n');
  return {
    id: newId(),
    name: 'Fan noise',
    description: 'No moves, part fan 0 → 100 %, finds fan vibration',
    sequences: [{ ...newSequence(sensor, 1), name: 'Part fan 0–100 %', color: '#f59e0b', resonance: false, gcode: `${steps}\nM107` }],
  };
}

/** IDEX starter (mock-up, Q73 = 1): the same X sweep on the T1 carriage. Plain Klipper SET_DUAL_CARRIAGE, no tool change:
 *  T0 parks at its own end first (so the carriages can't meet), T1 parks at its end after and T0 is active again. */
export interface Idex {
  t0Park: number;
  t1Park: number;
}
export function t1CarriageCheck(sensor: string, idex: Idex): Macro {
  return {
    id: newId(),
    name: 'T1 carriage check',
    description: 'Same sweep on the T1 carriage (IDEX)',
    sequences: [{
      ...newSequence(sensor, 1),
      name: 'T1 X axis',
      color: '#a78bfa',
      axis: 'x',
      before: `G90\nSET_DUAL_CARRIAGE CARRIAGE=0\nG0 X${idex.t0Park} F6000\nSET_DUAL_CARRIAGE CARRIAGE=1`,
      after: `G0 X${idex.t1Park} F6000\nSET_DUAL_CARRIAGE CARRIAGE=0`,
    }],
  };
}

/** Starters added after a printer got its list (by name, offered once, so a deleted one stays deleted). */
export const LATER_STARTERS = ['T1 carriage check', 'Fan noise'];
export const STARTERS_KEY = 'analysis_starters_offered';

export async function loadMacros(): Promise<Macro[] | null> {
  return mr.dbGet<Macro[] | null>(NS, KEY, null);
}

export async function saveMacros(list: Macro[]): Promise<void> {
  await mr.dbSet(NS, KEY, list);
}

// ---- recordings ----

export interface RecSeq {
  id: string;
  name: string;
  color: string;
  sensor: string;
  resonance: boolean;
  axis: Axis | null;
  count: number;
  /** IDEX: carriage that was active while recording (0 = T0, 1 = T1); missing on non-IDEX printers and older recordings */
  carriage?: number;
}

/** Which carriage a sweep ran on. Q75 = 1 kept T1 sweeps for comparison; Q642 = 1: on IDEX "Use this" saves them for T1.
 *  Older recordings have no carriage: fall back to the T1 toolhead sensor. */
export const onT1 = (q: RecSeq) => (q.carriage ?? (/_t1$/.test(q.sensor) ? 1 : 0)) === 1;

export interface RecordingMeta {
  macroId: string;
  macroName: string;
  created: number;
  sequences: RecSeq[];
}

export interface Recording extends RecordingMeta {
  file: string;
  data: Sample[][];
}

const MAGIC = 'RVNREC1\n';

/** One file: magic, header length (uint32 LE), JSON header, then Float32 [t,x,y,z] per sample, sequence after sequence (t from the sequence start). */
export function encode(meta: RecordingMeta, data: Sample[][]): Blob {
  const head = new TextEncoder().encode(JSON.stringify(meta));
  const total = data.reduce((a, d) => a + d.length, 0);
  const f = new Float32Array(total * 4);
  let o = 0;
  for (const d of data) {
    const t0 = d[0]?.[0] ?? 0;
    for (const s of d) {
      f[o++] = s[0] - t0;
      f[o++] = s[1];
      f[o++] = s[2];
      f[o++] = s[3];
    }
  }
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, head.length, true);
  const pad = new Uint8Array((4 - ((MAGIC.length + 4 + head.length) % 4)) % 4);
  return new Blob([MAGIC, len, head, pad, f], { type: 'application/octet-stream' });
}

export function decode(buf: ArrayBuffer, file: string): Recording {
  const bytes = new Uint8Array(buf);
  if (new TextDecoder().decode(bytes.subarray(0, MAGIC.length)) !== MAGIC) throw new Error(`${file} is not a RavenOS recording`);
  const hl = new DataView(buf).getUint32(MAGIC.length, true);
  const hs = MAGIC.length + 4;
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(hs, hs + hl))) as RecordingMeta;
  let off = hs + hl;
  off += (4 - (off % 4)) % 4;
  const f = new Float32Array(buf, off);
  const data: Sample[][] = [];
  let o = 0;
  for (const s of meta.sequences) {
    const d: Sample[] = [];
    for (let i = 0; i < s.count; i++, o += 4) d.push([f[o]!, f[o + 1]!, f[o + 2]!, f[o + 3]!]);
    data.push(d);
  }
  return { ...meta, file, data };
}

const fileName = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-') + '.rec';

export async function saveRecording(meta: RecordingMeta, data: Sample[][]): Promise<string> {
  const name = fileName(meta.created);
  await mr.write(`${DIR}/${meta.macroId}/${name}`, encode(meta, data));
  fresh();
  return name;
}

/** Recording files of a macro, newest first. */
let allRecs: { at: number; p: Promise<string[]> } | null = null;
export async function listRecordings(macroId: string): Promise<string[]> {
  // one listing for all macros (the macro list asks for every macro at once), reused for 2 s
  if (!allRecs || Date.now() - allRecs.at > 2000) allRecs = { at: Date.now(), p: mr.listAll(DIR) };
  const p = allRecs.p;
  p.catch(() => (allRecs = null));
  const pre = `${macroId}/`;
  return (await p).filter((f) => f.startsWith(pre) && f.endsWith('.rec') && !f.slice(pre.length).includes('/')).map((f) => f.slice(pre.length)).sort().reverse();
}
/** After saving or deleting a recording the next listing must be fresh. */
const fresh = () => (allRecs = null);

export async function loadRecording(macroId: string, file: string): Promise<Recording> {
  const r = await mr.read(`${DIR}/${macroId}/${file}`);
  if (!r) throw new Error('Recording not found');
  return decode(await r.arrayBuffer(), file);
}

export const deleteRecording = (macroId: string, file: string) => mr.remove(`${DIR}/${macroId}/${file}`).finally(fresh);

/** "2026-12-07T04-12-00-000Z.rec" → ms */
export function fileTime(file: string): number {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/.exec(file);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : 0;
}
