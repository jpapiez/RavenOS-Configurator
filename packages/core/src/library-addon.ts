// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * One Klipper add-on format for every library part that needs one (design-hardware-profiler §3.6a): a stepper driver's
 * (A4, the TMC4671) and an MMU/MCU unit's (A5, the ViViD). Written by the Raven Profiler, read by the Configurator and
 * sent as it is to the Pi's installer (RavenOS/scripts/ravenos-addon.py). No add-on is known by code, only by the library.
 */

export interface LibraryAddon {
  /** Short name: the folder in the Pi's home (~/<name>) and the Moonraker update entry's name. */
  name: string;
  repo: string;
  branch: string;
  licence: string;
  /**
   * Linked into klippy/extras, paths in the repo: "tmc4671.py" → extras/tmc4671.py; "klippy/extras/mms/" (a folder,
   * ending in /) → every .py inside, kept in extras/mms/.
   */
  files: string[];
  /** Linked into Moonraker's components (paths in the repo), e.g. "moonraker/components/mms_server.py". */
  moonrakerFiles?: string[];
  /** Sections for moonraker.conf as the maker writes them: the [update_manager …] entry and any component section. */
  moonraker: string;
  /** The maker's config folder in the repo, copied to printer_data/config/<to> only when it isn't there yet. */
  configFolder?: { from: string; to: string };
  /** The line printer.cfg gets while the part is picked, e.g. "[include bigtreetech-mms/mms/mms.cfg]". */
  include?: string;
  /** Config file (under config/) holding each board's [mcu <name>] serial line, filled after flashing. */
  serialFile?: string;
}

const PATH = /^(?!\/)(?!.*\.\.)[\w./-]+$/;

/** Klipper / Moonraker file entries: a .py path or a folder ending in /, inside the repo. */
export const addonPathOk = (p: string) => PATH.test(p) && (/\.py$/.test(p) || p.endsWith('/'));

/** Sections of a Moonraker block ("[update_manager x]", "[mms_server]"). */
export const moonrakerSections = (block: string) => [...block.matchAll(/^\[([^\]\n]+)\]\s*$/gm)].map((m) => m[1]!.trim());

/** The add-on's short name from its Moonraker block ("[update_manager tmc-4671]" → "tmc-4671"), else the repo's name. */
export function addonName(moonraker: string, repo: string): string {
  const m = /^\[update_manager\s+([^\]\s]+)\s*\]/m.exec(moonraker);
  return (m?.[1] ?? repo.replace(/\.git$/, '').split('/').pop() ?? 'addon').replace(/[^\w.-]+/g, '-');
}

/** Problems with an add-on as typed in a guide (empty = fine). Field ids as the guides use them. */
export function addonIssues(a: { files: string[]; moonrakerFiles?: string[]; moonraker: string; configFrom?: string; configTo?: string; include?: string; serialFile?: string }): { field: string; msg: string }[] {
  const out: { field: string; msg: string }[] = [];
  for (const f of a.files) if (!addonPathOk(f)) out.push({ field: 'files', msg: `${f}: a .py file or a folder ending in /, inside the repository (e.g. tmc4671.py, klippy/extras/mms/).` });
  for (const f of a.moonrakerFiles ?? []) if (!PATH.test(f) || !/\.py$/.test(f)) out.push({ field: 'moonrakerFiles', msg: `${f}: a .py file inside the repository (e.g. moonraker/components/mms_server.py).` });
  if (a.moonraker && !/^\[update_manager [^\]]+\]/m.test(a.moonraker)) out.push({ field: 'moonraker', msg: 'Moonraker block: needs an [update_manager <name>] section.' });
  if (a.configFrom && !PATH.test(a.configFrom.replace(/\/$/, ''))) out.push({ field: 'configFrom', msg: 'Config folder: a folder inside the repository (e.g. config/bigtreetech-mms).' });
  if (a.configTo && !/^[\w.-]+$/.test(a.configTo)) out.push({ field: 'configTo', msg: 'Folder name under config/: letters, digits, . _ - only.' });
  if (a.include && !/^\[include [^\]\s]+\]$/.test(a.include)) out.push({ field: 'include', msg: 'Include line: [include <file>], e.g. [include bigtreetech-mms/mms/mms.cfg].' });
  if (a.serialFile && (!PATH.test(a.serialFile) || !/\.cfg$/.test(a.serialFile))) out.push({ field: 'serialFile', msg: 'Serial file: a .cfg file under config/, e.g. bigtreetech-mms/mms/mms.cfg.' });
  return out;
}
