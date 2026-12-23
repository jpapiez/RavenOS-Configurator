// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7 · Hardware configuration (DESIGN §2 step 7, "In the app today").
 * The configurator runs on the Pi; the app only notices when a configuration was saved,
 * by comparing the config files' dates (the Pi's own clock, so no clock skew).
 */
import type { MoonrakerClient } from './moonraker.js';
import { softwareFolders } from './done.js';

/** config-relative path → modified time (Pi seconds). */
export type ConfigSnapshot = Record<string, number>;

const CONFIG_FILE = /\.(cfg|conf)$/i;

/** Config files only, without installed software folders (RatOS/ …). */
export function configSnapshot(files: { path: string; modified: number }[], software: string[]): ConfigSnapshot {
  const out: ConfigSnapshot = {};
  for (const f of files) {
    if (!CONFIG_FILE.test(f.path) || software.includes(f.path.split('/')[0]!)) continue;
    out[f.path] = f.modified;
  }
  return out;
}

/** Files that are new or newer in `after`; printer.cfg first, then A–Z. */
export function configChanges(before: ConfigSnapshot, after: ConfigSnapshot): string[] {
  const changed = Object.keys(after).filter((p) => before[p] === undefined || after[p]! > before[p]!);
  return changed.sort((a, b) => (a === 'printer.cfg' ? -1 : b === 'printer.cfg' ? 1 : a.localeCompare(b)));
}

/** A configuration counts as saved once printer.cfg is new or changed. */
export function configSaved(changes: string[]): boolean {
  return changes.includes('printer.cfg');
}

/** "printer.cfg + 3 more" */
export function changesLabel(changes: string[]): string {
  if (!changes.length) return '';
  return changes.length === 1 ? changes[0]! : `${changes[0]} + ${changes.length - 1} more`;
}

export async function readConfigSnapshot(mr: MoonrakerClient): Promise<ConfigSnapshot> {
  const software = softwareFolders(await mr.serverConfig().catch(() => undefined));
  return configSnapshot(await mr.listFiles('config'), software);
}

/** Where the configurator lives on a Pi (Mainsail's nginx sends /configure to it). */
export const CONFIGURATOR_PATH = '/configure';

/** Name the configurator from its page title (the stock one says "RatOS Configurator"). */
export function configuratorName(html: string): string {
  const t = html.match(/<title>([^<]{1,80})<\/title>/i)?.[1]?.trim();
  return t || 'Configurator';
}
