// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { ConsoleLines, progressDone, progressPlan, usableCams, vaocCamPort } from './run-watch';

// the 500's crowsnest.conf, 2026-12-22 (cam sections)
const CN500 = `[crowsnest]
log_level: verbose

[cam 1]
# VAOC camera (RavenOS IDEX nozzle alignment), keep it on port 8080
mode: ustreamer
port: 8080
device: /dev/RavenOS/vaoc-camera
resolution: 1920x1080

[cam 2]
mode: ustreamer
port: 8081
device: /dev/v4l/by-id/usb-U0AS01A-0_U0AS01A-0_20220525174950-video-index0
`;
const cam = (name: string, snapshot_url: string, enabled = true) => ({ name, snapshot_url, enabled });

describe('cameras (user 2026-12-22: all but the VAOC device)', () => {
  it('finds the VAOC camera port', () => {
    expect(vaocCamPort(CN500)).toBe(8080);
    expect(vaocCamPort(null)).toBeNull();
    expect(vaocCamPort('[cam 1]\nport: 8080\ndevice: /dev/video0\n')).toBeNull();
  });
  it('the VAOC camera on 8080 goes, /webcam2/ stays', () => {
    const l = usableCams([cam('VAOC', '/webcam/?action=snapshot'), cam('Chamber', '/webcam2/?action=snapshot')], CN500);
    expect(l.map((c) => c.name)).toEqual(['Chamber']);
  });
  it('a VAOC camera on 8081 takes /webcam2/ out', () => {
    const cn = '[cam 1]\nport: 8080\ndevice: /dev/v4l/by-id/x\n[cam 2]\nport: 8081\ndevice: /dev/RavenOS/vaoc-camera\n';
    const l = usableCams([cam('A', '/webcam/?action=snapshot'), cam('B', '/webcam2/?action=snapshot')], cn);
    expect(l.map((c) => c.name)).toEqual(['A']);
  });
  it('an address with the port written out goes', () => {
    const l = usableCams([cam('X', 'http://192.168.0.63:8080/?action=snapshot'), cam('Y', 'http://192.168.0.63:8081/?action=snapshot')], CN500);
    expect(l.map((c) => c.name)).toEqual(['Y']);
  });
  it('no crowsnest.conf or no VAOC entry: every camera stays', () => {
    const cams = [cam('VAOC', '/webcam/?action=snapshot'), cam('Chamber', '/webcam2/?action=snapshot')];
    expect(usableCams(cams, null)).toHaveLength(2);
    expect(usableCams(cams, '[cam 1]\nport: 8080\ndevice: /dev/video0\n')).toHaveLength(2);
  });
  it('no name guessing: a camera named nozzle on another device stays; disabled or no snapshot goes', () => {
    const l = usableCams([cam('Nozzle cam', '/webcam3/?action=snapshot'), cam('Off', '/webcam4/?action=snapshot', false), cam('None', '')], CN500);
    expect(l.map((c) => c.name)).toEqual(['Nozzle cam']);
  });
});

describe('console lines (Q668 = 1)', () => {
  const sw = { axis: 'x', end: 133 };
  it('the sweep lines become one line updating in place', () => {
    const c = new ConsoleLines();
    c.step('Input shaper X: recording…');
    c.klipper('// Disabled [input_shaper] for resonance testing', sw);
    for (let f = 5; f <= 57; f++) c.klipper(`// Testing frequency ${f} Hz`, sw);
    expect(c.lines.map((l) => l.text)).toEqual(['Input shaper X: recording…', 'Disabled [input_shaper] for resonance testing', 'Sweep X: 57 Hz of 133']);
    expect(c.lines[0]!.kind).toBe('us');
  });
  it('a new sweep starts a new line', () => {
    const c = new ConsoleLines();
    c.klipper('// Testing frequency 133 Hz', sw);
    c.klipper('// Re-enabled [input_shaper]', sw);
    c.step('Input shaper Y: recording…');
    c.klipper('// Testing frequency 5 Hz', { axis: 'y', end: 133 });
    expect(c.lines.map((l) => l.text)).toEqual(['Sweep X: 133 Hz of 133', 'Re-enabled [input_shaper]', 'Input shaper Y: recording…', 'Sweep Y: 5 Hz of 133']);
  });
  it('!! lines are errors, other lines pass through, blanks are dropped', () => {
    const c = new ConsoleLines();
    c.klipper('!! Invalid adxl345 id (got 0 vs e5)');
    c.klipper('ok');
    c.klipper('   ');
    c.klipper('// Testing frequency 9 Hz'); // no sweep running: shown as it comes
    expect(c.lines).toEqual([
      { text: '!! Invalid adxl345 id (got 0 vs e5)', kind: 'err' },
      { text: 'ok', kind: 'klipper' },
      { text: 'Testing frequency 9 Hz', kind: 'klipper' },
    ]);
  });
  it('keeps at most max lines, the sweep line still updates', () => {
    const c = new ConsoleLines(3);
    for (let i = 0; i < 5; i++) c.step(`s${i}`);
    c.klipper('// Testing frequency 5 Hz', sw);
    c.klipper('// Testing frequency 6 Hz', sw);
    expect(c.lines.map((l) => l.text)).toEqual(['s3', 's4', 'Sweep X: 6 Hz of 133']);
  });
});

describe('progress bar (Q670)', () => {
  const sw = (a = 5, b = 133) => ({ resonance: true, freqStart: a, freqEnd: b });
  const plain = { resonance: false, freqStart: 5, freqEnd: 133 };
  it('Input shaper X/Y: 2 sweeps 5–133 Hz = 256 steps, mark in the middle', () => {
    expect(progressPlan([sw(), sw()])).toEqual({ total: 256, marks: [50] });
  });
  it('a sequence without a sweep is one step', () => {
    expect(progressPlan([sw(), plain]).total).toBe(129);
  });
  it('steps follow the reported Hz', () => {
    const q = [sw(), sw()];
    expect(progressDone(q, 0, null)).toBe(0);
    expect(progressDone(q, 0, 57)).toBe(52);
    expect(progressDone(q, 0, 133)).toBe(128);
    expect(progressDone(q, 1, 5)).toBe(128);
    expect(progressDone(q, 1, 133)).toBe(256);
    expect(progressDone(q, 1, 999)).toBe(256);
    expect(progressDone(q, 1, null, true)).toBe(256);
  });
  it('the console remembers the sweep Hz; a new step clears it', () => {
    const c = new ConsoleLines();
    c.klipper('// Testing frequency 57 Hz', { axis: 'x', end: 133 });
    expect(c.hz).toBe(57);
    c.step('next');
    expect(c.hz).toBeNull();
  });
});
