// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q523 L2 (docs/design-q523-own-library.md §4): the shapes of our library's printers and parts, as the Raven Profiler
 * writes them. library-render.ts turns them into the files the config writer reads.
 * Klipper sections keep the maker's keys and values as they are; pins inside them are use-names (e_heater_pin …).
 */
import type { CfgSection } from './klipper-cfg.js';
import type { Kinematics } from './library.js';
import type { HeaterStart, PrinterFrame } from './printer-frames.js';

/** Who made the entry and from what (same as every library kind). */
export interface LibraryMeta {
  library: true;
  source?: string;
  credit?: string;
  profiled?: string;
}

interface PartBase {
  id: string;
  title: string;
  maker: string;
  link: string;
  /** Picture next to it in our library folder. */
  photo?: string;
  raven: LibraryMeta;
}

/** library/hotends/<id>.json */
export interface LibraryHotend extends PartBase {
  thermistor: string;
  flowType: 'sf' | 'hf' | 'uhf';
  /** [extruder] (heater, sensor, limits) and [firmware_retraction]. */
  sections: CfgSection[];
}

/** library/extruders/<id>.json */
export interface LibraryExtruder extends PartBase {
  /** The motor and running current the maker documents; none = the user picks the motor (Q576). */
  stepper?: string;
  current?: number;
  /** [extruder] (gearing, steps, extrude limits) and [firmware_retraction]. */
  sections: CfgSection[];
}

/** library/probes/<id>.json */
export interface LibraryProbe extends PartBase {
  type: 'static-probe' | 'stowable-probe';
  /** Dock probes: how high the nozzle lifts before going to the dock. */
  zHop?: number;
  /** A Klipper add-on it needs (RavenOS's ravenos-addon.sh installs it); none = mainline Klipper. */
  addon?: 'beacon' | 'cartographer';
  /**
   * The probe's own pins on boards where its maker wires it elsewhere than the board's pin names say (the build guide's
   * port): board id → "section.option" → the value as written (main board pins). Other boards use the pin names.
   */
  boardPins?: Record<string, Record<string, string>>;
  /** The connector it plugs into, as printed on the board: board id → name, "default" for other boards. */
  ports?: Record<string, string>;
  /** Nozzle-contact probes (Boop, Tap): the nozzle is cooled to this (°C) before it touches the bed. */
  nozzleMaxTemp?: number;
  /** Probes that sense through the Z motors (E3D PZ): the Z motors' current while probing (A), back after. */
  probeZCurrent?: number;
  /** The nozzle is the probe (Voron Tap): Z homes on it, never on a Z switch. */
  homesZ?: boolean;
  /** One of [probe] / [bltouch] / [beacon] / [cartographer] / [probe_eddy_current], plus [output_pin …] and [mcu …] it uses. */
  sections: CfgSection[];
}

export type AccessoryCategory = 'filament-sensors' | 'chamber-lighting' | 'chamber-air-filters' | 'toolhead-alignment-systems';

/** library/accessories/<id>.json */
export interface LibraryAccessory extends PartBase {
  category: AccessoryCategory;
  /** Use-names a board must have to offer it. */
  pins: string[];
  /** Filament sensors: switch prefix ('' / '!' / '^') and the button on the motion pin. */
  sensor?: { runout: '' | '!' | '^'; button?: 'unload' | 'tangle'; onToolhead: boolean };
  sections: CfgSection[];
}

/** library/drivers/standard/<id>.json: the motor lists' driver shape (MotorDriver) plus where it came from. */
export interface LibraryStepperDriver {
  id: string;
  title: string;
  maker: string;
  link: string;
  photo?: string;
  type: string;
  voltages: number[];
  maxCurrent: number;
  senseResistor?: number;
  external?: true;
  raven: LibraryMeta;
}

/** A stock accessory and the board it's plugged into (the printer definition's defaults). */
export interface PartRef {
  id: string;
  connectedTo: 'controlboard' | 'toolboard';
}

/** One motor of the stock printer (the printer definition's defaults.rails). */
export interface LibraryRail {
  axis: string;
  axisDescription?: string;
  driver: string;
  stepper: string;
  voltage?: number;
  current: number;
  rotationDistance: number;
  gearRatio?: string;
  microstepping?: number;
  homingSpeed?: number;
  performanceMode?: { current?: number; voltage?: number };
}

/** library/printers/<id>/printer.json */
/**
 * One way a printer's Z can be driven (a maker's Z-drive option): its effective rotation distance, as written (no
 * gear_ratio), with the maker's own form for the build check. `sizes`: only these builds have it (missing = every size).
 */
export interface ZDrive {
  id: string;
  title: string;
  rotationDistance: number;
  /** The same drive as its maker writes it, e.g. "40 with gear_ratio 9:1". */
  form?: string;
  microsteps?: number;
  sizes?: string[];
  /** Where the values come from (a pinned link). */
  source: string;
}

export interface LibraryPrinterEntry {
  id: string;
  name: string;
  manufacturer: string;
  description?: string;
  releaseDate?: string;
  documentationLink: string;
  /** The maker's own wiring guide for this printer (Q583); the app links to it, nothing is copied. */
  wiringGuideLink?: string;
  image?: string;
  kinematics: Kinematics;
  driverCountRequired: number;
  sizes: Record<string, { x: number; y: number; z: number }>;
  bedMargin?: { x: [number, number]; y: [number, number] };
  /** The maker's Z-drive options the app can write (only ones with published values); defaults.zDrive is the stock one. */
  zDrives?: ZDrive[];
  speedLimits: { basic: Record<string, number>; performance?: Record<string, number> };
  defaults: {
    /** The stock main board (library board id). */
    board?: string;
    /** Per toolhead: part ids, the nozzle, and the filament sensor with the board it's plugged into. */
    toolheads: Record<string, string | number | { type: string; diameter: number } | PartRef>[];
    rails: LibraryRail[];
    controllerFan?: string;
    chamberLighting?: PartRef;
    chamberAirFilter?: PartRef;
    toolheadAlignmentSystem?: PartRef;
    zDrive?: string;
  };
  /** Frame sections for every size, then per size (later wins). */
  frame: { sections: CfgSection[]; sizes: Record<string, CfgSection[]> };
  /** What printer-frames.ts holds today. */
  facts: PrinterFrame;
  raven: LibraryMeta;
}

export type { HeaterStart };
