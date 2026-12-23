// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * The image manifest (`images.json`), published with the releases (DESIGN §4).
 * It lists every OS the app can offer and each release of it.
 */
import { DEBIAN_SUITES, PI_MODELS, type DebianSuite, type PiModelId } from './pi-models.js';

export const MANIFEST_SCHEMA = 1;

export type Channel = 'stable' | 'beta';
export type OsSource = 'r3dtech';

/** Feature ids an image can switch on. */
export type FeatureId = 'ab' | 'idex' | 'configurator' | 'cloud-init' | 'pairing';

export interface Release {
  version: string;
  /** ISO date, e.g. 2026-12-03 */
  date: string;
  channel: Channel;
  url: string;
  /** Compressed download size in bytes. */
  size: number;
  /** SHA-256 of the download, lower-case hex. Missing only in preview data. */
  sha256?: string;
  /** Detached signature URL. Missing only in preview data and third-party images. */
  signatureUrl?: string;
  debian: DebianSuite;
  /** Pi models the image was built for. */
  pi: PiModelId[];
  features: FeatureId[];
  /** What gets built for this card (PROCESS.md step 1), at fixed versions. */
  components?: Component[];
}

/** One piece that step 5 builds onto the official Raspberry Pi OS. */
export interface Component {
  name: string;
  version: string;
}

export interface OsEntry {
  id: string;
  name: string;
  description: string;
  source: OsSource;
  recommended?: boolean;
  /** Logo file name, resolved by the UI. */
  logo?: string;
  /** Shown but can't be picked; the text is the reason the user sees. */
  disabled?: string;
  releases: Release[];
}

export interface Manifest {
  schema: number;
  generated: string;
  /** True for the built-in sample used until real releases exist. */
  preview?: boolean;
  os: OsEntry[];
}

const CHANNELS: Channel[] = ['stable', 'beta'];
const SOURCES: OsSource[] = ['r3dtech'];
const FEATURES: FeatureId[] = ['ab', 'idex', 'configurator', 'cloud-init', 'pairing'];
const PI_IDS = PI_MODELS.map((m) => m.id);

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

function fail(path: string, msg: string): never {
  throw new ManifestError(`images.json ${path}: ${msg}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(o: Record<string, unknown>, key: string, path: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v.length === 0) fail(`${path}.${key}`, 'must be a non-empty string');
  return v;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(path, `must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

function parseRelease(r: unknown, path: string, preview: boolean): Release {
  if (!isObj(r)) fail(path, 'must be an object');
  const url = str(r, 'url', path);
  if (!/^https:\/\//.test(url)) fail(`${path}.url`, 'must be an https:// URL');
  const size = r.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) fail(`${path}.size`, 'must be a positive number');
  const date = str(r, 'date', path);
  if (Number.isNaN(Date.parse(date))) fail(`${path}.date`, 'must be an ISO date');

  let sha256: string | undefined;
  if (r.sha256 !== undefined) {
    sha256 = str(r, 'sha256', path).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) fail(`${path}.sha256`, 'must be 64 hex characters');
  } else if (!preview) {
    // Safety rule 5: nothing is written without a checksum.
    fail(`${path}.sha256`, 'is required');
  }

  if (!Array.isArray(r.pi) || r.pi.length === 0) fail(`${path}.pi`, 'must list at least one Pi model');
  if (!Array.isArray(r.features)) fail(`${path}.features`, 'must be a list');
  let components: Component[] | undefined;
  if (r.components !== undefined) {
    if (!Array.isArray(r.components)) fail(`${path}.components`, 'must be a list');
    components = r.components.map((c, i) => {
      if (!isObj(c)) fail(`${path}.components[${i}]`, 'must be an object');
      return { name: str(c, 'name', `${path}.components[${i}]`), version: str(c, 'version', `${path}.components[${i}]`) };
    });
  }

  return {
    version: str(r, 'version', path),
    date,
    channel: oneOf(r.channel, CHANNELS, `${path}.channel`),
    url,
    size,
    sha256,
    signatureUrl: typeof r.signatureUrl === 'string' ? r.signatureUrl : undefined,
    debian: oneOf(r.debian, DEBIAN_SUITES, `${path}.debian`),
    pi: r.pi.map((p, i) => oneOf(p, PI_IDS, `${path}.pi[${i}]`)),
    features: r.features.map((f, i) => oneOf(f, FEATURES, `${path}.features[${i}]`)),
    components,
  };
}

/** Validate untrusted JSON (downloaded or read from disk) into a Manifest. */
export function parseManifest(data: unknown): Manifest {
  if (!isObj(data)) fail('', 'must be an object');
  if (data.schema !== MANIFEST_SCHEMA) fail('.schema', `unsupported version ${String(data.schema)} (app knows ${MANIFEST_SCHEMA})`);
  const preview = data.preview === true;
  if (!Array.isArray(data.os)) fail('.os', 'must be a list');

  const ids = new Set<string>();
  const os = data.os.map((e, i): OsEntry => {
    const path = `.os[${i}]`;
    if (!isObj(e)) fail(path, 'must be an object');
    const id = str(e, 'id', path);
    if (ids.has(id)) fail(`${path}.id`, `duplicate id "${id}"`);
    ids.add(id);
    if (!Array.isArray(e.releases)) fail(`${path}.releases`, 'must be a list');
    return {
      id,
      name: str(e, 'name', path),
      description: str(e, 'description', path),
      source: oneOf(e.source, SOURCES, `${path}.source`),
      recommended: e.recommended === true,
      logo: typeof e.logo === 'string' ? e.logo : undefined,
      disabled: typeof e.disabled === 'string' && e.disabled.length > 0 ? e.disabled : undefined,
      releases: e.releases.map((r, j) => parseRelease(r, `${path}.releases[${j}]`, preview)),
    };
  });

  return { schema: MANIFEST_SCHEMA, generated: str(data, 'generated', ''), preview, os };
}
