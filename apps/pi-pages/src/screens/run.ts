// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// One recording: all sequences in one graph, belt comparison (2 sequences), input shaper per sweep.

import { h, seg, modal, toast, fmtTime, fill } from '../ui';
import { mr } from '../moonraker';
import { spectrum, peaks, normalize, type Spectrum } from '../dsp';
import { findBestShaper, type ShaperResult } from '../shaper';
import { Chart, clip, legend } from '../chart';
import { interp, beltStats } from '../analysis-calc';
import { deleteRecording, listRecordings, loadRecording, LIVE_ID, CONSOLE_ID, onT1, type Recording } from '../store';
import { savePicture, download, pictureName } from '../picture';
import { loadsAnalysis, idexModes, idexShaperGcode, IDEX_MODE_NAMES } from '../shaper-save';
import type { Screen } from '../main';

// Q70: everything Analysis writes lives in config/Analysis/ (RavenOS/ is write-protected by Moonraker)
const SHAPER_FILE = 'Analysis/input-shaper.cfg';

export async function runScreen(macroId: string, file?: string): Promise<Screen> {
  const files = await listRecordings(macroId);
  file ??= files[0];
  if (!file) return { crumb: ['Analysis', h('b', {}, 'Recordings')], el: h('div', { class: 'card empty' }, 'No recordings yet.') };
  const rec = await loadRecording(macroId, file);
  // IDEX (Q642): Klipper takes no [input_shaper] values with a [dual_carriage]; "Use this" saves per tool mode instead
  const idex = (await mr.objects().catch(() => [] as string[])).includes('dual_carriage');
  const idx = files.indexOf(file);
  const charts: Chart[] = [];
  const specs = rec.data.map((d) => spectrum(d));
  const secs = rec.data.reduce((a, d) => a + (d.length ? d[d.length - 1]![0] - d[0]![0] : 0), 0);

  const nav = (to: string | undefined, label: string) =>
    h('a', { class: 'btn sm', href: to ? `#run/${macroId}/${to}` : undefined, style: to ? '' : 'opacity:.4;pointer-events:none' }, label);

  // ---- comparison graph ----
  const cmpBox = h('div', { class: 'chartbox' });
  const shown = rec.sequences.map((q, i) => ({ q, s: specs[i] })).filter((x): x is { q: typeof x.q; s: Spectrum } => !!x.s);
  const cmpCard = h('div', { class: 'card' }, h('h3', {}, shown.length > 1 ? "Comparison" : "Vibration spectrum", h('span', { class: 'r' }, shown.map((x) => x.q.name).join(' vs '))), cmpBox, legend(shown.map((x) => [x.q.color, x.q.name])));
  let cmpMarks: [number, string][] = [];

  // ---- side cards ----
  const side = h('div', { style: 'display:flex;flex-direction:column;gap:1rem' });
  // belt result only for the two diagonal sweeps of a belt check (A = 1,1 and B = 1,-1)
  const belts = shown.length === 2 && shown.every((x) => x.q.axis === '1,1' || x.q.axis === '1,-1') && shown[0]!.q.axis !== shown[1]!.q.axis;
  if (belts) side.append(beltCard(shown[0]!.s, shown[1]!.s, shown[0]!.q.name, shown[1]!.q.name));

  // ---- input shaper (resonance sweeps only) ----
  const sweeps = rec.sequences.map((q, i) => ({ q, s: specs[i] })).filter((x): x is { q: typeof x.q; s: Spectrum } => x.q.resonance && !!x.s);
  const shaperCard = h('div', { class: 'card' });
  const useCard = h('div', { class: 'card' });
  let shaperChart: Chart | null = null;
  const drawShaper = (k: number) => {
    shaperChart?.destroy();
    const { q, s } = sweeps[k]!;
    const { all, best } = findBestShaper(s.freqs, s.sum);
    const n = clip(s.freqs);
    const f = s.freqs.subarray(0, n);
    const p = normalize(s.freqs, s.sum).subarray(0, n);
    const resp = interp(best.bins, best.vals, f);
    const after = p.map((v, i) => v * resp[i]!);
    const box = h('div', { class: 'chartbox' });
    const t1 = onT1(q);
    const axisOk = (q.axis === 'x' || q.axis === 'y') && (idex || !t1);
    const carriage = t1 ? 1 : 0;
    const modes = axisOk ? idexModes(q.axis as 'x' | 'y', carriage).map((n) => IDEX_MODE_NAMES[n]).join(' and ') : '';
    fill(shaperCard,
      h('h3', {}, 'Input shaper', h('span', { class: 'r' }, `${q.name} · recommended: ${best.name.toUpperCase()} ${best.freq.toFixed(1)} Hz`)),
      sweeps.length > 1 ? h('div', { style: 'margin-bottom:.6rem' }, seg(sweeps.map((x, i) => [String(i), x.q.name]), [String(k)], (v) => drawShaper(+v[0]!))) : null,
      box,
      legend([[q.color, 'Measured'], [q.color, 'After the shaper (dashed)'], ['#9ba1a6', 'Shaper response']]),
      h('table', { style: 'margin-top:.6rem' },
        h('thead', {}, h('tr', {}, ...['Shaper', 'Freq.', 'Vibr.', 'Smooth.', 'Max accel', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...all.map((r) => shaperRow(r, r === best, axisOk ? (q.axis as 'x' | 'y') : null, idex, carriage))),
      ),
    );
    shaperChart = new Chart(box, [{ label: 'Measured', color: q.color }, { label: 'After', color: q.color, dash: true }, { label: 'Response', color: '#9ba1a6', width: 1.2, right: true }], {
      xLabel: 'Frequency (Hz)',
      yLabel: 'Power spectral density',
      xRange: [0, 200],
    });
    shaperChart.set(f, [p, after, resp]);
    fill(useCard,
      h('h3', {}, 'Use this shaper'),
      t1 && !idex
        ? h('p', { class: 'note', style: 'margin:0' }, 'This sweep ran on the T1 carriage: the numbers are for comparison only.')
        : axisOk && idex
        ? h('p', { class: 'note', style: 'margin:0 0 .7rem' }, `"Use this" saves the ${q.axis!.toUpperCase()} shaper for ${modes} in the RavenOS variables of this printer and uses it at once, no restart. Each toolhead pick loads its own shaper; copy and mirror get none until they're measured.`)
        : axisOk
        ? h('p', { class: 'note', style: 'margin:0 0 .7rem' }, '"Use this" writes ', h('code', {}, '[input_shaper]'), ` for the ${q.axis!.toUpperCase()} axis into config/Analysis/input-shaper.cfg, which RavenOS loads. Klipper restarts after saving.`)
        : h('p', { class: 'note', style: 'margin:0' }, 'This sweep ran on a diagonal (belt check): use an X or Y sweep for the input shaper.'),
      axisOk && !idex ? h('dl', { class: 'kv' }, h('dt', {}, `shaper_type_${q.axis}`), h('dd', {}, best.name), h('dt', {}, `shaper_freq_${q.axis}`), h('dd', {}, best.freq.toFixed(1))) : null,
    );
  };
  if (sweeps.length) {
    side.append(useCard);
  }

  const el = h('div', {},
    h('div', { class: 'row' },
      h('div', {},
        h('h1', { class: 'title' }, `${rec.macroName} · ${fmtTime(rec.created)}`),
        h('p', { class: 'lead' }, `Recorded with ${[...new Set(rec.sequences.map((q) => q.sensor))].join(', ')}, ${rec.sequences.length} sequence${rec.sequences.length > 1 ? 's' : ''}, ${secs.toFixed(0)} s. Results are worked out on this page from the recording, with the same maths as Klipper's own input-shaper tool.`),
      ),
      h('div', { class: 'row', style: 'margin-left:auto;gap:.5rem' },
        nav(files[idx + 1], '← Older'), nav(files[idx - 1], 'Newer →'),
        h('button', { class: 'btn sm primary', onclick: () => picture(rec) }, 'Save picture'),
        h('button', { class: 'btn sm', onclick: () => downloadCsv(rec) }, 'Download CSV'),
        h('button', { class: 'btn sm danger', onclick: () => del(rec, macroId, files[idx + 1] ?? files[idx - 1]) }, 'Delete'),
      ),
    ),
    h('div', { class: 'grid2' }, h('div', { style: 'display:flex;flex-direction:column;gap:1rem;min-width:0' }, cmpCard, sweeps.length ? shaperCard : null), side),
  );

  // charts need their boxes in the page for the width: build them after the screen is shown
  requestAnimationFrame(() => {
    const c = new Chart(cmpBox, shown.map((x) => ({ label: x.q.name, color: x.q.color })), { xLabel: 'Frequency (Hz)', yLabel: 'Power spectral density', xRange: [0, 200], marks: () => cmpMarks });
    charts.push(c);
    if (shown.length) {
      const n = clip(shown[0]!.s.freqs);
      const f = shown[0]!.s.freqs.subarray(0, n);
      c.set(f, shown.map((x) => interp(x.s.freqs, x.s.sum, f)));
      cmpMarks = shown.map((x) => {
        const [pf] = peaks(x.s.freqs, x.s.sum, 0.25)[0] ?? [0];
        return [pf, `${x.q.name} ${pf.toFixed(0)} Hz`] as [number, string];
      });
      c.plot.redraw();
    }
    if (sweeps.length) drawShaper(0);
  });

  return {
    crumb: ['Analysis', h('a', { href: '#macros' }, macroId === LIVE_ID ? 'Live recordings' : macroId === CONSOLE_ID ? 'Console graphs' : rec.macroName), h('b', {}, `Recording ${fmtTime(rec.created)}`)],
    el,
    leave: () => {
      charts.forEach((c) => c.destroy());
      shaperChart?.destroy();
    },
  };
}

function shaperRow(r: ShaperResult, best: boolean, axis: 'x' | 'y' | null, idex: boolean, carriage: number): HTMLElement {
  return h('tr', { class: best ? 'best' : '' },
    h('td', {}, best ? h('b', {}, r.name.toUpperCase()) : r.name.toUpperCase()),
    h('td', {}, `${r.freq.toFixed(1)} Hz`),
    h('td', {}, `${(r.vibrs * 100).toFixed(1)} %`),
    h('td', {}, r.smoothing.toFixed(3)),
    h('td', {}, (Math.round(r.maxAccel / 100) * 100).toLocaleString()),
    h('td', { style: 'white-space:nowrap' }, best && h('span', { class: 'tag g' }, 'recommended'), ' ', axis && h('button', { class: 'btn sm', onclick: () => useShaper(axis, r.name, r.freq, idex, carriage) }, 'Use this')),
  );
}

/** Linear interpolation of (xs, ys) at `at`. */

/** Belt comparison card (numbers from beltStats, shared with the picture). */
function beltCard(a: Spectrum, b: Spectrum, an: string, bn: string): HTMLElement {
  const { alike, pairs, unpaired } = beltStats(a, b, an, bn);
  const main = pairs[0];
  const color = alike >= 85 ? 'var(--accent)' : alike >= 70 ? 'var(--warn)' : 'var(--err)';
  return h('div', { class: 'card' },
    h('h3', {}, 'Belt result'),
    h('div', { class: 'big', style: `color:${color}` }, `${alike.toFixed(0)} % alike`),
    h('dl', { class: 'kv', style: 'margin-top:.6rem' },
      h('dt', {}, 'Peak pair'), h('dd', {}, main ? `${main[0].toFixed(0)} / ${main[1].toFixed(0)} Hz` : '–'),
      h('dt', {}, 'Freq. delta'), h('dd', {}, main ? `${Math.abs(main[0] - main[1]).toFixed(1)} Hz` : '–'),
      h('dt', {}, 'Ampl. delta'), h('dd', {}, main ? `${((Math.abs(main[2] - main[3]) / Math.max(main[2], main[3])) * 100).toFixed(1)} %` : '–'),
      h('dt', {}, 'Unpaired peaks'), h('dd', {}, unpaired.length ? `${unpaired.length} (${unpaired.join(', ')})` : '0'),
    ),
    h('p', { class: 'note' }, alike >= 85 ? 'Belts look even. An unpaired peak often means something loose on one side.' : 'The belts differ: check the belt tension and look for something loose on one side.'),
  );
}

/** One "Use this" at a time: the files are read before its dialog opens, so a 2nd click in that gap stacked a 2nd dialog. */
let usingShaper = false;
async function useShaper(axis: 'x' | 'y', name: string, freq: number, idex: boolean, carriage: number): Promise<void> {
  if (usingShaper) return;
  usingShaper = true;
  try {
    await (idex ? useIdexShaper(axis, name, freq, carriage) : useFileShaper(axis, name, freq));
  } finally {
    usingShaper = false;
  }
}

/** "Use this": [input_shaper] into config/Analysis/input-shaper.cfg (keeps the other axis), then Klipper restarts (Q31). */
async function useFileShaper(axis: 'x' | 'y', name: string, freq: number): Promise<void> {
  const text = (f: string) => mr.read(f).then((r) => r?.text() ?? '').catch(() => '');
  const loaded = loadsAnalysis(...await Promise.all([text('printer.cfg'), text('RavenOS.cfg'), text('RavenOS/ravenos.cfg')]));
  const ok = await modal(
    `Use ${name.toUpperCase()} ${freq.toFixed(1)} Hz on ${axis.toUpperCase()}?`,
    loaded
      ? h('p', {}, 'It is saved in the RavenOS settings of this printer, then Klipper restarts to load it (a print can\'t be running).')
      : h('div', {},
          h('p', {}, 'This printer doesn\'t load the RavenOS settings yet (neither printer.cfg nor RavenOS.cfg has ', h('code', {}, '[include RavenOS/ravenos.cfg]'), '), so a saved value wouldn\'t be used.'),
          h('p', {}, 'Apply it now instead, until the next Klipper restart?')),
    loaded
      ? [{ label: 'Cancel', value: 'no' }, { label: 'Save and restart Klipper', value: 'save', kind: 'primary' }]
      : [{ label: 'Cancel', value: 'no' }, { label: 'Apply until restart', value: 'apply', kind: 'primary' }],
  );
  if (ok === 'apply') {
    await mr.gcode(`SET_INPUT_SHAPER SHAPER_TYPE_${axis.toUpperCase()}=${name} SHAPER_FREQ_${axis.toUpperCase()}=${freq.toFixed(1)}`).then(
      () => toast(`Input shaper ${axis.toUpperCase()} = ${name} ${freq.toFixed(1)} Hz, until Klipper restarts.`),
      (e) => toast((e as Error).message, true),
    );
    return;
  }
  if (ok !== 'save') return;
  if (mr.status.print_stats?.state === 'printing' || mr.status.print_stats?.state === 'paused') return toast('A print is running: save it when the printer is idle.', true);
  const old = await mr.read(SHAPER_FILE).then((r) => r?.text() ?? '').catch(() => '');
  const val = (k: string) => new RegExp(`^${k}\\s*[:=]\\s*(\\S+)`, 'm').exec(old)?.[1];
  const v: Record<string, string | undefined> = { type_x: val('shaper_type_x'), freq_x: val('shaper_freq_x'), type_y: val('shaper_type_y'), freq_y: val('shaper_freq_y') };
  v[`type_${axis}`] = name;
  v[`freq_${axis}`] = freq.toFixed(1);
  const body = [
    '# Written by RavenOS Realtime Analysis ("Use this"). Run the analysis again to change it.',
    `# ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    '[input_shaper]',
    ...(['x', 'y'] as const).flatMap((a) => (v[`type_${a}`] ? [`shaper_type_${a}: ${v[`type_${a}`]}`, `shaper_freq_${a}: ${v[`freq_${a}`]}`] : [])),
    '',
  ].join('\n');
  try {
    await mr.write(SHAPER_FILE, body);
    await mr.gcode('RESTART').catch(() => {});
    toast(`Saved: ${axis.toUpperCase()} = ${name} ${freq.toFixed(1)} Hz. Klipper is restarting.`);
  } catch (e) {
    toast((e as Error).message, true);
  }
}

/** IDEX "Use this" (Q642 = 1): SAVE_VARIABLE per tool mode, then _RAVEN_IDEX_SHAPER applies the mode in use. */
async function useIdexShaper(axis: 'x' | 'y', name: string, freq: number, carriage: number): Promise<void> {
  const modes = idexModes(axis, carriage).map((n) => IDEX_MODE_NAMES[n]).join(' and ');
  const ok = await modal(
    `Use ${name.toUpperCase()} ${freq.toFixed(1)} Hz on ${axis.toUpperCase()} for ${modes}?`,
    h('p', {}, 'It is saved in the RavenOS variables of this printer and used at once, no restart. Each toolhead pick loads its own shaper.'),
    [{ label: 'Cancel', value: 'no' }, { label: 'Save', value: 'save', kind: 'primary' }],
  );
  if (ok !== 'save') return;
  if (!(await mr.objects().catch(() => [] as string[])).includes('save_variables')) return toast('This printer has no [save_variables]: run the RavenOS Configurator save first.', true);
  await mr.gcode(idexShaperGcode(axis, carriage, name, freq)).then(
    () => toast(`Saved: ${axis.toUpperCase()} = ${name.toUpperCase()} ${freq.toFixed(1)} Hz for ${modes}.`),
    (e) => toast((e as Error).message, true),
  );
}

/** Q645: the picture of this recording, saved on the printer (config/Analysis/pictures/) and downloaded. */
async function picture(rec: Recording) {
  try {
    const { path, blob } = await savePicture(rec);
    download(blob, pictureName(rec));
    toast(`Picture saved on the printer: ${path}`);
  } catch (e) {
    toast((e as Error).message, true);
  }
}

function downloadCsv(rec: Recording) {
  const lines = ['sequence,time,accel_x,accel_y,accel_z'];
  rec.data.forEach((d, i) => d.forEach((s) => lines.push(`${rec.sequences[i]!.name},${s[0].toFixed(6)},${s[1].toFixed(3)},${s[2].toFixed(3)},${s[3].toFixed(3)}`)));
  const a = h('a', { href: URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })), download: rec.file.replace(/\.rec$/, '.csv') });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function del(rec: Recording, macroId: string, next?: string) {
  const ok = await modal('Delete this recording?', h('p', {}, `${rec.macroName} · ${fmtTime(rec.created)}`), [
    { label: 'Cancel', value: 'no' },
    { label: 'Delete', value: 'yes', kind: 'danger' },
  ]);
  if (ok !== 'yes') return;
  await deleteRecording(macroId, rec.file).catch((e) => toast((e as Error).message, true));
  location.hash = next ? `#run/${macroId}/${next}` : '#macros';
}
