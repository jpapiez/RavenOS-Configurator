// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import type { Bus } from './prep.js';

/**
 * USB / CAN / Mix (docs/design-comms-mode.md). Picked once in step 2 · Communications; every image has CAN0 + Katapult,
 * so USB → CAN later needs no new image. Boards are known by their role ([mcu], [mcu toolboard_tN]), never by UUID:
 * the UUID is only the value under the role, filled in by Board preparation or read from the config.
 */
export type CommsMode = 'usb' | 'can' | 'mix';

export const COMMS_LABEL: Record<CommsMode, string> = { usb: 'USB', can: 'CAN bus', mix: 'Mix (USB/CAN)' };

/** The bus a board uses: fixed in USB and CAN mode; in Mix it's the board's own USB / CAN switch (USB until set). */
export function busFor(mode: CommsMode, choice?: Bus): Bus {
  return mode === 'usb' ? 'USB' : mode === 'can' ? 'CAN' : (choice ?? 'USB');
}

/** Going from USB to CAN or Mix: the "CAN is already fully working" question (Rebuild · Change · Cancel). */
export const asksBeforeSwitch = (from: CommsMode, to: CommsMode) => from === 'usb' && to !== 'usb';

/** How each role talks to the Pi, from Klipper's parsed config (Moonraker configfile.config, includes resolved). */
export interface McuLink {
  /** "mcu" = the main board, "toolboard_t0" / "toolboard_t1", or any other "mcu <name>". */
  role: string;
  bus: Bus;
  /** For CAN: the canbus_uuid under the role. */
  uuid?: string;
  /** For USB: the serial path. */
  serial?: string;
}

export function mcuLinks(config: Record<string, Record<string, unknown>>): McuLink[] {
  const out: McuLink[] = [];
  for (const [section, v] of Object.entries(config)) {
    const m = /^mcu(?:\s+(\S+))?$/.exec(section.trim());
    if (!m) continue;
    const role = m[1] ?? 'mcu';
    const uuid = typeof v.canbus_uuid === 'string' && v.canbus_uuid.trim() ? v.canbus_uuid.trim() : undefined;
    const serial = typeof v.serial === 'string' && v.serial.trim() ? v.serial.trim() : undefined;
    if (uuid) out.push({ role, bus: 'CAN', uuid });
    else if (serial) out.push({ role, bus: 'USB', serial });
  }
  return out;
}

/** The UUID already under a role in the config (e.g. a board set up on CAN before), for Board preparation's rows. */
export const uuidOfRole = (links: McuLink[], role: string) => links.find((l) => l.role === role && l.bus === 'CAN')?.uuid;

export interface CommsDetect {
  mode: CommsMode | null;
  /** Where it came from; null = nothing to go on, ask the user once. */
  from: 'pi-settings' | 'pc-copy' | 'config' | null;
}

/**
 * The mode for a Pi (design §5), first answer wins: our settings on the Pi, this PC's copy, then the [mcu] sections in
 * the config (all serial = USB, all canbus_uuid = CAN, both = Mix). Nothing at all = ask once at the start of step 7.
 */
export function detectCommsMode(x: { piSetting?: CommsMode | null; pcCopy?: CommsMode | null; links?: McuLink[] }): CommsDetect {
  if (x.piSetting) return { mode: x.piSetting, from: 'pi-settings' };
  if (x.pcCopy) return { mode: x.pcCopy, from: 'pc-copy' };
  const l = x.links ?? [];
  if (l.length) {
    const can = l.some((m) => m.bus === 'CAN');
    const usb = l.some((m) => m.bus === 'USB');
    return { mode: can && usb ? 'mix' : can ? 'can' : 'usb', from: 'config' };
  }
  return { mode: null, from: null };
}
