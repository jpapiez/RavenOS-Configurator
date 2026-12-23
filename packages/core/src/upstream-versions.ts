// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q323 = 1 (2026-12-12): step 1's cards show the newest upstream versions, looked up on GitHub each
 * time the app starts (no internet: the last ones found). Typed-in numbers went stale (card said
 * v0.13.0 while Klipper was at v0.14.0). Our own pieces (RavenOS, Configurator) stay ours.
 */
import type { Manifest } from './manifest.js';

/** Card component name → public GitHub repo whose newest version tag it shows. */
export const UPSTREAM_REPOS: Record<string, string> = {
  'Klipper Mainline': 'Klipper3d/klipper',
  Moonraker: 'Arksine/moonraker',
};

/** Component name → version, e.g. { 'Klipper Mainline': 'v0.14.0' }. */
export type UpstreamVersions = Record<string, string>;

const RELEASE_TAG = /^v?(\d+(?:\.\d+)+)$/;

/** The newest plain release tag (v0.14.0, v2026.12.00); GitHub doesn't list tags in version order. */
export function newestTag(names: readonly string[]): string | undefined {
  let best: { name: string; parts: number[] } | undefined;
  for (const name of names) {
    const m = RELEASE_TAG.exec(name);
    if (!m) continue;
    const parts = m[1]!.split('.').map(Number);
    if (!best || compareParts(parts, best.parts) > 0) best = { name, parts };
  }
  return best?.name;
}

function compareParts(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The manifest with every upstream component's version replaced by the one found live. */
export function applyUpstreamVersions(m: Manifest, v: UpstreamVersions | null | undefined): Manifest {
  if (!v || !Object.keys(v).length) return m;
  return {
    ...m,
    os: m.os.map((e) => ({
      ...e,
      releases: e.releases.map((r) => (r.components ? { ...r, components: r.components.map((c) => (v[c.name] ? { ...c, version: v[c.name]! } : c)) } : r)),
    })),
  };
}
