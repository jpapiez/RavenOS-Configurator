// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// uPlot (MIT, bundled: no licence key, no expiry, works offline) with our dark look.

import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface Line {
  label: string;
  color: string;
  dash?: boolean;
  width?: number;
  /** draw on the right-hand 0–1 axis (shaper response) */
  right?: boolean;
}

const axisStyle = {
  stroke: '#9ba1a6',
  grid: { stroke: 'rgba(255,255,255,.06)', width: 1 },
  ticks: { stroke: 'rgba(255,255,255,.08)', width: 1 },
  font: '11px Inter, "Segoe UI", Roboto, sans-serif',
  labelFont: '11px Inter, "Segoe UI", Roboto, sans-serif',
};

const sci = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2 ? v.toExponential(1).replace('.0e', 'e') : String(+v.toFixed(2)));

export class Chart {
  plot: uPlot;
  private ro: ResizeObserver;
  constructor(
    private box: HTMLElement,
    lines: Line[],
    opts: { xLabel: string; yLabel: string; xRange?: [number, number]; height?: number; marks?: () => [number, string][] } ,
  ) {
    const height = opts.height ?? 240;
    const hasRight = lines.some((l) => l.right);
    this.plot = new uPlot(
      {
        width: Math.max(300, box.clientWidth),
        height,
        legend: { show: false },
        cursor: { drag: { x: true, y: false }, points: { size: 6 } },
        scales: {
          x: { time: false, ...(opts.xRange ? { range: opts.xRange } : {}) },
          y: { range: (_u, _min, max) => [0, max > 0 ? max * 1.08 : 1] },
          r: { range: [0, 1.05] },
        },
        axes: [
          { ...axisStyle, label: opts.xLabel },
          { ...axisStyle, label: opts.yLabel, size: 56, values: (_u, vals) => vals.map(sci) },
          ...(hasRight ? [{ ...axisStyle, scale: 'r', side: 1, label: 'Shaper response', size: 50, grid: { show: false } }] : []),
        ],
        series: [
          {},
          ...lines.map((l) => ({
            label: l.label,
            stroke: l.color,
            width: l.width ?? 2,
            dash: l.dash ? [6, 5] : undefined,
            scale: l.right ? 'r' : 'y',
            points: { show: false },
          })),
        ],
        hooks: opts.marks
          ? {
              draw: [
                (u: uPlot) => {
                  const ctx = u.ctx;
                  const dpr = devicePixelRatio;
                  ctx.save();
                  ctx.font = `${11 * dpr}px Inter, sans-serif`;
                  ctx.fillStyle = '#72b41a';
                  ctx.strokeStyle = '#72b41a';
                  ctx.setLineDash([3 * dpr, 4 * dpr]);
                  opts.marks!().forEach(([f, t], k) => {
                    const x = u.valToPos(f, 'x', true);
                    ctx.beginPath();
                    ctx.moveTo(x, u.bbox.top);
                    ctx.lineTo(x, u.bbox.top + u.bbox.height);
                    ctx.stroke();
                    ctx.fillText(t, x + 5 * dpr, u.bbox.top + (14 + k * 15) * dpr);
                  });
                  ctx.restore();
                },
              ],
            }
          : {},
      },
      [[], ...lines.map(() => [])] as unknown as uPlot.AlignedData,
      box,
    );
    this.ro = new ResizeObserver(() => this.plot.setSize({ width: Math.max(300, box.clientWidth), height }));
    this.ro.observe(box);
  }
  set(x: ArrayLike<number>, ys: ArrayLike<number>[]) {
    this.plot.setData([x, ...ys] as unknown as uPlot.AlignedData);
  }
  show(i: number, on: boolean) {
    this.plot.setSeries(i + 1, { show: on });
  }
  destroy() {
    this.ro.disconnect();
    this.plot.destroy();
  }
}

/** Cuts a spectrum to 0–200 Hz for display. */
export function clip(freqs: Float64Array, max = 200): number {
  let n = 0;
  while (n < freqs.length && freqs[n]! <= max) n++;
  return n;
}

export const legend = (items: [string, string][]) => {
  const d = document.createElement('div');
  d.className = 'legend';
  d.innerHTML = items.map(([c, l]) => `<span><i style="background:${c}"></i>${l}</span>`).join('');
  return d;
};
