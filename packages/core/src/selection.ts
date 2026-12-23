// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 1 (OS selection): which images can run on the chosen Pi, and why not.
 * Rule 7: nothing is hidden. What can't be used is returned with a reason.
 */
import type { Channel, FeatureId, Manifest, OsEntry, Release } from './manifest.js';
import { AB_BUILT, AB_NOT_BUILT, SUITE_LABEL, getPiModel, suiteAge, type PiModel, type PiModelId } from './pi-models.js';

export const FEATURE_LABEL: Record<FeatureId, string> = {
  ab: 'A/B upgrades',
  idex: 'IDEX',
  configurator: 'RavenOS Configurator',
  'cloud-init': 'Settings from the app',
  pairing: 'Pairs with the app',
};

export interface FeatureState {
  id: FeatureId;
  label: string;
  available: boolean;
  reason?: string;
}

export interface OsChoice {
  entry: OsEntry;
  /** Release shown for the chosen channel; undefined if none exists. */
  release?: Release;
  /** True when Beta was asked for but the newest release is the stable one. */
  fellBackToStable: boolean;
  selectable: boolean;
  /** Why it can't be selected (shown on the card). */
  reason?: string;
  features: FeatureState[];
}

/** Compare dotted versions like 0.10.2 vs 0.9.1; pre-release tags sort before the plain version. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core = '', pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** Newest release for a channel. Beta sees beta and stable releases; Stable sees only stable. */
export function pickRelease(entry: OsEntry, channel: Channel): { release?: Release; fellBackToStable: boolean } {
  const pool = entry.releases.filter((r) => channel === 'beta' || r.channel === 'stable');
  const release = [...pool].sort((a, b) => compareVersions(b.version, a.version))[0];
  return { release, fellBackToStable: channel === 'beta' && release?.channel === 'stable' };
}

function blockReason(entry: OsEntry, release: Release, pi: PiModel): string | undefined {
  if (entry.disabled) return entry.disabled;
  // The Debian reason first: it explains *why* better than "not built for".
  if (suiteAge(release.debian) < suiteAge(pi.oldestSuite)) {
    return `Not on ${pi.label}: ${entry.name} is built on Debian ${SUITE_LABEL[release.debian]}, which can't boot a ${pi.label}.`;
  }
  if (!release.pi.includes(pi.id)) {
    return `Not on ${pi.label}: this image isn't built for it.`;
  }
  return undefined;
}

function featureStates(release: Release, pi: PiModel): FeatureState[] {
  return release.features.map((id) => {
    if (id === 'ab' && !pi.tryboot) {
      return { id, label: FEATURE_LABEL[id], available: false, reason: `The ${pi.label} has no tryboot, so A/B upgrades aren't possible.` };
    }
    if (id === 'ab' && !AB_BUILT) return { id, label: FEATURE_LABEL[id], available: false, reason: AB_NOT_BUILT };
    return { id, label: FEATURE_LABEL[id], available: true };
  });
}

/** Every OS in the manifest, evaluated for one Pi model and channel, in manifest order. */
export function evaluateChoices(manifest: Manifest, piId: PiModelId, channel: Channel): OsChoice[] {
  const pi = getPiModel(piId);
  return manifest.os.map((entry) => {
    const { release, fellBackToStable } = pickRelease(entry, channel);
    if (!release) {
      return {
        entry,
        fellBackToStable,
        selectable: false,
        reason: channel === 'stable' ? 'No stable release yet. Switch the channel to Beta to see test builds.' : 'No release yet.',
        features: [],
      };
    }
    const reason = blockReason(entry, release, pi);
    return { entry, release, fellBackToStable, selectable: !reason, reason, features: featureStates(release, pi) };
  });
}

/** The OS to pre-select: the recommended one if it can run, else the first that can. */
export function defaultChoice(choices: OsChoice[]): OsChoice | undefined {
  return choices.find((c) => c.selectable && c.entry.recommended) ?? choices.find((c) => c.selectable);
}

// ---- "Your own image" ------------------------------------------------------

export const CUSTOM_IMAGE_EXTENSIONS = ['.img', '.img.xz', '.zip'] as const;

export interface CustomImageCheck {
  ok: boolean;
  reason?: string;
  /** Always shown: the app can't know what a foreign image supports. */
  notes: string[];
}

export function checkCustomImage(fileName: string, sizeBytes: number): CustomImageCheck {
  const lower = fileName.toLowerCase();
  const notes = [
    "The app can't check which Pi this image runs on.",
    'Your settings (Wi-Fi, name, key) only apply if the image reads cloud-init.',
    'A/B upgrades are only for RavenOS.',
  ];
  if (!CUSTOM_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: false, reason: `Not an image file. Use ${CUSTOM_IMAGE_EXTENSIONS.join(', ')}.`, notes };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes < 1024 * 1024) {
    return { ok: false, reason: 'The file is empty or too small to be a Pi image.', notes };
  }
  return { ok: true, notes };
}

export function formatSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}
