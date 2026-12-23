// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q645/Q648: one PNG picture per recording, drawn from the saved recording with the same maths as the recording screen:
// the spectrum of every sequence, per X/Y sweep the shaper graph and the shaper table, and the belt result.
// Saved on the printer in config/Analysis/pictures/ (Mainsail opens it) and offered as a download.

import { mr } from './moonraker';
import { clip } from './chart';
import { spectrum, peaks, normalize, type Spectrum } from './dsp';
import { findBestShaper } from './shaper';
import { interp, beltStats } from './analysis-calc';
import { onT1, type Recording } from './store';

export const PICTURE_DIR = 'Analysis/pictures';
const W = 1600;
const PAD = 40;
const BG = '#0f1115';
const CARD = '#171a20';
const LINE = 'rgba(255,255,255,.08)';
const TEXT = '#e6e8ea';
const TEXT2 = '#9ba1a6';
const GREEN = '#72b41a';
const FONT = 'Inter, "Segoe UI", Roboto, sans-serif';

/** "Input shaper X/Y" + "2026-12-22T04-12-00-000Z.rec" → "2026-12-22T04-12-00-000Z-Input-shaper-X-Y.png" */
export const pictureName = (rec: Pick<Recording, 'macroName' | 'file'>) =>
  `${rec.file.replace(/\.rec$/, '')}-${rec.macroName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}.png`;

interface Series {
  vals: ArrayLike<number>;
  color: string;
  dash?: boolean;
  width?: number;
  right?: boolean;
}

const sci = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2 ? v.toExponential(1).replace('.0e', 'e') : String(+v.toFixed(2)));

function niceStep(max: number, n = 5): number {
  const raw = max / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
}

/** One graph in a card: frequency 0–200 Hz on X, power on the left, optional 0–1 response on the right. */
function plot(c: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, f: ArrayLike<number>, series: Series[], marks: [number, string][] = []) {
  const L = x + 80, R = x + w - (series.some((s) => s.right) ? 60 : 20), T = y + 20, B = y + hgt - 50;
  const left = series.filter((s) => !s.right);
  let ymax = 0;
  for (const s of left) for (let i = 0; i < s.vals.length; i++) ymax = Math.max(ymax, s.vals[i]!);
  const step = niceStep(ymax || 1);
  ymax = Math.ceil((ymax || 1) / step) * step;
  const X = (v: number) => L + (v / 200) * (R - L);
  const Y = (v: number, right?: boolean) => B - (right ? v : v / ymax) * (B - T);
  c.font = `14px ${FONT}`;
  c.lineWidth = 1;
  // grid + labels
  for (let v = 0; v <= 200; v += 25) {
    c.strokeStyle = LINE;
    c.beginPath(); c.moveTo(X(v), T); c.lineTo(X(v), B); c.stroke();
    c.fillStyle = TEXT2; c.textAlign = 'center'; c.fillText(String(v), X(v), B + 20);
  }
  for (let v = 0; v <= ymax + step / 2; v += step) {
    c.strokeStyle = LINE;
    c.beginPath(); c.moveTo(L, Y(v)); c.lineTo(R, Y(v)); c.stroke();
    c.fillStyle = TEXT2; c.textAlign = 'right'; c.fillText(sci(v), L - 8, Y(v) + 5);
  }
  if (series.some((s) => s.right))
    for (let v = 0; v <= 1.001; v += 0.2) { c.fillStyle = TEXT2; c.textAlign = 'left'; c.fillText(v.toFixed(1), R + 8, Y(v, true) + 5); }
  c.fillStyle = TEXT2; c.textAlign = 'center'; c.fillText('Frequency (Hz)', (L + R) / 2, B + 42);
  c.save(); c.translate(x + 18, (T + B) / 2); c.rotate(-Math.PI / 2); c.fillText('Power spectral density', 0, 0); c.restore();
  // lines
  c.save();
  c.beginPath(); c.rect(L, T - 2, R - L, B - T + 4); c.clip();
  for (const s of series) {
    c.strokeStyle = s.color; c.lineWidth = s.width ?? 2.2; c.setLineDash(s.dash ? [8, 6] : []);
    c.beginPath();
    for (let i = 0; i < f.length; i++) {
      const px = X(f[i]!), py = Y(s.vals[i]!, s.right);
      if (i) c.lineTo(px, py); else c.moveTo(px, py);
    }
    c.stroke();
  }
  c.restore();
  c.setLineDash([]);
  // peak marks
  c.font = `13px ${FONT}`;
  marks.forEach(([fr, label], k) => {
    c.strokeStyle = 'rgba(255,255,255,.25)'; c.setLineDash([3, 4]);
    c.beginPath(); c.moveTo(X(fr), T); c.lineTo(X(fr), B); c.stroke(); c.setLineDash([]);
    c.fillStyle = TEXT; c.textAlign = 'left'; c.fillText(label, X(fr) + 6, T + 16 + k * 18);
  });
}

