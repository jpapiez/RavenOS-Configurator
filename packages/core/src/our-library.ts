// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * The printer picker's list: the printers of library/printers, plus printers we can't set up yet (shown with a
 * "not available yet" message). Every brand is equal (decision 17). A printer's own data only comes from the library;
 * here it gets its place in the list, its source label and its drawn shape.
 */
import { familyOf, type DrawKind, type Kinematics, type LibraryPrinter, type Source } from './library.js';

/** A printer of library/printers: where it stands in the list and how it's labelled. One that isn't here comes last, as Community. */
interface Listed {
  id: string;
  kind: DrawKind;
  src: Source;
}

/** A printer we can't set up yet. Once it's in the library, its line here becomes a Listed one. */
interface NotYet {
  b: string;
  m: string;
  k: string;
  kind: DrawKind;
  sizes: number[];
  drv: number;
  src: Source;
  info: string;
  /** Photo in packages/ui/src/assets/printers. */
  img?: string;
}

const LIST: (Listed | NotYet)[] = [
  { id: 'voron-v24', kind: 'cube', src: 'tested' },
  { b: 'Voron', m: 'Trident', k: 'CoreXY · 3 Z motors', kind: 'cube', sizes: [250, 300, 350], drv: 6, src: 'community', img: 'voron-trident.png', info: 'Fixed gantry; the bed rides on three Z lead screws (Z tilt).' },
  { b: 'Voron', m: 'V0.2', k: 'CoreXY · 120 mm cube', kind: 'cube', sizes: [120], drv: 4, src: 'community', img: 'voron-v01.png', info: 'Small, fast 120 mm printer. One Z motor.' },
  { b: 'Voron', m: 'Switchwire', k: 'CoreXZ · bed slinger', kind: 'cart', sizes: [250], drv: 4, src: 'community', img: 'voron-switchwire.png', info: 'CoreXZ: the X/Z motion is belt-driven, the bed slings in Y.' },
  { id: 'micron-plus', kind: 'cube', src: 'community' },
  { b: 'Voron', m: 'Legacy', k: 'CoreXY · fixed bed', kind: 'cube', sizes: [230], drv: 4, src: 'community', info: "Voron's fixed-bed design with a single Z lead screw." },
  { b: 'Creality', m: 'K1', k: 'CoreXY · enclosed', kind: 'cube', sizes: [220], drv: 5, src: 'locked', img: 'creality-k1.png', info: 'Compact enclosed CoreXY.' },
  { b: 'Creality', m: 'K1 Max', k: 'CoreXY · enclosed', kind: 'cube', sizes: [300], drv: 5, src: 'locked', img: 'creality-k1-max.png', info: 'Large enclosed CoreXY.' },
  { b: 'Creality', m: 'Ender-3 V3', k: 'CoreXZ · bed slinger', kind: 'cart', sizes: [220], drv: 4, src: 'locked', img: 'creality-ender-3-v3.png', info: 'CoreXZ bed slinger.' },
  { id: 'v-core-4-1', kind: 'cube', src: 'tested' },
  { id: 'v-core-4-1-hybrid', kind: 'cube', src: 'tested' },
  { id: 'v-core-4-1-idex', kind: 'idex', src: 'tested' },
  { id: 'v-core-4', kind: 'cube', src: 'tested' },
  { id: 'v-core-4-hybrid', kind: 'cube', src: 'tested' },
  { id: 'v-core-4-idex', kind: 'idex', src: 'tested' },
  { id: 'v-core-3', kind: 'cube', src: 'community' },
  { id: 'v-minion', kind: 'cart', src: 'community' },
  { b: 'Sovol', m: 'SV08', k: 'CoreXY · 4 Z motors', kind: 'cube', sizes: [350], drv: 7, src: 'locked', img: 'sovol-sv08.png', info: 'Enclosable CoreXY with four Z motors.' },
  { b: 'Sovol', m: 'SV07', k: 'Cartesian · bed slinger', kind: 'cart', sizes: [220], drv: 4, src: 'locked', img: 'sovol-sv07.png', info: 'Cartesian bed slinger.' },
  { b: 'VzBot', m: 'VzBot 235 AWD', k: 'CoreXY · all-wheel drive', kind: 'cube', sizes: [235], drv: 7, src: 'community', img: 'vzbot-235-awd.jpg', info: 'Speed-focused CoreXY with all-wheel drive (four A/B motors).' },
  { b: 'VzBot', m: 'VzBot 330 AWD', k: 'CoreXY · all-wheel drive', kind: 'cube', sizes: [330], drv: 8, src: 'community', img: 'vzbot-330-awd.jpg', info: 'Larger all-wheel-drive VzBot.' },
  { b: 'Qidi', m: 'Q1 Pro', k: 'CoreXY · heated chamber', kind: 'cube', sizes: [245], drv: 5, src: 'locked', img: 'qidi-q1-pro.png', info: 'Enclosed CoreXY with an actively heated chamber.' },
  { b: 'Qidi', m: 'X-Plus 3', k: 'CoreXY · heated chamber', kind: 'cube', sizes: [280], drv: 5, src: 'locked', img: 'qidi-x-plus-3.png', info: 'Enclosed CoreXY with an actively heated chamber.' },
  { b: 'Elegoo', m: 'Neptune 4 Pro', k: 'Cartesian · bed slinger', kind: 'cart', sizes: [225], drv: 4, src: 'locked', img: 'elegoo-neptune-4-pro.png', info: 'Cartesian bed slinger.' },
  { b: 'Elegoo', m: 'Neptune 4 Max', k: 'Cartesian · bed slinger', kind: 'cart', sizes: [420], drv: 4, src: 'locked', img: 'elegoo-neptune-4-max.png', info: 'Large Cartesian bed slinger.' },
  { id: 'prusa-mk3s', kind: 'cart', src: 'community' },
  { b: 'Anycubic', m: 'Kossel', k: 'Delta', kind: 'delta', sizes: [230], drv: 4, src: 'community', info: 'Delta: three towers move the effector.' },
];

const KIN: Record<string, Kinematics> = {
  CoreXY: 'corexy',
  Cartesian: 'cartesian',
  CoreXZ: 'corexz',
  Delta: 'delta',
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const notYet = (e: NotYet): LibraryPrinter => ({
  id: `lib-${slug(`${e.b} ${e.m}`)}`,
  name: e.m,
  brand: e.b,
  family: familyOf(e.m),
  description: e.info,
  kinematics: KIN[e.k.split(' · ')[0]!],
  sizes: e.sizes.map((n) => ({ id: String(n) })),
  drivers: e.drv,
  source: e.src,
  kindLine: e.k,
  draw: e.kind,
  img: e.img,
});

/** The library's printers and the ones we can't set up yet, in the list's order. */
export function allPrinters(library: LibraryPrinter[]): LibraryPrinter[] {
  const rest = new Map(library.map((p) => [p.id, p]));
  const out = LIST.flatMap((e) => {
    if ('m' in e) return [notYet(e)];
    const p = rest.get(e.id);
    rest.delete(e.id);
    return p ? [{ ...p, source: e.src, draw: e.kind }] : [];
  });
  return [...out, ...rest.values()];
}

/** Brands the user removed from the picker (2026-12-05). Kept in LIST, never shown. */
export const REMOVED_BRANDS = ['Creality', 'Sovol', 'Qidi', 'Elegoo', 'Anycubic'];

/** What the picker shows (user, 2026-12-05): every printer except the removed brands. */
export const shownPrinters = (library: LibraryPrinter[]): LibraryPrinter[] => allPrinters(library).filter((p) => !REMOVED_BRANDS.includes(p.brand));
