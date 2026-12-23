// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Raven Profiler A4 (docs/design-hardware-profiler.md §3.5a): stepper drivers from our library (library/drivers/*.json),
 * e.g. the TMC4671 built into the Ouroboros. A driver profile names its Klipper add-on (installed on a printer only
 * while the driver is used there), the boards that carry it and the motors it can run (each linked to the add-on's own
 * motor profile). Pure: the data is the generated library-drivers.ts.
 */
import type { LibraryAddon } from './library-addon.js';
import { LIBRARY_DRIVERS } from './library-drivers.js';

export interface LibraryDriver {
  /** Picture next to it in our library folder. */
  photo?: string;
  /** "TMC4671": as the boards' `integratedDrivers` spell it. */
  id: string;
  title: string;
  maker: string;
  /** Klipper section, e.g. "tmc4671" → [tmc4671 stepper_x]. */
  section: string;
  link: string;
  readme?: string;
  /** Not in mainline Klipper: the add-on RavenOS installs while the driver is used. */
  addon?: DriverAddon;
  bus: 'spi' | 'uart';
  spiSpeed?: number;
  /** Library boards with it built in, and the add-on's name for each (board_profile:). */
  boards: { board: string; profile: string }[];
  /** Motors it can run: our motor id → the add-on's motor profile (motor_profile:) and the encoder plug. */
  motors: { motor: string; profile: string; encoder: string }[];
  stepper: { fullSteps: number; microsteps: number; current: 'profile' | 'typed'; autotune: boolean };
  tuning: { tuneCurrentPid: boolean; tuneMotionPid: boolean; afterStart?: string };
  raven: { library: true; source?: string; credit?: string; profiled?: string };
}

/** A4/A5: one add-on format for drivers and MMU/MCU units (library-addon.ts). */
export type DriverAddon = LibraryAddon;

export const libraryDrivers = (): LibraryDriver[] => LIBRARY_DRIVERS;
export const libraryDriverOf = (id: string | undefined): LibraryDriver | undefined => (id ? LIBRARY_DRIVERS.find((d) => d.id === id) : undefined);
/** The add-on's board profile name for a library board, if the driver lists it. */
export const driverBoardProfile = (d: LibraryDriver, boardId: string) => d.boards.find((b) => b.board === boardId)?.profile;
/** The add-on's motor profile for one of our motors, if linked. */
export const driverMotorLink = (d: LibraryDriver, motorId: string) => d.motors.find((m) => m.motor === motorId);