function card(c: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, title: string, right = '') {
  c.fillStyle = CARD;
  c.beginPath(); c.roundRect(x, y, w, hgt, 12); c.fill();
  c.fillStyle = TEXT; c.font = `600 20px ${FONT}`; c.textAlign = 'left'; c.fillText(title, x + 20, y + 34);
  if (right) { c.fillStyle = TEXT2; c.font = `16px ${FONT}`; c.textAlign = 'right'; c.fillText(right, x + w - 20, y + 34); }
}

function legend(c: CanvasRenderingContext2D, x: number, y: number, items: [string, string, boolean?][]) {
  c.font = `14px ${FONT}`; c.textAlign = 'left';
  for (const [color, label, dash] of items) {
    c.strokeStyle = color; c.lineWidth = 3; c.setLineDash(dash ? [6, 4] : []);
    c.beginPath(); c.moveTo(x, y - 5); c.lineTo(x + 24, y - 5); c.stroke(); c.setLineDash([]);
    c.fillStyle = TEXT2; c.fillText(label, x + 32, y);
    x += 32 + c.measureText(label).width + 28;
  }
}

/** The picture of one recording as a PNG. `printer` goes in the title (e.g. the printer's host name). */
/** The printer's name (Moonraker printer.info), never its IP address: the picture gets shared. */
async function printerName(): Promise<string> {
  return mr.call<{ hostname: string }>('printer.info').then((i) => i.hostname, () => 'Printer');
}

