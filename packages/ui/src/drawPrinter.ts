// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import type { DrawKind } from '@r3dtech/core';

/**
 * A printer without a photo, drawn from its definition (kinematics + size), as in the mock-up
 * (`mockups/app.html`, bp()): a community entry looks finished on day one. Returns SVG markup.
 */
export function drawPrinter(kind: DrawKind, size: number, dims = true): string {
  const k = Math.max(0.6, Math.min(1, 0.6 + ((size - 120) / (500 - 120)) * 0.4));
  const a = 70 * k;
  const h = 72 * k;
  const cx = 100;
  const cy = 146 - a * (kind === 'delta' ? 0.75 : kind === 'cart' ? 1.1 : 1);
  const bb = [1e9, 1e9, -1e9, -1e9];
  type V = [number, number, number];
  const P = (x: number, y: number, z: number): [string, string] => {
    const X = cx + (x - y) * 0.866;
    const Y = cy + (x + y) * 0.5 - z;
    bb[0] = Math.min(bb[0]!, X);
    bb[1] = Math.min(bb[1]!, Y);
    bb[2] = Math.max(bb[2]!, X);
    bb[3] = Math.max(bb[3]!, Y);
    return [X.toFixed(1), Y.toFixed(1)];
  };
  const L = (p: V, q: V, c = '') => {
    const [x1, y1] = P(...p);
    const [x2, y2] = P(...q);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${c}/>`;
  };
  const poly = (pts: V[], c: string) => `<polygon points="${pts.map((p) => P(...p).join(',')).join(' ')}" ${c}/>`;
  const S = 'stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round"';
  const F = 'stroke="var(--accent)" stroke-opacity=".28" stroke-dasharray="3 3" stroke-width="1.1"';
  const bed = (z: number) => poly([[5, 5, z], [a - 5, 5, z], [a - 5, a - 5, z], [5, a - 5, z]], 'fill="rgba(114,180,26,.16)" stroke="var(--accent)" stroke-opacity=".7" stroke-width="1.1"');
  const car = (x: number, y: number, z: number, c = 'var(--accent)') => poly([[x - 4, y - 3, z], [x + 4, y - 3, z], [x + 4, y + 3, z], [x - 4, y + 3, z]], `fill="${c}" stroke="${c}"`);
  let g = '';
  if (kind === 'cube' || kind === 'idex') {
    const o: V = [0, 0, 0];
    g += L(o, [a, 0, 0], F) + L(o, [0, a, 0], F) + L(o, [0, 0, h], F);
    const edges: [V, V][] = [
      [[a, 0, 0], [a, a, 0]], [[0, a, 0], [a, a, 0]], [[a, 0, 0], [a, 0, h]], [[0, a, 0], [0, a, h]], [[a, a, 0], [a, a, h]],
      [[0, 0, h], [a, 0, h]], [[0, 0, h], [0, a, h]], [[a, 0, h], [a, a, h]], [[0, a, h], [a, a, h]],
    ];
    edges.forEach(([p, q]) => (g += L(p, q, S)));
    g += bed(h * 0.36);
    const gy = a * 0.52;
    const gz = h * 0.9;
    g += L([2, gy, gz], [a - 2, gy, gz], 'stroke="#fff" stroke-opacity=".85" stroke-width="2"');
    g += kind === 'idex' ? car(a * 0.28, gy, gz) + car(a * 0.72, gy, gz, '#38bdf8') : car(a * 0.5, gy, gz);
  } else if (kind === 'cart') {
    const d = a * 1.15;
    g += poly([[0, 0, 0], [a, 0, 0], [a, d, 0], [0, d, 0]], 'fill="rgba(255,255,255,.03)" ' + S);
    g += poly([[6, d * 0.28, 6], [a - 6, d * 0.28, 6], [a - 6, d * 0.72, 6], [6, d * 0.72, 6]], 'fill="rgba(114,180,26,.16)" stroke="var(--accent)" stroke-opacity=".7" stroke-width="1.1"');
    const y = d * 0.5;
    g += L([0, y, 0], [0, y, h], S) + L([a, y, 0], [a, y, h], S) + L([0, y, h], [a, y, h], S);
    g += L([0, y, h * 0.5], [a, y, h * 0.5], 'stroke="#fff" stroke-opacity=".85" stroke-width="2"') + car(a * 0.45, y, h * 0.5);
  } else {
    const r = a * 0.55;
    const c0 = a * 0.5;
    const T = [0, 1, 2].map((i) => {
      const t = 1.25 * Math.PI + (i * 2 * Math.PI) / 3;
      return [c0 + r * Math.cos(t), c0 + r * Math.sin(t)] as [number, number];
    });
    const H = h * 1.2;
    g += poly(T.map((t) => [t[0], t[1], 0]), 'fill="rgba(114,180,26,.10)" ' + S) + poly(T.map((t) => [t[0], t[1], H]), 'fill="none" ' + S);
    T.forEach((t) => (g += L([t[0], t[1], 0], [t[0], t[1], H], S)));
    const ez = H * 0.42;
    T.forEach((t) => (g += L([t[0], t[1], ez + 22], [c0, c0, ez], 'stroke="#fff" stroke-opacity=".75" stroke-width="1.2"')));
    g += car(c0, c0, ez);
  }
  if (dims) {
    const off = kind === 'cart' ? a * 1.15 + 9 : kind === 'delta' ? a + 6 : a + 9;
    const p1 = P(0, off, 0);
    const p2 = P(a, off, 0);
    const m = P(a / 2, off + 6, 0);
    g += `<g stroke="var(--text-2)" stroke-width="1"><line x1="${p1[0]}" y1="${p1[1]}" x2="${p2[0]}" y2="${p2[1]}"/></g>`;
    [0, a].forEach((x) => {
      const t1 = P(x, off - 3, 0);
      const t2 = P(x, off + 3, 0);
      g += `<line x1="${t1[0]}" y1="${t1[1]}" x2="${t2[0]}" y2="${t2[1]}" stroke="var(--text-2)" stroke-width="1"/>`;
    });
    g += `<text x="${m[0]}" y="${m[1]}" transform="rotate(30 ${m[0]} ${m[1]})" text-anchor="middle" font-size="10" font-weight="700" fill="var(--text)" font-family="Inter,sans-serif">${size} mm</text>`;
  }
  const vb = dims ? '0 0 200 160' : `${(bb[0]! - 4).toFixed(0)} ${(bb[1]! - 4).toFixed(0)} ${(bb[2]! - bb[0]! + 8).toFixed(0)} ${(bb[3]! - bb[1]! + 8).toFixed(0)}`;
  return `<svg viewBox="${vb}" aria-hidden="true">${g}</svg>`;
}
