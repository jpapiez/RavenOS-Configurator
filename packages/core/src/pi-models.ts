// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Raspberry Pi models the tools know about, with the hardware facts that decide
 * which images and options are possible (rule 7: the hardware decides the options).
 */

/** Debian releases in age order. Index = age, so comparisons are simple. */
export const DEBIAN_SUITES = ['bullseye', 'bookworm', 'trixie'] as const;
export type DebianSuite = (typeof DEBIAN_SUITES)[number];

export const SUITE_LABEL: Record<DebianSuite, string> = {
  bullseye: 'Bullseye',
  bookworm: 'Bookworm',
  trixie: 'Trixie',
};

/** A/B upgrades: built and passed on the test bench (design-ab-upgrades.md §7a, 2026-12-10/11); switched on 2026-12-11 (user). */
export const AB_BUILT: boolean = true;
export const AB_NOT_BUILT = "A/B upgrades aren't ready yet. They come in a later version.";

export type PiModelId = 'pi3' | 'pi4' | 'pi5' | 'cm4' | 'cm5';

export interface PiModel {
  id: PiModelId;
  label: string;
  /** Oldest Debian release that can boot this Pi. */
  oldestSuite: DebianSuite;
  /** Bootloader supports `tryboot`, needed for A/B upgrades. */
  tryboot: boolean;
  /** Has a PCIe lane for an NVMe HAT (`dtparam=pciex1`). */
  pcieNvme: boolean;
  /** Power tip shown while waiting for the first start (step 7). Printers usually feed the Pi 5 V from the main board or
   *  a 5 V supply into the GPIO pins, not from a plug-in supply (user 2026-12-16). */
  powerTip: string;
}

export const PI_MODELS: readonly PiModel[] = [
  {
    id: 'pi3',
    label: 'Pi 3',
    oldestSuite: 'bullseye',
    tryboot: false,
    pcieNvme: false,
    powerTip: 'In most printers the Pi gets its 5 V from the main board or the printer’s 5 V supply, wired to the GPIO pins (two 5 V, two GND). Use both pairs. If the Pi switches off or restarts during the first start, check that 5 V feed.',
  },
  {
    id: 'pi4',
    label: 'Pi 4',
    oldestSuite: 'bullseye',
    tryboot: true,
    pcieNvme: false,
    powerTip: 'In most printers the Pi gets its 5 V from the main board or the printer’s 5 V supply, wired to the GPIO pins (two 5 V, two GND). Use both pairs. If the Pi switches off or restarts during the first start, check that 5 V feed.',
  },
  {
    id: 'pi5',
    label: 'Pi 5',
    oldestSuite: 'bookworm',
    tryboot: true,
    pcieNvme: true,
    powerTip: 'In most printers the Pi gets its 5 V from the main board or the printer’s 5 V supply, wired to the GPIO pins (two 5 V, two GND). Use both pairs. If the Pi switches off or restarts during the first start, check that 5 V feed. The Pi 5 needs a strong feed (5 A), especially with an SSD or NVMe.',
  },
  {
    id: 'cm4',
    label: 'CM4',
    oldestSuite: 'bullseye',
    tryboot: true,
    pcieNvme: false,
    powerTip: 'Power comes from the carrier board; follow its rating.',
  },
  {
    id: 'cm5',
    label: 'CM5',
    oldestSuite: 'bookworm',
    tryboot: true,
    pcieNvme: true,
    powerTip: 'Power comes from the carrier board; follow its rating.',
  },
];

export function getPiModel(id: PiModelId): PiModel {
  const model = PI_MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`Unknown Raspberry Pi model: ${id}`);
  return model;
}

export function suiteAge(suite: DebianSuite): number {
  return DEBIAN_SUITES.indexOf(suite);
}
