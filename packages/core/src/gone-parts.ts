// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Parts that aren't on the printer any more (another probe, fewer Z motors, one toolhead instead of two) must leave
 * printer.cfg too: their section there only holds the lines a builder changes, the rest was in RavenOS.cfg. Without it
 * Klipper refuses to start ("Option 'z_offset' is not valid in section 'probe'").
 *
 * The app's own lines go. Lines you changed or added stay, commented out, and the Summary lists them. A section that is
 * complete by itself is your own part and stays as it is.
 */
import { autosaveBlock } from './config-top.js';
import { parseCfg } from './klipper-cfg.js';
import { appKey, type BlockNote } from './printer-block.js';

/** The option each part can't load without (null = only the Configurator uses that section name). */
const NEEDS: [RegExp, RegExp | null][] = [
  [/^(stepper_\w+|extruder\d*|dual_carriage)$/, /^step_pin$/],
  [/^tmc\d+ /, /^(uart_pin|cs_pin)$/],
  [/^heater_bed$/, /^heater_pin$/],
  [/^probe$/, /^pin$/],
  [/^bltouch$/, /^sensor_pin$/],
  [/^beacon$/, /^(serial|canbus_uuid)$/],
  [/^cartographer$/, /^mcu$/],
  [/^mcu cartographer$/, /^(serial|canbus_uuid)$/],
  [/^filament_switch_sensor toolhead_filament_sensor_t\d+$/, null],
  [/^gcode_button filament_sensor_button_t\d+$/, null],
];
const HEAD = /^\[([^\]]+)\]/;
const OPTION = /^([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*(.*)$/;
const nameOf = (h: string) => h.trim().replace(/\s+/g, ' ');
const value = (v: string) => v.replace(/\s+[#;].*$/, '').trim();
/** The two lines above a new probe's starting z_offset (heater-start.ts). */
const PROBE_NOTE = /^# (REMEMBER TO CALIBRATE YOUR PROBE!|Run G28, then PROBE_CALIBRATE )/;
/** The ownerOf/savedOrphans comment line effectiveConfig puts above the SAVE_CONFIG block in the text the checks read. */
export const SAVE_CONFIG_MARK = '# ---- SAVE_CONFIG (Klipper applies it last) ----';
/** Marks lines of yours the app switched off. Not a plain '#': those count as "you removed this line" on the next save. */
export const OFF_MARK = '#~ ';

/** The part a saved section belongs to: a probe's saved models go with the probe. */
const ownerOf = (sec: string) => (/^beacon model /.test(sec) ? 'beacon' : /^cartographer \S/.test(sec) ? 'cartographer' : sec);

/**
 * Saved (SAVE_CONFIG) sections whose part isn't in the config Klipper will read (`defined`: the config without the
 * SAVE_CONFIG block): Klipper won't start with them (a [bltouch] with only z_offset, a Beacon model without [beacon]).
 */
export function savedOrphans(defined: string, saved: string): string[] {
  const have = parseCfg(defined);
  return parseCfg(saved)
    .map((s) => nameOf(s.name))
    .filter((sec) => {
      const owner = ownerOf(sec);
      const need = NEEDS.find(([re]) => re.test(owner))?.[1];
      return !!need && !have.some((s) => nameOf(s.name) === owner && Object.keys(s.options).some((k) => need.test(k)));
    });
}

/** `top` = the new printer.cfg, `ravenos` = the new RavenOS.cfg (full), `last` = printer.cfg as the app wrote it last time. */
export function dropGoneParts(top: string, ravenos: string, last: string | null): { text: string; notes: BlockNote[] } {
  const notes: BlockNote[] = [];
  const saved = autosaveBlock(top);
  const own = saved ? top.slice(0, top.indexOf(saved.split('\n')[0]!)) : top;
  const now = new Set(parseCfg(ravenos).map((s) => nameOf(s.name)));
  const mine = parseCfg(own);
  const gone = (sec: string) => {
    const rule = NEEDS.find(([re]) => re.test(sec));
    if (!rule || now.has(sec)) return false;
    const need = rule[1];
    return !need || !mine.some((s) => nameOf(s.name) === sec && Object.keys(s.options).some((k) => need.test(k)));
  };
  const lastCfg = last === null ? [] : parseCfg(last.replace(/^#\*#.*$/gm, ''));
  const wrote = (sec: string, key: string) => {
    for (const s of lastCfg) if (nameOf(s.name) === sec && s.options[key] !== undefined) return value(String(s.options[key]));
    return undefined;
  };
  const isProbe = (sec: string) => sec === 'probe' || sec === 'bltouch';
  const appLine = (sec: string, key: string) => appKey(sec, key) || (isProbe(sec) && key === 'z_offset');

  const L = own.split('\n');
  const out: string[] = [];
  for (let i = 0; i < L.length; ) {
    const sec = HEAD.test(L[i]!) ? nameOf(HEAD.exec(L[i]!)![1]!) : '';
    if (!sec || !gone(sec)) {
      out.push(L[i++]!);
      continue;
    }
    // the section's lines: up to its last option (comments after that belong to what follows)
    let end = i;
    for (let j = i + 1; j < L.length && !HEAD.test(L[j]!); j++) {
      const off = /^[#;]\s*([A-Za-z_]\w*)\s*[:=]/.exec(L[j]!);
      if ((L[j]!.trim() && !/^\s*[#;]/.test(L[j]!)) || (off && appLine(sec, off[1]!.toLowerCase()))) end = j;
    }
    const kept: string[] = [];
    let yours = false;
    for (const raw of L.slice(i + 1, end + 1)) {
      const kv = OPTION.exec(raw);
      const key = kv?.[1]!.toLowerCase();
      const off = /^[#;]\s*([A-Za-z_]\w*)\s*[:=]/.exec(raw);
      if (off && appLine(sec, off[1]!.toLowerCase())) continue; // the app's commented copy of a line you removed
      if (!raw.trim() || /^\s*[#;]/.test(raw)) {
        kept.push(raw);
        continue;
      }
      const v = kv ? value(kv[2]!) : '';
      if (key && appLine(sec, key) && (wrote(sec, key) === v || (isProbe(sec) && Number(v) === 0))) continue;
      if (key) notes.push({ kind: 'gone', section: sec, key, yours: v, ours: '' });
      yours = true;
      kept.push(`${OFF_MARK}${raw}`);
    }
    while (out.length && PROBE_NOTE.test(out[out.length - 1]!)) out.pop();
    if (yours) out.push(`${OFF_MARK}[${sec}]  (this part isn't on the printer any more)`, ...kept);
    else out.push(...kept.filter((l) => l.trim()));
    i = end + 1;
    // one blank line where the section was
    if (!out.length || !out[out.length - 1]!.trim()) while (i < L.length && !L[i]!.trim()) i++;
  }

  // Klipper's SAVE_CONFIG block: the calibration of a part that is gone (it stays in the backup of printer.cfg)
  const S = saved.split('\n');
  const keep: string[] = [];
  let skip = false;
  let left = 0;
  for (const raw of S) {
    const h = /^#\*# \[([^\]]+)\]/.exec(raw);
    if (h) {
      const sec = nameOf(h[1]!);
      // a probe's saved models go with it: "beacon model …", "cartographer scan_model …" / "touch_model …"
      skip = gone(ownerOf(sec));
      if (skip) notes.push({ kind: 'gone', section: sec, key: '', ours: '' });
      else left++;
    }
    if (!skip) keep.push(raw);
  }
  if (!notes.length && out.length === L.length) return { text: top, notes };
  const tail = !saved ? '' : notes.some((n) => !n.key) ? (left ? keep.join('\n').replace(/\s*$/, '\n') : '') : saved;
  const text = out.join('\n');
  return { text: tail || !saved ? text + tail : text.replace(/\s*$/, '\n'), notes };
}
