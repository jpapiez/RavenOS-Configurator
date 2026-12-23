// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { ensureVaocConsoleFilter, FILTER, FILTER_ID, type Db } from './console-filter';

function fakeDb(start: Record<string, Record<string, unknown>> = {}) {
  const data: Record<string, Record<string, unknown>> = JSON.parse(JSON.stringify(start));
  const get = (ns: string, key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], data[ns]);
  const db: Db = {
    async dbGet<T>(ns: string, key: string, fallback: T) {
      const v = get(ns, key);
      return (v === undefined ? fallback : v) as T;
    },
    async dbSet(ns: string, key: string, value: unknown) {
      const parts = key.split('.');
      let o = (data[ns] ??= {});
      for (const p of parts.slice(0, -1)) o = (o[p] ??= {}) as Record<string, unknown>;
      o[parts.at(-1)!] = value;
    },
  };
  return { db, data };
}

describe('Mainsail console filter for VAOC moves (Q640 = 2)', () => {
  it('adds the filter once and remembers it', async () => {
    const { db, data } = fakeDb({ mainsail: { console: { height: 320 } } });
    expect(await ensureVaocConsoleFilter(db)).toBe(true);
    expect((data.mainsail!.console as Record<string, Record<string, unknown>>).consolefilters![FILTER_ID]).toEqual(FILTER);
    expect(data.mainsail!.console).toMatchObject({ height: 320 });
    expect(await ensureVaocConsoleFilter(db)).toBe(false);
  });
  it('the regex hides the page moves only', () => {
    const r = new RegExp(FILTER.regex);
    expect(r.test('_RAVEN_VAOC_MOVE Z=-3.8000 F=300')).toBe(true);
    expect(r.test('_RAVEN_VAOC_MOVE DX=0.500 F=600')).toBe(true);
    expect(r.test('RAVEN_VAOC_START')).toBe(false);
    expect(r.test('echo: VAOC: T1 offset saved')).toBe(false);
  });
  it('a filter the user switched off or deleted stays that way', async () => {
    const off = fakeDb({ ravenos: { mainsail_vaoc_filter_added: true }, mainsail: { console: { consolefilters: { [FILTER_ID]: { ...FILTER, bool: false } } } } });
    expect(await ensureVaocConsoleFilter(off.db)).toBe(false);
    expect((off.data.mainsail!.console as Record<string, Record<string, { bool: boolean }>>).consolefilters![FILTER_ID]!.bool).toBe(false);
    const gone = fakeDb({ ravenos: { mainsail_vaoc_filter_added: true } });
    expect(await ensureVaocConsoleFilter(gone.db)).toBe(false);
    expect(gone.data.mainsail).toBeUndefined();
  });
});
