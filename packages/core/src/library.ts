// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { validZDrives } from './z-drive.js';
import type { ZDrive } from './library-parts.js';
/**
 * Step 9 · Printer: the printer library (library/printers) as our screens use it.
 */

export type Kinematics = 'cartesian' | 'corexy' | 'hybrid-corexy' | 'hybrid-corexy-idex' | 'corexz' | 'delta';

/** Where an entry comes from (mock-up legend): a label; only "locked" can't be picked. */
export type Source = 'manufacturer' | 'tested' | 'community' | 'locked';

/** Shape of the drawn stand-in picture when there's no photo. */
export type DrawKind = 'cube' | 'cart' | 'idex' | 'delta';

export interface PrinterSize {
  /** The size's key, e.g. "300". */
  id: string;
  x?: number;
  y?: number;
  z?: number;
}

export interface LibraryPrinter {
  id: string;
  name: string;
  brand: string;
  /** Model line inside a brand, e.g. "V-Core 4.1" for the 4.1, 4.1 Hybrid and 4.1 IDEX. */
  family: string;
  description: string;
  kinematics?: Kinematics;
  sizes: PrinterSize[];
  drivers: number;
  /** Where the entry comes from (mock-up legend). */
  source: Source;
  releaseDate?: string;
  /** The maker's wiring guide for this printer (Q583; https only). */
  wiringGuide?: string;
  /** It's in library/printers (its folder is `id`), so it can be set up. Missing = "not available yet". */
  inLibrary?: boolean;
  /** Short kinematics line from the mock-up, e.g. "CoreXY · quad gantry level". */
  kindLine?: string;
  draw?: DrawKind;
  /** Photo in the app itself, for a printer that isn't in the library yet. */
  img?: string;
  /** The maker's Z-drive options the app can write (Hardware: per build size, zDrivesFor). */
  zDrives?: ZDrive[];
}

export interface Brand {
  name: string;
  count: number;
  kinematics: string[];
}

export const KINEMATICS_LABEL: Record<Kinematics, string> = {
  cartesian: 'Cartesian',
  corexy: 'CoreXY',
  'hybrid-corexy': 'Hybrid CoreXY',
  'hybrid-corexy-idex': 'IDEX',
  corexz: 'CoreXZ',
  delta: 'Delta',
};

/** The mock-up's source labels and their tooltips (mockups/app.html, SRC). */
export const SOURCE_LABEL: Record<Source, [string, string]> = {
  manufacturer: ['Manufacturer', 'Kept up to date by the manufacturer.'],
  tested: ['Tested by Raven 3D Tech', 'Built and printed with on our own printers.'],
  community: ['Community', 'Added by the community. Works the same; just not tested by us.'],
  locked: [
    'Locked firmware · untested',
    "Ships with the maker's own modified, locked-down Klipper. Nobody has tested this model with our tools yet, so it can't be picked. Owners can run the community test; once it passes, it becomes a normal Community entry.",
  ],
};

/** Brand order of the mock-up: most used first (library stats). Brands not in it follow by printer count. */
export const BRAND_ORDER = ['Voron', 'Creality', 'Rat Rig', 'Sovol', 'VzBot', 'Qidi', 'Elegoo', 'Prusa', 'Anycubic'];

/** Manufacturer names → the brand names we show. */
const BRAND_ALIAS: Record<string, string> = { 'Voron Design': 'Voron' };

/** Variant words that don't start a new model line. */
const VARIANT = /\s+(Hybrid|IDEX|3Z|\(BETA\))\b/gi;
export const familyOf = (name: string): string => name.replace(VARIANT, '').replace(/\s+\(BETA\)/i, '').trim() || name;

const KIN = new Set<string>(Object.keys(KINEMATICS_LABEL));

