// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * C17 (docs/design-cpap-part-fan.md): fans from our library (library/fans/*.json), entered in the Raven Profiler's
 * Fans guide. Today one kind: a part cooling blower with its own driver (CPAP BLOWER, Q428/Q429), whose PWM signal
 * goes to a main board pin named in printer.cfg (`cpap_pin_t0` / `cpap_pin_t1`, Q426), filled in with the board's own
 * fan ports (Q619). Pure: the data is the generated library-fans.ts.
 */
import { LIBRARY_FANS } from './library-fans.js';

export interface LibraryFan {
  /** "CPAP-BLOWER" */
  id: string;
  /** "CPAP BLOWER" */
  title: string;
  maker?: string;
  link?: string;
  /** Picture next to it in our library folder. */
  photo?: string;
  /** What it cools (part cooling only today). */
  use: 'part';
  /** Klipper fan options, written as they are. */
  fan: { maxPower: number; cycleTime: number; hardwarePwm: boolean; kickStartTime: number; offBelow: number; shutdownSpeed: number };
  raven: { library: true; source?: string; credit?: string; profiled?: string };
}

export const libraryFans = (): LibraryFan[] => LIBRARY_FANS;
export const libraryFanOf = (id: string | undefined): LibraryFan | undefined => (id ? LIBRARY_FANS.find((f) => f.id === id) : undefined);

/** The part fan choice id of a library fan in the hardware step ("fan:CPAP-BLOWER"). */
export const FAN_CHOICE_PREFIX = 'fan:';
export const libraryFanChoice = (id: string) => `${FAN_CHOICE_PREFIX}${id}`;
/** The library fan a part fan choice stands for, if it's one. */
export const libraryFanOfChoice = (choice: string | undefined): LibraryFan | undefined =>
  choice?.startsWith(FAN_CHOICE_PREFIX) ? libraryFanOf(choice.slice(FAN_CHOICE_PREFIX.length)) : undefined;

/** The printer.cfg pin name the user fills in for toolhead `head`'s blower (Q426). */
export const cpapPinName = (head: number) => `cpap_pin_t${head}`;

/**
 * Q619 (user 2026-12-20): the pin a blower gets by default: T0 the main board's part fan port, T1 its toolhead fan port
 * (Octopus: PA8 / PE5). null = the board has no such port, or a fan picked for the main board is already on it.
 */
/** The main board's pin names of its part fan and toolhead fan port, by toolhead. */
const CPAP_PORTS = ['fan_part_cooling_pin', 'fan_toolhead_cooling_pin'];
/** The main board fan port toolhead `head`'s blower goes on, taken or not; null = the board has none. */
export function cpapPort(mainPin: (name: string) => string | undefined, head: number): string | null {
  const name = CPAP_PORTS[head];
  const raw = name ? mainPin(name) : undefined;
  // a Klipper pin name can't stand for a pin with modifiers or on another board
  return raw && /^[A-Za-z][\w.]*$/.test(raw) && raw.toLowerCase() !== 'null' ? raw : null;
}
/** The same port, null when a fan picked for the main board is already on it. */
export function cpapDefaultPin(mainPin: (name: string) => string | undefined, heads: { partFan?: unknown; hotendFan?: unknown }[], head: number): string | null {
  const raw = cpapPort(mainPin, head);
  if (!raw) return null;
  const onMain = (id: unknown) => id === '2pin' || id === '4pin';
  const used = heads.flatMap((h) => [...(onMain(h.partFan) ? ['fan_part_cooling_pin'] : []), ...(onMain(h.hotendFan) ? ['fan_toolhead_cooling_pin'] : [])]);
  return used.some((n) => mainPin(n) === raw) ? null : raw;
}

/** Both ports of a board, as the hardware lists carry them on the CPAP BLOWER option. */
export const cpapPorts = (mainPin: (name: string) => string | undefined): (string | null)[] => CPAP_PORTS.map((_, i) => cpapPort(mainPin, i));
/** cpapDefaultPin from those ports and the fans picked now (screen and Summary: the same answer as the save). */
export const cpapPinFrom = (ports: (string | null)[] | undefined, heads: { partFan?: unknown; hotendFan?: unknown }[], head: number): string | null =>
  cpapDefaultPin((n) => ports?.[CPAP_PORTS.indexOf(n)] ?? undefined, heads, head);

/** The Klipper options of a library fan's section, after `pin`. */
export function libraryFanOptions(f: LibraryFan): [string, string | number][] {
  return [
    ['max_power', f.fan.maxPower],
    ['cycle_time', f.fan.cycleTime],
    ['hardware_pwm', f.fan.hardwarePwm ? 'True' : 'False'],
    ['kick_start_time', f.fan.kickStartTime],
    ['off_below', f.fan.offBelow],
    ['shutdown_speed', f.fan.shutdownSpeed],
  ];
}
