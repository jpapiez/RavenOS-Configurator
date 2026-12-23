// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Writing a Compute Module's eMMC (docs/design-emmc.md, Q395 = 1). The module is started in USB boot mode, Raspberry Pi's
 * rpiboot loads its mass-storage gadget, and the eMMC then shows up as a normal USB drive ("RPi-MSD-…") that is written
 * and checked like any other. These are the board-independent pieces: which USB device is a module in boot mode, which
 * drive is its eMMC, the plain-words guide and the messages. Carrier-board switch steps come from the library (`emmc`
 * block on the carrier's entry), never from code.
 */
import type { Drive } from './image-build.js';
import { LIBRARY_CARRIERS } from './library-carriers.js';

/** The Broadcom boot ROM's USB IDs (vendor 0a5c) while a module waits in USB boot mode. */
export const EMMC_BOOT_ROM: Readonly<Record<string, 'cm4' | 'cm5'>> = { '0a5c:2711': 'cm4', '0a5c:2712': 'cm5' };

/** "0A5C", "2711" (any case, with or without 0x) → 'cm4' | 'cm5' | null. */
export function moduleFromUsbId(vendor: string, product: string): 'cm4' | 'cm5' | null {
  const norm = (s: string) => s.trim().toLowerCase().replace(/^0x/, '').padStart(4, '0');
  return EMMC_BOOT_ROM[`${norm(vendor)}:${norm(product)}`] ?? null;
}

/** Windows PnP instance id ("USB\VID_0A5C&PID_2711\…") → 'cm4' | 'cm5' | null. */
export function moduleFromPnpId(instanceId: string): 'cm4' | 'cm5' | null {
  const m = /VID_([0-9a-f]{4})&PID_([0-9a-f]{4})/i.exec(instanceId);
  return m ? moduleFromUsbId(m[1]!, m[2]!) : null;
}

/** rpiboot's mass-storage gadget names the drive "RPi-MSD- 0001" (Linux model, Windows "… USB Device"). */
export const isEmmcDrive = (d: Pick<Drive, 'name'>) => /RPi-MSD/i.test(d.name);

export const moduleLabel = (m: 'cm4' | 'cm5') => (m === 'cm4' ? 'Compute Module 4' : 'Compute Module 5');

/** No module seen after this long → the "can't see the module" message (it keeps watching). */
export const EMMC_NO_MODULE_SECS = 60;
/** rpiboot done but no RPi-MSD drive after this long → "looks like a Lite module". */
export const EMMC_NO_DRIVE_SECS = 30;

/**
 * Carrier-board steps from the library (the `emmc` block of a carrier's entry). Plain words as the maker prints them on
 * the board, e.g. switches ["DIP 1 (USB OTG) ON", "DIP 2 (RPI BOOT) ON"], port "USB-C", after ["DIP 1 and DIP 2 OFF"].
 */
export interface CarrierEmmc {
  /** Switches/jumpers to set before power-on. */
  switches: string[];
  /** The carrier's USB device port that goes to this computer. */
  port: string;
  /** How to power the carrier while writing (e.g. "external 5 V", "24 V"). */
  power?: string;
  /** Extra notes (e.g. "VUSB jumper off"). */
  notes?: string[];
  /** Switches/jumpers to set back afterwards. */
  after: string[];
}

/** A carrier board in our library (library/carriers/<id>.json → library-carriers.ts). */
export interface LibraryCarrier {
  id: string;
  /** "BIGTREETECH Manta M8P V2.0" (drop-down text). */
  title: string;
  maker: string;
  /** Short name used in the steps ("Manta M8P V2.0"). */
  name: string;
  /** Which modules fit. */
  modules: ('cm4' | 'cm5')[];
  link?: string;
  emmc: CarrierEmmc;
  /** Picture file next to the JSON (transparent PNG). */
  photo?: string;
  raven?: { library: true; source?: string; profiled?: string };
}

/** Carrier boards that take this module, by maker then title (Q401: the drop-down in step 6's eMMC guide). */
export const carriersFor = (module: 'cm4' | 'cm5' | undefined): LibraryCarrier[] =>
  LIBRARY_CARRIERS.filter((c) => !module || c.modules.includes(module)).sort((a, b) => a.title.localeCompare(b.title));

export const carrierById = (id: string | undefined): LibraryCarrier | undefined => (id ? LIBRARY_CARRIERS.find((c) => c.id === id) : undefined);

/** The steps shown instead of the drive list while eMMC is picked. Without a carrier entry: the general guide. */
export function emmcGuide(carrier?: { name: string; emmc?: CarrierEmmc }): string[] {
  const c = carrier?.emmc;
  if (c && carrier) {
    return [
      `Set the ${c.switches.length > 1 ? 'switches' : 'switch'} on the ${carrier.name}: ${c.switches.join(', ')}.`,
      ...(c.notes ?? []),
      `Plug the ${c.port} port into this computer.`,
      `Power the board on${c.power ? ` (${c.power})` : ''}.`,
      'The app finds the module and opens its eMMC by itself.',
    ];
  }
  return [
    'Set the carrier board’s boot jumper or switch (“nRPIBOOT”, “BOOT” or “Disable eMMC boot”; on Raspberry Pi’s IO board it’s jumper J2, “disable eMMC boot”).',
    'Plug the carrier’s USB device port (USB-C or micro-USB, not a USB-A port) into this computer.',
    'Power the carrier on.',
    'The app finds the module and opens its eMMC by itself.',
  ];
}

/** After the read-back check. */
export function emmcAfter(carrier?: { name: string; emmc?: CarrierEmmc }): string {
  const c = carrier?.emmc;
  return c && carrier
    ? `Power off, set the switches back (${c.after.join(', ')}), then power on again.`
    : 'Power off, remove the boot jumper (or switch it back), then power on again.';
}

export const EMMC_LITE_NOTE = 'Lite modules have no eMMC: pick SD card instead.';

/** What the eMMC helper reports while it works. */
export type EmmcStage = 'starting' | 'installing' | 'waiting' | 'slow' | 'found' | 'opening' | 'ready' | 'nodrive' | 'failed' | 'nodriver';

export interface EmmcStatus {
  stage: EmmcStage;
  module?: 'cm4' | 'cm5';
  /** rpiboot's own lines (shown in the live terminal). */
  line?: string;
  /** The eMMC drive once it's there. */
  device?: string;
  error?: string;
}

/** The status line in plain words. */
export function emmcMessage(s: Pick<EmmcStatus, 'stage' | 'module' | 'error'>): string {
  const m = s.module ? moduleLabel(s.module) : 'Module';
  switch (s.stage) {
    case 'starting':
      return 'Getting the eMMC tool ready…';
    case 'installing':
      return 'Installing Raspberry Pi’s USB boot driver. Windows asks for permission once.';
    case 'waiting':
      return 'Waiting for the module…';
    case 'slow':
      return 'The app can’t see the module. Is the boot jumper set, the cable in the carrier’s USB device port, and the power on? Some cables are charge-only. Still watching.';
    case 'found':
      return `${m} found, opening the eMMC…`;
    case 'opening':
      return `${m} found, opening the eMMC…`;
    case 'ready':
      return `${m} eMMC ready. Pick it below.`;
    case 'nodrive':
      return `The module started, but no eMMC showed up. This looks like a Lite module (no eMMC). Pick SD card instead.`;
    case 'nodriver':
      return 'The Raspberry Pi USB driver is needed. Install it, then press Try again.';
    case 'failed':
      return `Opening the eMMC didn’t work${s.error ? `: ${s.error}` : ''}. Check the cable and the boot switch, then press Try again.`;
  }
}
