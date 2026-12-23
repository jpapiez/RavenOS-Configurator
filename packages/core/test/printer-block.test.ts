// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { BRUSH_HEAD, BRUSH_HEAD_OLD, CHAMBER_HEAD, CHAMBER_HEAD_OLD, CPAP_HEAD, LED_HEAD, ledTemplate, blockRegion, brushTemplate, chamberTemplate, cpapLive, cpapTemplate, type CpapPin, updateCpap, mergeBlock, printChoices, pullBlockLines } from '../src/printer-block.js';
import { USER_MARKER, writeTopPrinterCfg } from '../src/config-top.js';

const RAVENOS = [
  '[include RavenOS/ravenos.cfg]',
  '',
  '[printer]',
  'kinematics: corexy',
  'max_velocity: 300',
  'max_accel: 3000',
  '',
  '[stepper_y]',
  'step_pin: y_step_pin',
  'dir_pin: !y_dir_pin',
  'position_endstop: 300',
  'rotation_distance: 40',
  'position_max: 300',
  '',
  '[dual_carriage]',
  'safe_distance: 55',
  '',
  '[include RavenOS/macros/idex/*.cfg]',
  '',
  '[save_variables]',
  'filename: x',
  '',
].join('\n');

const gen = () => {
  const p = pullBlockLines(RAVENOS);
  return { ravenos: p.ravenos, sections: [printChoices({ idex: false, chamberFilter: false, beacon: false }), ...p.sections] };
};
/** printer.cfg as the app writes it: (disk, last) → text + notes. */
const write = (disk: string | null, last: string | null, useOurs: string[] = []) => {
  let notes: ReturnType<typeof mergeBlock>['notes'] = [];
  const t = writeTopPrinterCfg(disk, [], false, ({ region, userPart }) => {
    const r = mergeBlock({ sections: gen().sections, region, last, userPart, useOurs });
    notes = r.notes;
    return r;
  });
  return { text: t.text, notes };
};