export async function drawPicture(rec: Recording, printer?: string): Promise<Blob> {
  printer ??= await printerName();
  const specs = rec.data.map((d) => spectrum(d));
  const shown = rec.sequences.map((q, i) => ({ q, s: specs[i] })).filter((x): x is { q: typeof x.q; s: Spectrum } => !!x.s);
  const sweeps = shown.filter((x) => x.q.resonance && (x.q.axis === 'x' || x.q.axis === 'y'));
  const belts = shown.length === 2 && shown.every((x) => x.q.axis === '1,1' || x.q.axis === '1,-1') && shown[0]!.q.axis !== shown[1]!.q.axis;
  const GH = 460, SH = 560;
  const height = 120 + GH + PAD + (belts ? 150 + PAD : 0) + sweeps.length * (SH + PAD) + 30;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = height;
  const c = cv.getContext('2d')!;
  c.fillStyle = BG; c.fillRect(0, 0, W, height);

  // title
  c.textAlign = 'left';
  c.font = `700 34px ${FONT}`;
  c.fillStyle = GREEN; c.fillText('R', PAD, 58);
  const rw = c.measureText('R').width;
  c.fillStyle = '#ffffff'; c.fillText('aven', PAD + rw, 58);
  const aw = c.measureText('aven').width;
  c.fillStyle = GREEN; c.fillText('OS', PAD + rw + aw, 58);
  c.fillStyle = TEXT; c.font = `600 28px ${FONT}`; c.fillText(rec.macroName, PAD + 170, 58);
  const when = new Date(rec.created).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  c.fillStyle = TEXT2; c.font = `16px ${FONT}`;
  c.fillText(`${printer} · ${when} · ${[...new Set(rec.sequences.map((q) => q.sensor))].join(', ')}`, PAD + 170, 88);
  let y = 120;

  // spectrum of every sequence
  if (shown.length) {
    card(c, PAD, y, W - 2 * PAD, GH, shown.length > 1 ? 'Comparison' : 'Vibration spectrum', shown.map((x) => x.q.name).join(' vs '));
    const n = clip(shown[0]!.s.freqs);
    const f = shown[0]!.s.freqs.subarray(0, n);
    const marks = shown.map((x) => {
      const [pf] = peaks(x.s.freqs, x.s.sum, 0.25)[0] ?? [0];
      return [pf, `${x.q.name} ${pf.toFixed(0)} Hz`] as [number, string];
    });
    plot(c, PAD + 10, y + 50, W - 2 * PAD - 20, GH - 90, f, shown.map((x) => ({ vals: interp(x.s.freqs, x.s.sum, f), color: x.q.color })), marks);
    legend(c, PAD + 90, y + GH - 16, shown.map((x) => [x.q.color, x.q.name]));
    y += GH + PAD;
  }

  // belts
  if (belts) {
    const { alike, pairs, unpaired } = beltStats(shown[0]!.s, shown[1]!.s, shown[0]!.q.name, shown[1]!.q.name);
    const main = pairs[0];
    card(c, PAD, y, W - 2 * PAD, 150, 'Belt result');
    c.fillStyle = alike >= 85 ? GREEN : alike >= 70 ? '#f59e0b' : '#ef4444';
    c.font = `700 44px ${FONT}`; c.textAlign = 'left'; c.fillText(`${alike.toFixed(0)} % alike`, PAD + 20, y + 100);
    c.font = `16px ${FONT}`; c.fillStyle = TEXT;
    const kv: [string, string][] = [
      ['Peak pair', main ? `${main[0].toFixed(0)} / ${main[1].toFixed(0)} Hz` : '–'],
      ['Freq. delta', main ? `${Math.abs(main[0] - main[1]).toFixed(1)} Hz` : '–'],
      ['Ampl. delta', main ? `${((Math.abs(main[2] - main[3]) / Math.max(main[2], main[3])) * 100).toFixed(1)} %` : '–'],
      ['Unpaired peaks', unpaired.length ? `${unpaired.length} (${unpaired.join(', ')})` : '0'],
    ];
    kv.forEach(([k, v], i) => {
      const cx = PAD + 360 + (i % 2) * 560, cy = y + 76 + Math.floor(i / 2) * 30;
      c.fillStyle = TEXT2; c.fillText(k, cx, cy); c.fillStyle = TEXT; c.fillText(v, cx + 150, cy);
    });
    c.fillStyle = TEXT2;
    c.fillText(alike >= 85 ? 'Belts look even. An unpaired peak often means something loose on one side.' : 'The belts differ: check the belt tension and look for something loose on one side.', PAD + 360, y + 134);
    y += 150 + PAD;
  }

  // input shaper per X/Y sweep
  for (const { q, s } of sweeps) {
    const { all, best } = findBestShaper(s.freqs, s.sum);
    const n = clip(s.freqs);
    const f = s.freqs.subarray(0, n);
    const p = normalize(s.freqs, s.sum).subarray(0, n);
    const resp = interp(best.bins, best.vals, f);
    const after = p.map((v, i) => v * resp[i]!);
    const tool = onT1(q) ? 'T1 · ' : '';
    card(c, PAD, y, W - 2 * PAD, SH, `Input shaper · ${q.name}`, `${tool}recommended: ${best.name.toUpperCase()} ${best.freq.toFixed(1)} Hz`);
    const gw = 1000;
    plot(c, PAD + 10, y + 50, gw, SH - 90, f, [{ vals: p, color: q.color }, { vals: after, color: q.color, dash: true }, { vals: resp, color: TEXT2, width: 1.4, right: true }]);
    legend(c, PAD + 90, y + SH - 16, [[q.color, 'Measured'], [q.color, 'After the shaper', true], [TEXT2, 'Shaper response (right)']]);
    // table
    const tx = PAD + gw + 30, cols = [0, 118, 218, 296, 380];
    c.font = `600 15px ${FONT}`; c.fillStyle = TEXT2; c.textAlign = 'left';
    ['Shaper', 'Freq.', 'Vibr.', 'Smooth.', 'Max accel'].forEach((t, i) => c.fillText(t, tx + cols[i]!, y + 90));
    all.forEach((r, k) => {
      const ry = y + 130 + k * 44;
      if (r === best) { c.fillStyle = 'rgba(114,180,26,.15)'; c.fillRect(tx - 10, ry - 28, W - PAD - tx - 10, 40); }
      c.font = `${r === best ? '700 ' : ''}16px ${FONT}`; c.fillStyle = r === best ? GREEN : TEXT;
      [r.name.toUpperCase(), `${r.freq.toFixed(1)} Hz`, `${(r.vibrs * 100).toFixed(1)} %`, r.smoothing.toFixed(3), (Math.round(r.maxAccel / 100) * 100).toLocaleString()]
        .forEach((t, i) => c.fillText(t, tx + cols[i]!, ry));
    });
    y += SH + PAD;
  }

  c.fillStyle = TEXT2; c.font = `14px ${FONT}`; c.textAlign = 'right';
  c.fillText('Made with RavenOS · Raven 3D Tech', W - PAD, height - 18);
  return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be made'))), 'image/png'));
}

/** Draws the picture, saves it on the printer and returns its path there. */
export async function savePicture(rec: Recording): Promise<{ path: string; blob: Blob }> {
  const blob = await drawPicture(rec);
  const path = `${PICTURE_DIR}/${pictureName(rec)}`;
  await mr.write(path, blob);
  return { path, blob };
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
