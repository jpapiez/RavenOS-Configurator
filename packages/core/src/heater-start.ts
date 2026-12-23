// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q212 = 1: Klipper doesn't start while a heater has no `control`. A printer that was never PID tuned gets starting
 * values, the way RatOS does it: per printer model, in the user's part of printer.cfg. They can't go in RavenOS.cfg:
 * SAVE_CONFIG refuses to save a PID result when the old value sits in an included file.
 *
 * Only a heater without a `control` in printer.cfg (its SAVE_CONFIG block included) gets them. Your own included files
 * are not searched: they are yours to look after, the Summary says to back up first (user 2026-12-10).
 *
 * Probes other than the Beacon need a `z_offset` (Q240): they get 0, "not calibrated yet", with the reminder. START_PRINT
 * refuses to print until it's calibrated (Q241, RavenOS macros/print.cfg). 0 and not more: z_offset is how high the nozzle
 * is when the probe triggers, so a bigger number brings the nozzle closer to the bed. A probe with a dock also gets
 * the empty entries for its position (Q238, Q242; RatOS's names).
 *
 * The reminders (PID per heater, Beacon) are comments in printer.cfg only, with no temperature filled in (user 2026-12-10).
 */
import { autosaveBlock } from './config-top.js';
import { formatSection, parseCfg } from './klipper-cfg.js';
import { printerFrame, type HeaterStart } from './printer-frames.js';

/** Klipper's own example configs (config/example-corexy.cfg, example-cartesian.cfg), for a printer with no values of its own. */
const KLIPPER_EXAMPLE: { bed: HeaterStart; extruder: HeaterStart } = { bed: 'watermark', extruder: [22.2, 1.08, 114] };

export const HEATER = /^(heater_bed|extruder\d*)$/;

export function startOptions(printerId: string, heater: string, files: Record<string, string>): [string, string | number][] {
  const h = (printerFrame(files, printerId)?.heaters ?? KLIPPER_EXAMPLE)[heater === 'heater_bed' ? 'bed' : 'extruder'];
  if (h === 'watermark') return [['control', 'watermark']];
  return [['control', 'pid'], ['pid_kp', h[0]], ['pid_ki', h[1]], ['pid_kd', h[2]]];
}

/** The heaters a config text gives a `control`, its SAVE_CONFIG block included. */
export function heatersWithControl(text: string): string[] {
  const saved = autosaveBlock(text);
  const own = saved ? text.slice(0, text.indexOf(saved.split('\n')[0]!)) : text;
  const L = [...parseCfg(own), ...parseCfg(saved.replace(/^#\*# ?/gm, ''))];
  return [...new Set(L.filter((s) => HEATER.test(s.name) && s.options.control !== undefined).map((s) => s.name))];
}

/** The PID hint written on a heater's `control: pid` line in printer.cfg (2026-12-12, as the user's own printer.cfg). */
export const pidHint = (heater: string) => `Run command PID_CALIBRATE HEATER=${heater} TARGET=XX <-- your temperature, then SAVE_CONFIG`;
/** The two-line reminder earlier versions wrote above the heater section (taken out of the block on the next save). */
export const isOldPidReminder = (line: string) => /^#===== (Please don't forget to run PID Calibration|Run command PID_CALIBRATE HEATER=)/.test(line);
export const pidReminder = (heater: string) => [
  '#===== Please don\'t forget to run PID Calibration with your desired temperature =====',
  `#===== Run command PID_CALIBRATE HEATER=${heater} TARGET=XX <-- your temperature, then SAVE_CONFIG =====`,
];
export const BEACON_REMINDER = [
  '# REMEMBER TO CALIBRATE YOUR BEACON!',
  '# Clean the nozzle, take the filament out, then run BEACON_RAVENOS_CALIBRATE. It saves and restarts Klipper by itself.',
];
/** Cartographer3D's Scan Calibration (docs.cartographer3d.com): G28 Z can't work before it. */
export const CARTOGRAPHER_REMINDER = [
  '# REMEMBER TO CALIBRATE YOUR CARTOGRAPHER BEFORE HOMING Z! (Not yet tried on a printer with RavenOS.)',
  '# Clean the nozzle, then G28 X Y, CARTOGRAPHER_SCAN_CALIBRATE, lower with TESTZ Z=-0.01 to about 0.1 mm, ACCEPT, SAVE_CONFIG.',
  '# Then CARTOGRAPHER_TOUCH_CALIBRATE (Cartographer3D’s Touch Calibration) before touch homing.',
];

const probeStart = (section: string) => [
  '# REMEMBER TO CALIBRATE YOUR PROBE! Printing is blocked until it is done.',
  '# Run G28, then PROBE_CALIBRATE (paper test), ACCEPT, then SAVE_CONFIG. 0 = not calibrated yet.',
  formatSection(section, [['z_offset', 0]]),
];
const DOCK_SPOTS = [
  '# ENTER YOUR PROBE DOCK POSITIONS! Homing Z is blocked until all four are filled in.',
  '# Toolhead position as [X, Y]. G28 X Y works without them: drive to each spot and read the numbers in Mainsail.',
  '# Fetch: preflight, side, dock, exit, preflight. Put back: preflight, exit, dock, side, preflight.',
  '# Then try DEPLOY_PROBE and STOW_PROBE and be ready to press emergency stop.',
  formatSection('gcode_macro RavenOS', ['preflight', 'side', 'dock', 'exit'].map((s) => [`variable_stowable_probe_position_${s}`, '[]'] as [string, string])),
];
/** Does a config text (its SAVE_CONFIG block included) set this option? */
const sets = (text: string, section: string, option: string) =>
  parseCfg(text.replace(/^#\*# ?/gm, '')).some((s) => s.name === section && s.options[option] !== undefined);

/**
 * printer.cfg with starting values and a PID reminder for each heater of RavenOS.cfg that has no `control` yet, and the
 * Beacon reminder while a Beacon has no saved model. All at the bottom, above Klipper's SAVE_CONFIG block.
 */
export function withReminders(top: string, ravenos: string, printerId: string, files: Record<string, string>): string {
  const saved = autosaveBlock(top);
  const names = parseCfg(ravenos).map((s) => s.name);
  const have = new Set([...heatersWithControl(top), ...heatersWithControl(ravenos)]);
  const blocks = names
    .filter((n) => HEATER.test(n) && !have.has(n))
    .map((h) => [`[${h}]`, ...startOptions(printerId, h, files).map(([k, v]) => (k === 'control' ? `${`${k}: ${v}`.padEnd(40)}# ${pidHint(h)}` : `${k}: ${v}`))].join('\n'));
  const probe = names.find((n) => n === 'probe' || n === 'bltouch');
  if (probe && !sets(top, probe, 'z_offset') && !sets(ravenos, probe, 'z_offset')) blocks.push(probeStart(probe).join('\n'));
  if (names.includes('raven_dock_probe') && !sets(top, 'gcode_macro RavenOS', 'variable_stowable_probe_position_dock')) blocks.push(DOCK_SPOTS.join('\n'));
  if (names.includes('cartographer') && !/^#\*# \[cartographer scan_model /m.test(saved) && !top.includes(CARTOGRAPHER_REMINDER[0]!)) blocks.push(CARTOGRAPHER_REMINDER.join('\n'));
  // the Beacon note last of all (user 2026-12-16)
  if (names.includes('beacon') && !/^#\*# \[beacon model /m.test(saved) && !top.includes(BEACON_REMINDER[0]!)) blocks.push(BEACON_REMINDER.join('\n'));
  if (!blocks.length) return top;
  const own = saved ? top.slice(0, top.indexOf(saved.split('\n')[0]!)) : top;
  // the Beacon note stays the last thing in the file (user 2026-12-16): new blocks go above it
  const note = blocks.includes(BEACON_REMINDER.join('\n')) ? -1 : own.indexOf(`${BEACON_REMINDER.join('\n')}\n`);
  if (note >= 0 && !own.slice(note + BEACON_REMINDER.join('\n').length).trim()) {
    return `${own.slice(0, note).replace(/\s*$/, '\n')}\n${blocks.join('\n\n')}\n\n${own.slice(note).replace(/\s*$/, '\n')}${saved ? `\n${saved}` : ''}`;
  }
  return `${own.replace(/\s*$/, '\n')}\n${blocks.join('\n\n')}\n${saved ? `\n${saved}` : ''}`;
}
