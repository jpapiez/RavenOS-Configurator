// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Raven Profiler A5 (docs/design-hardware-profiler.md §3.6a): MMU/MCU units from our library (library/mmus/*.json),
 * e.g. the BTT ViViD with its buffer. A unit names its boards (library board profiles of kind "Board inside an MMU/MCU
 * unit") with their Klipper names, the slot counts it comes in and its Klipper add-on. Pure: the data is the generated
 * library-mmus.ts. Nothing about any unit is written in code.
 */
import type { LibraryAddon } from './library-addon.js';
import { LIBRARY_MMUS } from './library-mmus.js';

export type MacroSet = 'ravenos' | 'maker';

export interface LibraryMmu {
  /** Library id, e.g. "bigtreetech-vivid". */
  id: string;
  /** "BIGTREETECH ViViD". */
  title: string;
  maker: string;
  name: string;
  link: string;
  /** Slot counts it comes in (first = default). */
  slots: number[];
  /** Its boards: library board id → Klipper name of the first unit ([mcu vivid]); unit 2 gets <name>_2. */
  boards: { board: string; mcu: string }[];
  addon: LibraryAddon;
  /** Sections a printer must already have for the add-on (e.g. pause_resume). */
  needs: string[];
  /** Macro sets the user can pick between (Q516 mock-up): "ravenos" = RavenOS MMU macros (beta), "maker" = the maker's own. One or none = no choice shown. */
  macros?: MacroSet[];
  photo?: string;
  raven: { library: true; source?: string; credit?: string; profiled?: string };
}

export const libraryMmus = (): LibraryMmu[] => LIBRARY_MMUS;
export const libraryMmuOf = (id: string | undefined): LibraryMmu | undefined => (id ? LIBRARY_MMUS.find((m) => m.id === id) : undefined);
/** Klipper's name of a unit's board: the first unit as the profile says, then <name>_2, <name>_3 … */
export const unitMcu = (mcu: string, unit: number) => (unit <= 1 ? mcu : `${mcu}_${unit}`);