describe('Q334 YOUR PRINTER block', () => {
  it('takes the moved lines out of RavenOS.cfg, keeps includes and the rest, drops emptied sections', () => {
    const { ravenos, sections } = gen();
    expect(ravenos).toContain('[include RavenOS/ravenos.cfg]');
    expect(ravenos).toContain('[include RavenOS/macros/idex/*.cfg]');
    expect(ravenos).toContain('kinematics: corexy');
    expect(ravenos).toContain('step_pin: y_step_pin');
    expect(ravenos).not.toMatch(/max_velocity|dir_pin|position_max|\[dual_carriage\]/);
    const y = sections.find((s) => s.name === 'stepper_y')!;
    // RatOS's order: direction, rotation distance, max, endstop
    expect(y.lines.map((l) => l.key)).toEqual(['dir_pin', 'rotation_distance', 'position_max', 'position_endstop']);
  });

  it('keeps a section that had no options to begin with: [raven_dock_probe] switches the dock module on', () => {
    const p = pullBlockLines('[bed_mesh]\nmesh_min: 20,27.5\n\n[raven_dock_probe]\n\n[gcode_macro RavenOS]\nvariable_homing_z_hop: 25\n');
    expect(p.ravenos).toMatch(/^\[raven_dock_probe\]$/m);
    expect(pullBlockLines('[raven_dock_probe]\n').ravenos).toContain('[raven_dock_probe]');
  });

  it('a new printer gets the block with live lines and parking at the back (Q343)', () => {
    const { text, notes } = write(null, null);
    const region = blockRegion(text)!;
    expect(region).toMatch(/^dir_pin: !y_dir_pin +# remove ! to reverse this motor$/m);
    expect(region).toMatch(/^max_velocity: 300$/m);
    expect(region).toMatch(/^variable_start_print_park_in: "back"/m);
    expect(text).not.toContain(USER_MARKER); // 2026-12-12: no YOUR OWN LINES part any more
    expect(text).not.toContain('#[gcode_macro RavenOS]'); // the old commented starter is gone
    expect(notes).toEqual([]);
  });

  it('later save: a line the user changed is kept and listed; untouched lines follow the app (Q345)', () => {
    const first = write(null, null).text;
    const edited = first.replace('position_max: 300', 'position_max: 305');
    const { text, notes } = write(edited, first);
    expect(text).toContain('position_max: 305');
    expect(notes).toEqual([{ kind: 'kept', section: 'stepper_y', key: 'position_max', yours: '305', ours: '300' }]);
    // "Use Configurator's" puts ours back
    const back = write(edited, first, ['stepper_y/position_max']);
    expect(back.text).toMatch(/^position_max: 300$/m);
    expect(back.notes).toEqual([]);
  });

  it('a deleted line stays deleted (commented), mentioned once (Q344)', () => {
    const first = write(null, null).text;
    const deleted = first.replace(/^max_accel: 3000\n/m, '');
    const second = write(deleted, first);
    expect(second.text).toMatch(/^#max_accel: 3000$/m);
    expect(second.notes.map((n) => n.kind)).toEqual(['deleted']);
    const third = write(second.text, second.text);
    expect(third.text).toMatch(/^#max_accel: 3000$/m);
    expect(third.notes).toEqual([]);
  });

  it('everything of yours stays exactly as written: lines, sections, comments, macros, blank lines', () => {
    const first = write(null, null).text;
    const withOwn = `${first.replace('[stepper_y]\n', '# my note\n[stepper_y]\nhoming_retract_dist: 0\n')}\n\n[fan_generic mine]\npin: PA1  # my fan\n\n[gcode_macro HELLO]\ngcode:\n  M118 hi\n`;
    const { text, notes } = write(withOwn, first);
    expect(text).toBe(withOwn.replace(/\s*$/, '\n'));
    expect(notes).toEqual([]);
    // and when the app's value changes, only that value changes
    const moved = write(withOwn.replace('position_max: 300', 'position_max: 300'), first.replace(/^position_max: 300$/m, 'position_max: 290'));
    expect(moved.text).toBe(withOwn.replace(/\s*$/, '\n'));
  });

  it('the user’s own layout (the 500, 2026-12-12) is read back unchanged', () => {
    const mine = first500();
    const { text, notes } = write(mine, null);
    // only the Configurator's new lines (nozzle brush switch 2026-12-14, skew placeholder Q461) are added; everything else as it was
    const pause = 'variable_pause_print_park_in: "back"    # back | front | center';
    expect(text).toBe(mine.replace(pause, `${pause}\nvariable_nozzle_wipe_enable: False      # True = nozzle brush; uncomment and fill in the brush block below first\n#variable_skew_profile: "my_skew"       # un-comment with the name of your saved skew profile (SKEW_PROFILE SAVE=...)`));
    expect(notes).toEqual([]);
  });

  describe('CPAP pin block (C17, Q619: filled in with the board\'s fan ports)', () => {
    const lib: [string, string | number][] = [['max_power', 0.8]];
    const c = (head: number, pin: string | null, port = pin): CpapPin => ({ head, pin, port, section: `fan_generic part_fan_t${head}`, options: lib });
    const both = [c(0, 'PA8'), c(1, 'PE5')];
    const writeC = (disk: string | null, last: string | null, pins: CpapPin[]) =>
      writeTopPrinterCfg(disk, [], pins.length > 1, ({ region, userPart }) =>
        mergeBlock({ sections: gen().sections, extras: [chamberTemplate(), brushTemplate(false), pins.length ? cpapTemplate(pins) : []], extrasOld: [CHAMBER_HEAD_OLD, BRUSH_HEAD_OLD, []], region: region === null ? null : updateCpap(region, pins), last, userPart })).text;
    const OLD = '#[board_pins cpap]\n#aliases: cpap_pin_t0=?, cpap_pin_t1=?';

    it('only with a CPAP part fan; after the brush block; live with the default pins', () => {
      expect(writeC(null, null, [])).not.toContain(CPAP_HEAD);
      const t = writeC(null, null, both);
      expect(t.indexOf(BRUSH_HEAD)).toBeLessThan(t.indexOf(CPAP_HEAD));
      expect(t).toContain('\n[board_pins cpap_t0]\naliases: cpap_pin_t0=PA8\n\n[board_pins cpap_t1]\naliases: cpap_pin_t1=PE5\n');
      expect(cpapLive(t)).toEqual([0, 1]);
    });

    it('no free port: that blower is commented out with its whole fan, the other stays live', () => {
      const t = writeC(null, null, [c(0, 'PA8'), c(1, null, 'PE5')]);
      expect(cpapLive(t)).toEqual([0]);
      expect(t).toContain('#[board_pins cpap_t1]\n#aliases: cpap_pin_t1=?\n#[fan_generic part_fan_t1]\n#pin: cpap_pin_t1\n#max_power: 0.8');
    });

    it('a pin the user changed or commented out stays, never added twice', () => {
      const first = writeC(null, null, both);
      for (const mine of [first.replace('cpap_pin_t0=PA8', 'cpap_pin_t0=PE5').replace('cpap_pin_t1=PE5', 'cpap_pin_t1=PA8'), first.replace('[board_pins cpap_t1]\naliases', '#[board_pins cpap_t1]\n#aliases')]) {
        const next = writeC(mine, first, both);
        expect(next).toBe(mine);
        expect(writeC(next, next, both)).toBe(next);
      }
    });

    it('port taken later: commented out; free again: back; a second blower later: added once', () => {
      const first = writeC(null, null, both);
      const taken = writeC(first, first, [c(0, 'PA8'), c(1, null, 'PE5')]);
      expect(cpapLive(taken)).toEqual([0]);
      expect(writeC(taken, taken, both)).toBe(first);
      const one = writeC(null, null, [c(0, 'PA8')]);
      const two = writeC(one, one, both);
      expect(cpapLive(two)).toEqual([0, 1]);
      expect(two.split(CPAP_HEAD).length).toBe(2);
    });

    it('the first version\'s "?" block gets the default pins; filled in by the user it stays', () => {
      const note = '# CPAP BLOWER: uncomment the two lines below and put in the main board pin each blower\'s driver is wired to\n# (see your board\'s pinout, e.g. a free fan port). Until then Klipper stops with "Unknown value \'cpap_pin_t0\'".\n\n';
      const base = writeC(null, null, []);
      const old = `${base}\n${note}${OLD}\n`;
      const next = writeC(old, old, both);
      expect(cpapLive(next)).toEqual([0, 1]);
      expect(next).not.toContain('?, cpap');
      expect(next).not.toContain('Until then Klipper stops');
      const mine = old.replace(OLD, '[board_pins cpap]\naliases: cpap_pin_t0=PE5, cpap_pin_t1=PA8');
      expect(writeC(mine, old, both)).toBe(mine);
    });
  });

  describe('skew profile placeholder (Q461, commented)', () => {
    const w = (disk: string | null, last: string | null) =>
      writeTopPrinterCfg(disk, [], false, ({ region, userPart }) => mergeBlock({ sections: gen().sections, region, last, userPart })).text;
    it('added once, commented; never doubled; the user\'s un-commented name is kept', () => {
      const first = w(null, null);
      expect(first).toMatch(/^#variable_skew_profile: "my_skew"\s+# un-comment/m);
      expect(first).not.toMatch(/^variable_skew_profile/m);
      const again = w(first, first);
      expect(again.match(/variable_skew_profile/g)).toHaveLength(1);
      const mine = first.replace(/^#variable_skew_profile: "my_skew"/m, 'variable_skew_profile: "vc4_300"');
      const next = w(mine, first);
      expect(next).toMatch(/^variable_skew_profile: "vc4_300"/m);
      expect(next.match(/variable_skew_profile/g)).toHaveLength(1);
    });
  });

  describe('nozzle brush block (commented, the user un-comments it)', () => {
    const writeB = (disk: string | null, last: string | null, idex = false) =>
      writeTopPrinterCfg(disk, [], idex, ({ region, userPart }) =>
        mergeBlock({ sections: gen().sections, extras: [brushTemplate(idex)], extrasOld: [BRUSH_HEAD_OLD], region, last, userPart })).text;

    it('a new printer.cfg gets the switch off and the whole block commented, every position "?"', () => {
      const t = writeB(null, null);
      expect(t).toContain('variable_nozzle_wipe_enable: False');
      expect(t).toContain(`${BRUSH_HEAD}\n`);
      expect(t).toContain('#[gcode_macro _RAVEN_WIPE_CONFIG]\n#variable_scrub_pattern: "?"');
      expect(t).toMatch(/^#variable_t0_x_start: "\?"\s+# T0/m);
      expect(t).not.toContain('t1_x_start');
      expect(t).not.toMatch(/^\[gcode_macro _RAVEN_WIPE_CONFIG\]/m); // nothing live: Klipper ignores all of it
      expect(writeB(null, null, true)).toContain('#variable_t1_x_start: "?"');
    });

    it('a block the user filled in and un-commented is kept and never added again', () => {
      const first = writeB(null, null);
      const mine = first.replace('#[gcode_macro _RAVEN_WIPE_CONFIG]', '[gcode_macro _RAVEN_WIPE_CONFIG]')
        .replace('#variable_t0_x_start: "?"', 'variable_t0_x_start: -49');
      const next = writeB(mine, first);
      expect(next).toBe(mine);
      expect(next.match(/NOZZLE BRUSH/g)).toHaveLength(1);
    });

    it('a deleted block stays deleted; new app lines never land inside the block', () => {
      const first = writeB(null, null);
      const gone = first.slice(0, first.indexOf(BRUSH_HEAD)).replace(/\s*$/, '\n');
      expect(writeB(gone, first)).toBe(gone);
      // an older file (no switch line yet, block at the end): the new line goes into [gcode_macro RavenOS], above the block
      const old = first.replace(/\nvariable_nozzle_wipe_enable: .*\n/, '\n');
      const next = writeB(old, null);
      expect(next.indexOf('variable_nozzle_wipe_enable')).toBeLessThan(next.indexOf(BRUSH_HEAD));
      expect(next.match(/NOZZLE BRUSH/g)).toHaveLength(1);
    });

    it('a block written with the older first line (None placeholders) is there already: no second block', () => {
      const older = writeB(null, null).replace(BRUSH_HEAD, BRUSH_HEAD_OLD[0]!);
      const next = writeB(older, null);
      expect(next).toBe(older);
      expect(next.match(/NOZZLE BRUSH/g)).toHaveLength(1);
    });
  });

  describe('chamber heater block (commented, Q411–Q416)', () => {
    const writeC = (disk: string | null, last: string | null, sections = gen().sections) =>
      writeTopPrinterCfg(disk, [], false, ({ region, userPart }) =>
        mergeBlock({ sections, extras: [chamberTemplate(), brushTemplate(false)], extrasOld: [CHAMBER_HEAD_OLD, BRUSH_HEAD_OLD], region, last, userPart })).text;

    it('a new printer.cfg gets it all commented: only RatOS choices with the switch on, the warning with them', () => {
      const t = writeC(null, null);
      // above the brush block (user 2026-12-14: everything above the brush block is RavenOS)
      expect(t.indexOf(CHAMBER_HEAD)).toBeLessThan(t.indexOf(BRUSH_HEAD));
      expect(t.indexOf('#[gcode_macro _RAVEN_WIPE_CONFIG]')).toBeGreaterThan(t.indexOf('#variable_chamber_heater_filter_fan_speed'));
      // user 2026-12-14: only the variables, the heater's own sections are the user's (as in RatOS)
      expect(t).toMatch(/# CHAMBER HEATER \(optional\)[^\n]*\n# WARNING: a chamber heater can start a fire[^\n]*\n[^\n]*\n#\[gcode_macro RavenOS\]\n#variable_chamber_heater_enable: True {21}# Enable\/disable chamber heater control\n/);
      expect(t).not.toMatch(/heater_generic|output_pin chamber|temperature_sensor chamber|"\?"\n[^\n]*CHAMBER/);
      expect(chamberTemplate()).toHaveLength(15);
      expect(t).toMatch(/^#variable_chamber_heater_filter_fan_speed: 1\.0\s+# Filter fan speed/m);
      expect(t).not.toMatch(/^\[(heater_generic|output_pin|temperature_sensor) chamber/m);
      expect(t).not.toMatch(/^variable_chamber_heater/m);
    });

    it('un-commented and filled in: kept as it is, never added again, new app lines stay in the app\'s own section', () => {
      const first = writeC(null, null);
      const head = first.indexOf(CHAMBER_HEAD);
      const mine = first.slice(0, head) + first.slice(head).replace(/^#(\[gcode_macro RavenOS\]|variable_chamber_heater_)/gm, '$1')
        .replace('variable_chamber_heater_bed_temp: 115', 'variable_chamber_heater_bed_temp: 110');
      expect(writeC(mine, first)).toBe(mine);
      // the app adds a line to [gcode_macro RavenOS]: into its own section at the top, not the user's chamber part
      const more = gen().sections.map((s) => (s.name === 'gcode_macro RavenOS' ? { ...s, lines: [...s.lines, { key: 'variable_new_choice', value: '1' }] } : s));
      const next = writeC(mine, first, more);
      expect(next.indexOf('variable_new_choice')).toBeGreaterThan(-1);
      expect(next.indexOf('variable_new_choice')).toBeLessThan(next.indexOf(CHAMBER_HEAD));
      expect(next.match(/CHAMBER HEATER/g)).toHaveLength(1);
    });

    it('a deleted block stays deleted', () => {
      const first = writeC(null, null);
      const gone = first.slice(0, first.indexOf(CHAMBER_HEAD)) + first.slice(first.indexOf(BRUSH_HEAD));
      expect(writeC(gone, first)).toBe(gone);
    });

    it('a printer.cfg that has the brush block but no chamber block yet: the chamber block goes right above the brush block', () => {
      const withBrush = writeTopPrinterCfg(null, [], false, ({ region, userPart }) =>
        mergeBlock({ sections: gen().sections, extras: [brushTemplate(false)], region, last: null, userPart })).text;
      const next = writeC(withBrush, withBrush);
      expect(next.indexOf(CHAMBER_HEAD)).toBeGreaterThan(-1);
      expect(next.indexOf(CHAMBER_HEAD)).toBeLessThan(next.indexOf(BRUSH_HEAD));
      expect(next).toMatch(/^#variable_chamber_heater_filter_fan_speed: [^\n]*\n\n# NOZZLE BRUSH \(optional\)/m);
      expect(next.match(/NOZZLE BRUSH/g)).toHaveLength(1);
      expect(writeC(next, next)).toBe(next);
    });

    it('the earlier block (with the hardware sections) counts as there: never a second one', () => {
      const old = writeC(null, null).replace(CHAMBER_HEAD, CHAMBER_HEAD_OLD[0]!);
      const next = writeC(old, old);
      expect(next).toBe(old);
    });
  });

  it('old layout: the same lines in YOUR OWN LINES move into the block, their value wins, nothing twice', () => {
    const R = '#'.repeat(109);
    const old = `${writeTopPrinterCfg(null, [], false).text}\n${R}\n${USER_MARKER}\n### Everything below this block is yours.\n${R}\n\n[stepper_y]\nposition_max: 310\n\n[mine]\nx: 1\n`;
    const { text, notes } = write(old, old);
    expect(text.match(/position_max/g)).toHaveLength(1);
    expect(blockRegion(text)).toContain('position_max: 310');
    expect(text).toContain('[mine]\nx: 1');
    expect(text).not.toContain(USER_MARKER);
    expect(notes).toEqual([{ kind: 'moved', section: 'stepper_y', key: 'position_max', yours: '310', ours: '300' }]);
  });

  it('a section written twice (motor lines, then PID) is not mixed on the next save', () => {
    const sections = [{ name: 'extruder', lines: [{ key: 'rotation_distance', value: '4.63' }] }, { name: 'extruder', lines: [{ key: 'control', value: 'pid' }, { key: 'pid_kp', value: '1' }] }];
    const once = (disk: string | null, last: string | null) =>
      writeTopPrinterCfg(disk, [], false, ({ region, userPart }) => mergeBlock({ sections, region, last, userPart })).text;
    const first = once(null, null);
    const second = once(first, first);
    expect(second).toBe(first);
    expect(second.match(/pid_kp/g)).toHaveLength(1);
  });

  it('keeps the SAVE_CONFIG block at the end', () => {
    const old = `${writeTopPrinterCfg(null, [], false).text}\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# [extruder]\n#*# control = pid\n`;
    const { text } = write(old, old);
    expect(text.trimEnd().endsWith('#*# control = pid')).toBe(true);
  });
});

/** The 500's printer.cfg as the user laid it out (2026-12-12), cut down to this test's printer. */
function first500(): string {
  const R = '#'.repeat(109);
  return [
    R,
    '### RAVENOS PRINTER CONFIG',
    '### The include below loads RavenOS.cfg: this printer’s setup, written by the RavenOS Configurator.',
    '### Change the printer in the Configurator; put your own lines below as you need.',
    R,
    '[include RavenOS.cfg]',
    '',
    R,
    '### YOUR PRINTER',
    '### Written by the Configurator from your choices. Change any line here: the Configurator keeps your change on',
    '### the next save (its Summary lists it). A line you delete stays deleted. Pins and drivers are in RavenOS.cfg.',
    R,
    '',
    '[gcode_macro RavenOS]',
    'variable_relative_extrusion: False      # True = the slicer sends relative E (M83)',
    'variable_preheat_extruder: True         # warm the nozzle while the bed heats',
    '',
    'variable_calibrate_bed_mesh: True       # False = load the saved "ravenos" mesh',
    'variable_nozzle_priming: "primeblob"    # primeblob | primeline | False',
    'variable_start_print_park_in: "back"    # back | front | center',
    'variable_start_print_park_z_height: 50',
    'variable_end_print_park_in: "back"      # back | front | center',
    'variable_pause_print_park_in: "back"    # back | front | center',
    '',
    '[printer]',
    'max_velocity: 300',
    'max_accel: 3000',
    '',
    '[stepper_y]',
    'dir_pin: !y_dir_pin                     # remove ! to reverse this motor',
    'rotation_distance: 40                   # mm per motor turn: 40 = 20-tooth GT2 pulley, 32 = 16-tooth',
    'position_max: 300',
    'position_endstop: 300',
    '',
    '[dual_carriage]',
    'safe_distance: 55                       # closest the two toolheads may get (mm)',
    '',
    '[extruder]',
    'control: pid\t\t\t\t\t\t\t# my own PID note',
    'pid_kp: 28.413',
    '',
  ].join('\n');
}

describe('printer LED block (Q456–Q460, commented)', () => {
  it('not IDEX: the main board RGB header pin and the user\'s strip values, all commented', () => {
    const t = ledTemplate('PB0');
    expect(t[0]).toBe(LED_HEAD);
    expect(t).toContain('#[neopixel PRINTER_LED]');
    expect(t.find((l) => l.startsWith('#pin:'))).toMatch(/^#pin: PB0\s+# the main board's RGB header$/);
    expect(t.some((l) => l.startsWith('#chain_count: 20'))).toBe(true);
    expect(t.some((l) => l.startsWith('#color_order: GRB'))).toBe(true);
    expect(t.filter((l) => !l.startsWith('#'))).toEqual([]);
    // Q458: the status colours too, commented, standby orange (Q459)
    expect(t).toContain('#[gcode_macro RavenOS]');
    expect(t.filter((l) => l.startsWith('#variable_led_status_'))).toHaveLength(8);
    expect(t.some((l) => /^#variable_led_status_standby: 1\.0,0\.5,0\.0\s+#/.test(l))).toBe(true);
  });
  it('IDEX or no RGB header: pin "?" with the EXP2 example', () => {
    expect(ledTemplate(null).find((l) => l.startsWith('#pin:'))).toMatch(/^#pin: \?\s+# a free pin, e\.g\. Octopus: EXP2 connector, GND - 5V - PE15$/);
  });
});

describe('Beacon note is the last thing in printer.cfg (user 2026-12-16)', () => {
  const NOTE = ['# REMEMBER TO CALIBRATE YOUR BEACON!', '# Clean the nozzle, take the filament out, then run BEACON_RAVENOS_CALIBRATE.'];
  const save = (disk: string | null) =>
    writeTopPrinterCfg(disk, [], false, ({ region, userPart }) =>
      mergeBlock({ sections: gen().sections, tail: NOTE, tailKnown: NOTE, extras: [chamberTemplate(), brushTemplate(false), ledTemplate('PB0')], extrasOld: [CHAMBER_HEAD_OLD, BRUSH_HEAD_OLD, []], region, last: null, userPart })).text;
  const lastReal = (t: string) => t.replace(/\n#\*#[\s\S]*$/, '').trimEnd().split('\n').slice(-2);
  it('fresh file: chamber, brush and LED blocks come before the note', () => {
    const t = save(null);
    expect(lastReal(t)).toEqual(NOTE);
    expect(t.indexOf(LED_HEAD)).toBeLessThan(t.indexOf(NOTE[0]!));
  });
  it('an older file with the note in the middle: moved to the end, your own lines stay where they are', () => {
    const fresh = save(null);
    const old = fresh.replace(`${NOTE.join('\n')}\n`, '').replace(CHAMBER_HEAD, `${NOTE.join('\n')}\n\n# mine\n[filament_switch_sensor s]\nswitch_pin: PA9\n\n${CHAMBER_HEAD}`);
    expect(lastReal(old)).not.toEqual(NOTE);
    const t = save(old);
    expect(lastReal(t)).toEqual(NOTE);
    expect(t.split(NOTE[0]!)).toHaveLength(2);
    expect(t).toContain('# mine\n[filament_switch_sensor s]\nswitch_pin: PA9');
    expect(t).not.toMatch(/\n\n\n/);
    expect(save(t)).toBe(t);
  });
});

describe('printer.cfg banner layout = the user\'s reference (Q464–Q467, 2026-12-16)', async () => {
  const { readFileSync } = await import('node:fs');
  const { freshLayout } = await import('../src/printer-block.js');
  const REF = readFileSync(new URL('./fixtures/printer-300-reference.cfg', import.meta.url), 'utf8');
  const NOTE = ['# REMEMBER TO CALIBRATE YOUR BEACON!', '# Clean the nozzle, take the filament out, then run BEACON_RAVENOS_CALIBRATE. It saves and restarts Klipper by itself.'];
  const RAVENOS_300 = [
    '[printer]', 'kinematics: corexy', 'max_velocity: 300', 'max_accel: 3000', 'max_z_velocity: 30', 'max_z_accel: 50', '',
    '[stepper_x]', 'dir_pin: x_dir_pin', 'rotation_distance: 40', 'homing_speed: 50', 'position_min: -59.6', 'position_max: 357.8', 'position_endstop: -59.6', '',
    '[stepper_y]', 'dir_pin: y_dir_pin', 'rotation_distance: 40', 'homing_speed: 50', 'position_min: -14.35', 'position_max: 330', 'position_endstop: -14.35', '',
    '[stepper_z]', 'dir_pin: !z0_dir_pin', 'rotation_distance: 4', 'homing_speed: 10', 'position_min: -5', 'position_max: 300', '',
    '[stepper_z1]', 'dir_pin: !z1_dir_pin', 'rotation_distance: 4', '', '[stepper_z2]', 'dir_pin: !z2_dir_pin', 'rotation_distance: 4', '',
    '[extruder]', 'dir_pin: toolboard_t0:e_dir_pin', 'rotation_distance: 4.63', 'pressure_advance: 0.03', '',
    '[filament_switch_sensor toolhead_filament_sensor_t0]', 'switch_pin: ^toolboard_t0:PA8', 'pause_on_runout: False', '',
    '[gcode_button filament_sensor_button_t0]', 'pin: ^toolboard_t0:PA9', 'press_gcode: X', '',
  ].join('\n');
  const pid = (h: string, v: [string, string, string]) => [
    { key: 'control', value: 'pid', note: `Run command PID_CALIBRATE HEATER=${h} TARGET=XX <-- your temperature, then SAVE_CONFIG` },
    { key: 'pid_kp', value: v[0] }, { key: 'pid_ki', value: v[1] }, { key: 'pid_kd', value: v[2] },
  ];
  const sections300 = () => {
    const p = pullBlockLines(RAVENOS_300);
    const s = [printChoices({ idex: false, chamberFilter: true, beacon: true }), ...p.sections];
    s.find((x) => x.name === 'extruder')!.lines.push(...pid('extruder', ['28.413', '1.334', '151.3']));
    s.push({ name: 'heater_bed', lines: pid('heater_bed', ['22.2', '1.08', '114']) });
    return { sections: s, ravenos: p.ravenos };
  };
  const save = (disk: string | null) => {
    let notes: ReturnType<typeof mergeBlock>['notes'] = [];
    const text = writeTopPrinterCfg(disk, [], false, ({ region, userPart }) => {
      const r = mergeBlock({
        sections: sections300().sections, tail: NOTE, tailKnown: NOTE, region, last: null, userPart,
        layout: (s) => freshLayout(s, { idex: false, rgbHeader: 'PB0', cpap: [], tail: NOTE }),
        extras: [chamberTemplate(), brushTemplate(false), ledTemplate('PB0'), []], extrasOld: [CHAMBER_HEAD_OLD, BRUSH_HEAD_OLD, [], []],
      });
      notes = r.notes;
      return r;
    }).text;
    return { text, notes };
  };
  it('a new 300 comes out as the reference (sensor pins in RavenOS.cfg, "?" brush placeholders)', () => {
    const want = REF
      .split('\n').map((l) => l.replace(/\s+$/, '')).join('\n')
      .replace(/^#{108}$/m, '#'.repeat(109))
      .replace('#NOTE!', '# NOTE!')
      .replace('replace every None with your value', 'replace every "?" with your value')
      .replace('# set variable_nozzle_wipe_enable: True above.', '# set variable_nozzle_wipe_enable below to True.')
      .replace(/\[gcode_macro _RAVEN_WIPE_CONFIG\][\s\S]*?\n\n/, `${brushTemplate(false, 33).slice(3).join('\n')}\n\n`)
      .replace(/# This 300:.*\n/, '')
      .replace(/#{109}\n# +FILAMENT SENSOR\n#{109}\n[\s\S]*?(?=#{109})/, '');
    expect(save(null).text.split('\n')).toEqual(want.split('\n'));
    expect(sections300().ravenos).toContain('switch_pin: ^toolboard_t0:PA8');
    expect(sections300().ravenos).toContain('\npin: ^toolboard_t0:PA9');
  });
  it('the 300\'s own file (its sensor swap, brush values, PID) is left exactly as it is by a save', () => {
    const r = save(REF);
    expect(r.text).toBe(REF);
    expect(r.notes).toEqual([]);
  });
  it('a new line of the Configurator\'s lands in its banner group, not at the end', () => {
    const fresh = save(null).text;
    const without = fresh.replace('variable_preheat_extruder: True         # warm the nozzle while the bed heats\n', '')
      .replace('max_z_accel: 50\n', '');
    const t = save(without).text;
    expect(t).toBe(fresh);
  });
});

describe('banner layout, IDEX', async () => {
  const { freshLayout, banner } = await import('../src/printer-block.js');
  it('dual carriage with the steppers, both extruders together, LED pin "?", T1 brush lines, CPAP under its own banner', () => {
    const p = pullBlockLines(RAVENOS + '\n[extruder]\nrotation_distance: 4.6\n\n[extruder1]\nrotation_distance: 4.6\n');
    const t = freshLayout([printChoices({ idex: true, chamberFilter: false, beacon: false }), ...p.sections], { idex: true, rgbHeader: 'PB0', cpap: [0, 1].map((head) => ({ head, pin: ['PA8', 'PE5'][head]!, port: null, section: 'fan', options: [] })), tail: [] });
    const at = (s: string) => t.indexOf(s);
    expect(at(banner('STEPPER MOTORS X, Y, Z')[1]!)).toBeLessThan(at('[stepper_y]'));
    expect(at('[stepper_y]')).toBeLessThan(at('[dual_carriage]'));
    expect(at(banner('EXTRUDERS')[1]!)).toBeLessThan(at('[extruder]'));
    expect(at('[extruder]')).toBeLessThan(at('[extruder1]'));
    expect(t).toMatch(/^#pin: \?\s+# a free pin/m);
    expect(t).toContain('#variable_t1_x_start: "?"');
    expect(at(banner('CPAP BLOWER')[1]!)).toBeLessThan(at('[board_pins cpap_t0]'));
    expect(t).not.toContain('RAVENOS CHAMBER FILTER');
    expect(t).not.toContain('RAVENOS BEACON');
    expect(t.split('\n').filter((l) => l.includes('un-comment'))).toEqual([expect.stringMatching(/^#variable_skew_profile/)]); // as in the reference
    expect(t.trimEnd().split('\n').at(-1)).toBe('#initial_blue: 0');
  });
});
