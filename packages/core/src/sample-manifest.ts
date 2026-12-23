// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * PREVIEW DATA. Each entry is what step 5 builds onto the official Raspberry Pi
 * OS (PROCESS.md; no prebuilt image, DESIGN decision 56). The versions are
 * examples until the first tested version set is published; `preview: true`
 * makes the UI say so.
 */
import type { Manifest } from './manifest.js';

const ALL_PI = ['pi3', 'pi4', 'pi5', 'cm4', 'cm5'] as const;
const R3D_FEATURES = ['configurator', 'cloud-init', 'pairing', 'ab'] as const;
const GB = 1e9;
// Example versions until the first tested version set is published.
// The web interface (Mainsail) is shown in step 3, so it isn't part of a card.
const MOON_MAIN = [{ name: 'Moonraker', version: 'v0.9.3' }];
// RavenOS (design v4): Klipper Mainline + updated macros/IDEX/VAOC in the RavenOS folder; the configurator is the desktop app.
const R3D_PARTS = [
  { name: 'Klipper Mainline', version: 'v0.13.0' },
  { name: 'RavenOS macros + IDEX', version: '0.1.0' },
  ...MOON_MAIN,
];
const R3D_PARTS_BETA = R3D_PARTS.map((c) => (c.name === 'RavenOS macros + IDEX' ? { ...c, version: '0.2.0-beta.1' } : c));

export const SAMPLE_MANIFEST: Manifest = {
  schema: 1,
  generated: '2026-12-04T00:00:00Z',
  preview: true,
  os: [
    {
      id: 'r3dtechos',
      name: 'RavenOS',
      description: 'The complete system for your printer: Klipper Mainline with our macros, IDEX and VAOC. Set up a new printer, or change one that already runs RavenOS.',
      source: 'r3dtech',
      logo: 'r3dtechos',
      releases: [
        { version: '0.1.0', date: '2026-12-03', channel: 'stable', url: 'https://example.invalid/r3dtechos-0.1.0.img.xz', size: 1.1 * GB, debian: 'trixie', pi: [...ALL_PI], features: [...R3D_FEATURES, 'idex'], components: R3D_PARTS },
        { version: '0.2.0-beta.1', date: '2026-12-04', channel: 'beta', url: 'https://example.invalid/r3dtechos-0.2.0-beta.1.img.xz', size: 1.1 * GB, debian: 'trixie', pi: [...ALL_PI], features: [...R3D_FEATURES, 'idex'], components: R3D_PARTS_BETA },
      ],
    },
  ],
};
