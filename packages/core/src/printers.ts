// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Paired printers: what the app remembers about each Pi (PLAN A3).
// Stored by the shell (desktop: a JSON file in the app's data folder). Secrets
// such as a Moonraker API key are NOT kept here; the shell keeps them in the
// OS keychain under the printer's id.

export interface PairedPrinter {
  /** Stable id, e.g. "bench-pi5" or "bench-pi5-2". */
  id: string;
  /** Hostname as the Pi reports it. */
  name: string;
  /** Base URL that worked, e.g. "http://192.168.0.40". */
  address: string;
  piModel?: string;
  os?: string;
  /** ISO time of pairing and of the last successful connection. */
  pairedAt: string;
  lastSeen: string;
  /** True if a key is in the keychain for this printer. */
  hasKey?: boolean;
}

export interface PrinterFile {
  version: 1;
  printers: PairedPrinter[];
}

export const EMPTY_PRINTER_FILE: PrinterFile = { version: 1, printers: [] };

/** Read a stored file; anything broken gives an empty list rather than a crash. */
export function parsePrinterFile(raw: unknown): PrinterFile {
  if (!raw || typeof raw !== 'object' || (raw as PrinterFile).version !== 1 || !Array.isArray((raw as PrinterFile).printers))
    return { version: 1, printers: [] };
  const printers = (raw as PrinterFile).printers.filter(
    (p): p is PairedPrinter => !!p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.address === 'string',
  );
  return { version: 1, printers };
}

/**
 * Add or update a printer. The same Pi (same hostname) keeps its id even when its
 * address changed (DHCP); a different Pi with the same name gets "-2", "-3"….
 */
export function upsertPrinter(
  file: PrinterFile,
  p: { name: string; address: string; piModel?: string; os?: string; hasKey?: boolean },
  now: Date = new Date(),
): { file: PrinterFile; printer: PairedPrinter } {
  const iso = now.toISOString();
  const printers = file.printers.map((x) => ({ ...x }));
  const name = p.name.trim().toLowerCase();
  // Same Pi = same hostname and same Pi model (or the model is unknown on one side).
  const existing = printers.find((x) => x.name === name && (!x.piModel || !p.piModel || x.piModel === p.piModel));
  if (existing) {
    Object.assign(existing, { address: p.address, lastSeen: iso }, p.piModel ? { piModel: p.piModel } : {}, p.os ? { os: p.os } : {}, p.hasKey !== undefined ? { hasKey: p.hasKey } : {});
    return { file: { version: 1, printers }, printer: existing };
  }
  const base = slug(name) || 'printer';
  let id = base;
  for (let i = 2; printers.some((x) => x.id === id); i++) id = `${base}-${i}`;
  const printer: PairedPrinter = { id, name, address: p.address, piModel: p.piModel, os: p.os, pairedAt: iso, lastSeen: iso, hasKey: p.hasKey };
  printers.push(printer);
  return { file: { version: 1, printers }, printer };
}

export function removePrinter(file: PrinterFile, id: string): PrinterFile {
  return { version: 1, printers: file.printers.filter((x) => x.id !== id) };
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
}
