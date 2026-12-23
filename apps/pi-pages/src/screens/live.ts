// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Realtime Analysis: live vibration spectrum + signal from one accelerometer.

import { h, field, select, seg, toast } from '../ui';
import { findSensors, stream, SampleBuffer, type Sensor, type Stream } from '../accel';
import { spectrum, peak } from '../dsp';
import { Chart, clip, legend } from '../chart';
import { LIVE_ID, saveRecording } from '../store';
import type { Screen } from '../main';

const AX = [
  ['x', 'X', '#38bdf8'],
  ['y', 'Y', '#72b41a'],
  ['z', 'Z', '#f59e0b'],
] as const;
const KEEP_SECS = 30;
const SPECTRUM_SECS = 2;

export async function liveScreen(): Promise<Screen> {
  const sensors = await findSensors();
  const el = h('div', {},
    h('h1', { class: 'title' }, 'Realtime Analysis'),
    h('p', { class: 'lead' }, 'Live data from an accelerometer while the printer moves. Move the printer from Mainsail or run an analysis macro, and watch the vibrations here.'),
  );
  if (!sensors.length) {
    el.append(h('div', { class: 'card empty' }, 'No accelerometer in this printer\'s config (adxl345, lis2dw or Beacon). Add one in the Configurator first.'));
    return { crumb: ['Analysis', h('b', {}, 'Realtime Analysis')], el };
  }

  let sensor: Sensor = sensors[0]!;
  let shown = ['x', 'y'];
  let mode = 'both';
  let st: Stream | null = null;
  let buf = new SampleBuffer(1);
  let timer = 0;

  const status = h('span', { class: 'tag' }, '○ Stopped');
  const startBtn = h('button', { class: 'btn primary', onclick: () => (st ? stop() : start()) }, '▶ Start stream');
  const peaksBox = h('dl', { class: 'kv' });
  const specCard = h('div', { class: 'card' }, h('h3', {}, 'Vibration spectrum', h('span', { class: 'r' }, `last ${SPECTRUM_SECS} s, updates every 0.5 s`)));
  const specBox = h('div', { class: 'chartbox' });
  specCard.append(specBox, legend(AX.map(([, l, c]) => [c, l])));
  const sigCard = h('div', { class: 'card' }, h('h3', {}, 'Signal'));
  const sigBox = h('div', { class: 'chartbox', style: 'min-height:11rem' });
  sigCard.append(sigBox, legend(AX.map(([, l, c]) => [c, l])));

  let marks: [number, string][] = [];
  const spec = new Chart(specBox, AX.map(([, l, c]) => ({ label: l, color: c })), { xLabel: 'Frequency (Hz)', yLabel: 'Power spectral density', xRange: [0, 200], marks: () => marks });
  const sig = new Chart(sigBox, AX.map(([, l, c]) => ({ label: l, color: c, width: 1.2 })), { xLabel: `Time (last ${SPECTRUM_SECS} s)`, yLabel: 'mm/s²', height: 170 });
  // The signal can go negative: its own y range
  sig.plot.scales.y!.range = (_u, min, max) => {
    const m = Math.max(Math.abs(min), Math.abs(max), 1) * 1.1;
    return [-m, m];
  };

  const applyShown = () => {
    AX.forEach(([k], i) => {
      spec.show(i, shown.includes(k));
      sig.show(i, shown.includes(k));
    });
    specCard.style.display = mode === 'signal' ? 'none' : '';
    sigCard.style.display = mode === 'spectrum' ? 'none' : '';
  };

  function draw() {
    const last = buf.last(SPECTRUM_SECS);
    const rate = st?.rate() ?? 0;
    status.textContent = st ? `● Streaming · ${Math.round(rate).toLocaleString()} samples/s` : '○ Stopped';
    status.className = st ? 'tag g' : 'tag';
    if (last.length < 64) return;
    const s = spectrum(last);
    if (s) {
      const n = clip(s.freqs);
      const f = s.freqs.subarray(0, n);
      const per = { x: s.x.subarray(0, n), y: s.y.subarray(0, n), z: s.z.subarray(0, n) };
      spec.set(f, [per.x, per.y, per.z]);
      marks = [];
      peaksBox.replaceChildren();
      for (const [k, l] of AX) {
        if (!shown.includes(k)) continue;
        const [pf, pv] = peak(f, per[k]);
        marks.push([pf, `${l} ${pf.toFixed(0)} Hz`]);
        peaksBox.append(h('dt', {}, `${l} peak`), h('dd', {}, `${pf.toFixed(1)} Hz`), h('dt', {}, `${l} level`), h('dd', {}, pv.toExponential(2)));
      }
    }
    // signal: decimate to ~1000 points
    const step = Math.max(1, Math.floor(last.length / 1000));
    const t0 = last[last.length - 1]![0] - SPECTRUM_SECS;
    const tx: number[] = [];
    const ys: number[][] = [[], [], []];
    for (let i = 0; i < last.length; i += step) {
      const p = last[i]!;
      tx.push(p[0] - t0);
      ys[0]!.push(p[1]);
      ys[1]!.push(p[2]);
      ys[2]!.push(p[3]);
    }
    sig.set(tx, ys);
  }

  function start() {
    buf = new SampleBuffer(KEEP_SECS * 6000);
    st = stream(sensor, (b) => buf.push(b), (msg) => {
      toast(msg, true);
      stop();
    });
    startBtn.textContent = '■ Stop stream';
    timer = window.setInterval(draw, 500);
  }
  function stop() {
    st?.stop();
    st = null;
    clearInterval(timer);
    startBtn.textContent = '▶ Start stream';
    draw();
  }

  const saveBtn = h('button', {
    class: 'btn sm',
    onclick: async () => {
      const keep = buf.last(KEEP_SECS);
      if (keep.length < 4096) return toast('Not enough data yet: stream for a few seconds first.', true);
      saveBtn.disabled = true;
      try {
        const created = Date.now();
        const file = await saveRecording(
          { macroId: LIVE_ID, macroName: 'Live recordings', created, sequences: [{ id: 'live', name: sensor.label, color: '#38bdf8', sensor: sensor.object, resonance: false, axis: null, count: keep.length }] },
          [keep],
        );
        toast('Recording saved. Open it under Analysis macros → Live recordings.');
        void file;
      } catch (e) {
        toast((e as Error).message, true);
      } finally {
        saveBtn.disabled = false;
      }
    },
  }, '● Save recording');

  el.append(
    h('div', { class: 'row' },
      field('Accelerometer', select(sensors.map((s) => [s.object, s.label]), sensor.object, (v) => {
        sensor = sensors.find((s) => s.object === v)!;
        if (st) {
          stop();
          start();
        }
      })),
      field('Show', seg(AX.map(([k, l]) => [k, l]), shown, (v) => ((shown = v), applyShown()), true)),
      field('Graph', seg([['spectrum', 'Spectrum'], ['signal', 'Signal'], ['both', 'Both']], [mode], (v) => ((mode = v[0]!), applyShown()))),
      field(' ', startBtn),
      h('div', { class: 'field', style: 'margin-left:auto' }, ' ', status),
    ),
    h('div', { class: 'grid2' },
      h('div', { style: 'display:flex;flex-direction:column;gap:1rem;min-width:0' }, specCard, sigCard),
      h('div', { style: 'display:flex;flex-direction:column;gap:1rem' },
        h('div', { class: 'card' }, h('h3', {}, 'Peaks now'), peaksBox),
        h('div', { class: 'card' }, h('h3', {}, 'Sensors on this printer'),
          h('dl', { class: 'kv' }, ...sensors.flatMap((s, i) => [h('dt', {}, s.label), h('dd', {}, h('span', { class: i === 0 ? 'tag g' : 'tag' }, s.object === 'beacon' ? 'toolhead' : 'found'))])),
          h('p', { class: 'note' }, 'Only sensors in this printer\'s config are listed (hardware decides).')),
        h('div', { class: 'card' }, h('h3', {}, 'Save this view'), h('p', { class: 'note', style: 'margin:0 0 .7rem' }, `Keeps the last ${KEEP_SECS} s as a recording, to compare later.`), saveBtn),
      ),
    ),
  );
  applyShown();

  return {
    crumb: ['Analysis', h('b', {}, 'Realtime Analysis')],
    el,
    leave: () => {
      stop();
      spec.destroy();
      sig.destroy();
    },
  };
}
