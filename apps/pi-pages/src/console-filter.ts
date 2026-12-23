// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q640 = 2 (user 2026-12-21): the VAOC page's many small moves (_RAVEN_VAOC_MOVE, one per focus or centring step) are
// hidden in Mainsail's console by one of Mainsail's own console filters (Settings → Console). Added once: a filter the
// user switched off or deleted stays that way (the flag in the ravenos namespace remembers it was added).

export const FILTER_ID = 'ravenos-vaoc-moves';
export const FILTER = { name: 'RavenOS VAOC moves', regex: '^_RAVEN_VAOC_MOVE ', bool: true };
const FLAG = 'mainsail_vaoc_filter_added';

export interface Db {
  dbGet<T>(namespace: string, key: string, fallback: T): Promise<T>;
  dbSet(namespace: string, key: string, value: unknown): Promise<unknown>;
}

/** true = the filter was added now; false = added before (or kept as the user left it) */
export async function ensureVaocConsoleFilter(db: Db): Promise<boolean> {
  if (await db.dbGet<boolean>('ravenos', FLAG, false)) return false;
  const filters = await db.dbGet<Record<string, unknown>>('mainsail', 'console.consolefilters', {});
  if (!(FILTER_ID in (filters ?? {}))) await db.dbSet('mainsail', `console.consolefilters.${FILTER_ID}`, FILTER);
  await db.dbSet('ravenos', FLAG, true);
  return true;
}
