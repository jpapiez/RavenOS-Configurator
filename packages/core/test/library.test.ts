// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { bedLabel, brandsOf, familiesOf, familyOf, printersFromDefs, printerDetail, searchLibrary } from '../src/library.js';
import { PRINTERS as LIB } from './library.js';
import { allPrinters, shownPrinters } from '../src/our-library.js';

describe('step 7 printer library (our library)', () => {
  it('reads all 19 printers', () => {
    expect(LIB).toHaveLength(19);
    const idex = LIB.find((p) => p.id === 'v-core-4-1-idex')!;
    expect(idex).toMatchObject({ brand: 'Rat Rig', family: 'V-Core 4.1', kinematics: 'hybrid-corexy-idex', drivers: 9 });
    expect(idex.sizes.map((s) => s.id)).toEqual(['300', '400', '500']);
  });

  it('skips broken entries', () => {
    expect(printersFromDefs([{ id: 1 }, null, { id: 'x', name: 'X' }]).map((p) => p.id)).toEqual(['x']);
    // Q583: the maker's wiring guide, https only.
    const guide = (wiringGuideLink: string) => printersFromDefs([{ id: 'x', name: 'X', wiringGuideLink }])[0]?.wiringGuide;
    expect(guide('https://wiki.ratrig.com/x')).toBe('https://wiki.ratrig.com/x');
    expect(guide('javascript:alert(1)')).toBeUndefined();
    expect(printersFromDefs('nope')).toEqual([]);
  });

  it('brands: most printers first', () => {
    expect(brandsOf(LIB).map((b) => [b.name, b.count])).toEqual([['Voron', 3], ['Rat Rig', 13], ['Prusa', 2], ['PrintersForAnts', 1]]);
  });

  it('model lines', () => {
    expect(familyOf('V-Core 4.1 Hybrid')).toBe('V-Core 4.1');
    expect(familyOf('V-Chonk 3Z (BETA)')).toBe('V-Chonk');
    const f = familiesOf(LIB, 'Rat Rig');
    expect(f.find((x) => x.family === 'V-Core 4.1')!.printers.map((p) => p.name)).toEqual(['V-Core 4.1', 'V-Core 4.1 Hybrid', 'V-Core 4.1 IDEX']);
  });

  it('search finds brands and models', () => {
    expect(searchLibrary(LIB, 'vor').brands.map((b) => b.name)).toEqual(['Voron']);
    expect(searchLibrary(LIB, '2.4').printers.map((p) => p.id)).toEqual(['voron-v24']);
    expect(searchLibrary(LIB, 'v-core 4.1 idex').printers.map((p) => p.id)).toEqual(['v-core-4-1-idex']);
    expect(searchLibrary(LIB, 'micron').printers.map((p) => p.id)).toEqual(['micron-plus']);
    expect(searchLibrary(LIB, '').brands).toHaveLength(4);
  });

  it('detail line', () => {
    expect(printerDetail(LIB.find((p) => p.id === 'v-core-4-1-idex')!)).toBe('IDEX · bed 300 / 400 / 500 mm · 9 drivers');
    expect(bedLabel(LIB.find((p) => p.id === 'prusa-mini')!)).toBe('bed 180 × 180 mm');
  });
});

describe('the picker list: our library + printers we can’t set up yet', () => {
  const ALL = allPrinters(LIB);

  it('keeps every brand of the agreed mock-up, in its order', () => {
    expect(brandsOf(ALL).map((b) => b.name)).toEqual(['Voron', 'Creality', 'Rat Rig', 'Sovol', 'VzBot', 'Qidi', 'Elegoo', 'Prusa', 'Anycubic', 'PrintersForAnts']);
  });

  it('a library printer: its own data, our label; no doubles', () => {
    const v24 = ALL.filter((p) => p.id === 'voron-v24');
    expect(v24).toHaveLength(1);
    expect(v24[0]).toMatchObject({ name: 'V2.4', inLibrary: true, source: 'tested' });
    expect(ALL.find((p) => p.id === 'v-core-4-1-idex')).toMatchObject({ drivers: 9, source: 'tested', draw: 'idex' });
    expect(ALL.find((p) => p.id === 'v-chonk')).toMatchObject({ source: 'community', inLibrary: true });
    expect(ALL.find((p) => p.id === 'micron-plus')).toMatchObject({ brand: 'PrintersForAnts', drivers: 7, source: 'community', draw: 'cube', inLibrary: true });
    expect(ALL.find((p) => p.id === 'voron-trident')).toMatchObject({ brand: 'Voron', drivers: 6, source: 'community', draw: 'cube', inLibrary: true });
    expect(ALL.filter((p) => p.brand === 'Voron' && p.name === 'Trident')).toHaveLength(1);
    expect(ALL).toHaveLength(19 + 15);
    expect(ALL.filter((p) => p.inLibrary)).toHaveLength(19);
  });

  it('printers we can’t set up yet: community or locked, drawn', () => {
    const vz = ALL.find((p) => p.name === 'VzBot 330 AWD')!;
    expect(vz).toMatchObject({ brand: 'VzBot', source: 'community', draw: 'cube' });
    expect(vz.inLibrary).toBeUndefined();
    expect(printerDetail(vz)).toBe('CoreXY · all-wheel drive · bed 330 mm · 8 drivers');
    expect(ALL.find((p) => p.name === 'K1')!.source).toBe('locked');
    expect(searchLibrary(ALL, 'k1').printers.map((p) => p.name)).toEqual(['K1', 'K1 Max']);
  });

  it('the picker hides only the removed brands; VzBot stays', () => {
    const shown = shownPrinters(LIB);
    expect(brandsOf(shown).map((b) => b.name)).toEqual(['Voron', 'Rat Rig', 'VzBot', 'Prusa', 'PrintersForAnts']);
    expect(shown.filter((p) => p.brand === 'VzBot')).toHaveLength(2);
    expect(shown).toHaveLength(ALL.length - 10);
  });
});