/** Printer definitions (library-data.ts) → the shape the screens use. Anything unusable is skipped. */
export function printersFromDefs(list: unknown): LibraryPrinter[] {
  if (!Array.isArray(list)) return [];
  const out: LibraryPrinter[] = [];
  for (const p of list as Record<string, unknown>[]) {
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string') continue;
    const sizesIn = (p.sizes && typeof p.sizes === 'object' ? p.sizes : {}) as Record<string, { x?: number; y?: number; z?: number } | number>;
    const sizes = Object.entries(sizesIn)
      .map(([id, v]) => ({ id, ...(typeof v === 'object' && v ? { x: v.x, y: v.y, z: v.z } : {}) }))
      .sort((a, b) => Number(a.id) - Number(b.id));
    out.push({
      id: p.id,
      name: p.name,
      brand: typeof p.manufacturer === 'string' && p.manufacturer ? BRAND_ALIAS[p.manufacturer] ?? p.manufacturer : 'Other',
      family: familyOf(p.name),
      description: typeof p.description === 'string' ? p.description : '',
      kinematics: typeof p.kinematics === 'string' && KIN.has(p.kinematics) ? (p.kinematics as Kinematics) : undefined,
      sizes,
      drivers: typeof p.driverCountRequired === 'number' ? p.driverCountRequired : 0,
      source: 'community',
      inLibrary: true,
      releaseDate: typeof p.releaseDate === 'string' ? p.releaseDate : undefined,
      ...(typeof p.wiringGuideLink === 'string' && /^https:\/\//.test(p.wiringGuideLink) ? { wiringGuide: p.wiringGuideLink } : {}),
      ...(Array.isArray(p.zDrives) && p.zDrives.length ? { zDrives: validZDrives(p.zDrives) } : {}),
    });
  }
  return out;
}

/** Brands with their printer count, most printers first (then A–Z). */
export function brandsOf(printers: LibraryPrinter[]): Brand[] {
  const m = new Map<string, Brand>();
  for (const p of printers) {
    const b = m.get(p.brand) ?? { name: p.brand, count: 0, kinematics: [] };
    b.count++;
    const k = p.kinematics ? KINEMATICS_LABEL[p.kinematics] : undefined;
    if (k && !b.kinematics.includes(k)) b.kinematics.push(k);
    m.set(p.brand, b);
  }
  const rank = (n: string) => (BRAND_ORDER.includes(n) ? BRAND_ORDER.indexOf(n) : BRAND_ORDER.length);
  return [...m.values()].sort((a, b) => rank(a.name) - rank(b.name) || b.count - a.count || a.name.localeCompare(b.name));
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Brands and printers matching the search box ("vor", "rat", "2.4", "v-core 4 idex"). */
export function searchLibrary(printers: LibraryPrinter[], query: string): { brands: Brand[]; printers: LibraryPrinter[] } {
  const q = norm(query);
  if (!q) return { brands: brandsOf(printers), printers: [] };
  const words = q.split(' ');
  const hit = (p: LibraryPrinter) => {
    const hay = norm(`${p.brand} ${p.name} ${p.kinematics ? KINEMATICS_LABEL[p.kinematics] : ''} ${p.kindLine ?? ''}`);
    return words.every((w) => hay.includes(w));
  };
  const found = printers.filter(hit);
  const brandHit = brandsOf(printers).filter((b) => norm(b.name).includes(q) || found.some((p) => p.brand === b.name));
  return { brands: brandHit, printers: found };
}

/** Inside a model line: standard, then Hybrid, then IDEX (the mock-up's order). */
const kinRank = (p: LibraryPrinter) => (p.kinematics === 'hybrid-corexy-idex' ? 2 : p.kinematics === 'hybrid-corexy' ? 1 : 0);

/** A brand's printers in model lines, newest line first (by release date, then name). */
export function familiesOf(printers: LibraryPrinter[], brand: string): { family: string; printers: LibraryPrinter[] }[] {
  const m = new Map<string, LibraryPrinter[]>();
  for (const p of printers.filter((x) => x.brand === brand)) m.set(p.family, [...(m.get(p.family) ?? []), p]);
  const newest = (list: LibraryPrinter[]) => list.map((p) => p.releaseDate ?? '').sort().at(-1) ?? '';
  return [...m.entries()]
    .map(([family, list]) => ({ family, printers: list.sort((a, b) => kinRank(a) - kinRank(b) || a.name.localeCompare(b.name)) }))
    .sort((a, b) => newest(b.printers).localeCompare(newest(a.printers)) || b.family.localeCompare(a.family, undefined, { numeric: true }));
}

/** "bed 300 / 400 / 500 mm" or "bed 180 × 180 mm". */
export function bedLabel(p: LibraryPrinter): string {
  if (p.sizes.length === 1) {
    const s = p.sizes[0]!;
    return s.x && s.y ? `bed ${s.x} × ${s.y} mm` : `bed ${s.id} mm`;
  }
  return `bed ${p.sizes.map((s) => s.id).join(' / ')} mm`;
}

/** The detail line under a printer's name. */
export function printerDetail(p: LibraryPrinter): string {
  return [p.kindLine ?? (p.kinematics ? KINEMATICS_LABEL[p.kinematics] : undefined), bedLabel(p), `${p.drivers} drivers`].filter(Boolean).join(' · ');
}
