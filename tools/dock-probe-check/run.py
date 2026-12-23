#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""
Dock probe check (docs/design-dock-probes.md §7): RavenOS's real macros and raven_dock_probe.py in mainline Klipper's
batch mode on this PC, with dock_sim.py as the dock. No printer, no hardware. Made-up printer.

  python3 run.py <klipper folder> <klipper python> <linux MCU klipper.dict> [RavenOS]
  ONLY=<part of a name> runs only those checks
"""
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
klipper, python, mcu = sys.argv[1:4]
raven = os.path.abspath(sys.argv[4] if len(sys.argv) > 4 else os.path.join(HERE, '..', '..', '..', 'RavenOS'))

pins = iter('gpio%d' % i for i in range(2, 60))


def stepper(name, extra=''):
    return '[%s]\nstep_pin: %s\ndir_pin: %s\nenable_pin: !%s\nmicrosteps: 16\nrotation_distance: 40\n%s\n' % (
        name, next(pins), next(pins), next(pins), extra)


def axis(pin, hi, lo=0):
    return 'endstop_pin: %s\nposition_endstop: 0\nposition_min: %s\nposition_max: %s\nhoming_speed: 50' % (pin, lo, hi)


DOCK = '''[gcode_macro RavenOS]
variable_stowable_probe_position_preflight: [30, 60]
variable_stowable_probe_position_side: [13, 60]
variable_stowable_probe_position_dock: [13, 6.5]
variable_stowable_probe_position_exit: [60, 6.5]
'''


def config(level, dock=DOCK, z_offset='6.5', probe='[raven_dock_probe]\n[dock_sim]\n'):
    global pins
    pins = iter('gpio%d' % i for i in range(2, 60))
    nz = {'z_tilt': 3, 'quad_gantry_level': 4}.get(level, 1)
    out = ['[include RavenOS/ravenos.cfg]\n[mcu]\nserial: /dev/null\n[printer]\nkinematics: corexy\nmax_velocity: 300\nmax_accel: 3000\nmax_z_velocity: 20\n']
    out += [stepper('stepper_x', axis('^gpio60', 300)), stepper('stepper_y', axis('^gpio61', 300))]
    out += [stepper('stepper_z', 'endstop_pin: probe:z_virtual_endstop\nposition_min: -5\nposition_max: 300')]
    out += [stepper('stepper_z%d' % i) for i in range(1, nz)]
    out += [stepper('extruder', 'nozzle_diameter: 0.4\nfilament_diameter: 1.75\nheater_pin: gpio62\nsensor_type: Generic 3950\nsensor_pin: analog0\n'
                    'control: watermark\nmin_temp: -273\nmax_temp: 300\nmax_extrude_only_distance: 200\nmax_extrude_cross_section: 50')]
    out += ['[heater_bed]\nheater_pin: gpio63\nsensor_type: Generic 3950\nsensor_pin: analog1\ncontrol: watermark\nmin_temp: -273\nmax_temp: 120\n[fan]\npin: gpio64\n']
    out += ['[probe]\npin: ^gpio65\nx_offset: -20\ny_offset: -20\nz_offset: %s\n%s' % (z_offset, probe)]
    out += ['[bed_mesh]\nspeed: 150\nmesh_min: 20,20\nmesh_max: 270,270\nhorizontal_move_z: 20\n']
    if level == 'z_tilt':
        out += ['[z_tilt]\nz_positions: 0,0\n 150,300\n 300,0\npoints: 30,30\n 150,250\n 250,30\nhorizontal_move_z: 20\n']
    if level == 'quad_gantry_level':
        out += ['[quad_gantry_level]\ngantry_corners: -10,-10\n 310,310\npoints: 30,30\n 30,250\n 250,250\n 250,30\nhorizontal_move_z: 20\n']
    out += ['[gcode_macro RavenOS]\nvariable_homing_z_hop: 25\n', dock]
    return '\n'.join(out)


PRINT = 'START_PRINT EXTRUDER_TEMP=220 BED_TEMP=60 X0=100 Y0=100 X1=200 Y1=200'
ONE = 'TRIPS=fetch,back ATTACHED=0'
CASES = {}
for lv, cmd in (('z_tilt', 'Z_TILT_ADJUST'), ('quad_gantry_level', 'QUAD_GANTRY_LEVEL')):
    CASES['home, level, mesh: ' + lv] = (config(lv), [
        'SIM_RUN CMD="G28"', 'SIM_EXPECT %s' % ONE,
        'SIM_RUN CMD="G28 X Y"', 'SIM_EXPECT TRIPS=none',
        'SIM_RUN CMD="%s"' % cmd, 'SIM_EXPECT LOG=%s %s' % (cmd, ONE),
        'SIM_RUN CMD="BED_MESH_CALIBRATE"', 'SIM_EXPECT LOG=BED_MESH_CALIBRATE %s' % ONE])
    CASES['not homed: levelling homes first (Q690): ' + lv] = (config(lv), [
        'SIM_RUN CMD="%s"' % cmd, 'SIM_EXPECT ATTACHED=0 TRIPS=fetch,back,fetch,back LOG=G28X,G28Y,G28Z,%s' % cmd,
        'SIM_RUN CMD="%s"' % cmd, 'SIM_EXPECT LOG=%s %s' % (cmd, ONE)])
    CASES['print start fetches once for level + mesh: ' + lv] = (config(lv), [
        'SIM_RUN CMD="%s"' % PRINT, 'SIM_EXPECT ATTACHED=0 TRIPS=fetch,back,fetch,back LOG=G28X,G28Y,G28Z,%s,G28Z,BED_MESH_CALIBRATE' % cmd])
Z = config('z_tilt')
CASES['print start without levelling, saved mesh only: no extra trip'] = (
    config('none') + '\n[gcode_macro RavenOS]\nvariable_calibrate_bed_mesh: False\n',
    ['SIM_RUN CMD="%s"' % PRINT, 'SIM_EXPECT %s' % ONE])
CASES['by hand: fetch, accuracy, put back'] = (Z, [
    'SIM_RUN CMD="G28"', 'SIM_EXPECT %s' % ONE,
    'SIM_RUN CMD="PROBE" ERROR="run DEPLOY_PROBE first"',
    'SIM_RUN CMD="DEPLOY_PROBE"', 'SIM_EXPECT TRIPS=fetch ATTACHED=1',
    'SIM_RUN CMD="DEPLOY_PROBE" ERROR="already on the toolhead"',
    'G1 X150 Y150 F6000', 'SIM_RUN CMD="PROBE_ACCURACY SAMPLES=2"', 'G1 Z25 F600', 'SIM_EXPECT TRIPS=none ATTACHED=1',
    'SIM_RUN CMD="STOW_PROBE"', 'SIM_EXPECT TRIPS=back ATTACHED=0',
    'SIM_RUN CMD="STOW_PROBE" ERROR="can\'t be put back"',
    'G1 X150 Y150 F6000', 'SIM_RUN CMD="PROBE_ACCURACY SAMPLES=2"', 'SIM_EXPECT %s' % ONE])
CASES['calibration: paper test with the probe back in the dock'] = (Z, [
    'SIM_RUN CMD="PROBE_CALIBRATE"', 'SIM_EXPECT TRIPS=fetch,back,fetch,back ATTACHED=0', 'SIM_RUN CMD="ABORT"',
    'SIM_RUN CMD="PROBE_CALIBRATE"', 'SIM_EXPECT %s' % ONE, 'SIM_RUN CMD="TESTZ Z=-0.1"', 'SIM_RUN CMD="ACCEPT"'])
CASES['already on the toolhead: stops before moving (Q239)'] = (Z, [
    'SIM_SET ATTACHED=1', 'SIM_RUN CMD="G28" ERROR="already on the toolhead"', 'SIM_EXPECT TRIPS=none LOG='])
CASES['not picked up'] = (Z, ['SIM_SET FAULT=nopickup', 'SIM_RUN CMD="G28" ERROR="wasn\'t picked up"', 'SIM_EXPECT LOG=G28X,G28Y'])
CASES['not put back'] = (Z, ['SIM_SET FAULT=nostow', 'SIM_RUN CMD="G28" ERROR="still on the toolhead after"'])
CASES['lost halfway in a print start; next homing is a fresh start'] = (Z, [
    'SIM_RUN CMD="G28"', 'SIM_EXPECT', 'SIM_SET FAULT=lost', 'SIM_RUN CMD="%s" ERROR="triggered prior"' % PRINT,
    'SIM_SET FAULT=none ATTACHED=1', 'SIM_RUN CMD="G28" ERROR="already on the toolhead"',
    'SIM_SET ATTACHED=0', 'SIM_EXPECT', 'SIM_RUN CMD="G28"', 'SIM_EXPECT %s' % ONE])
CASES['dock not entered: Z stops, X and Y home'] = (config('z_tilt', dock=''), [
    'SIM_RUN CMD="G28" ERROR="variable_stowable_probe_position_preflight"', 'SIM_RUN CMD="G28 X Y"', 'G1 X13 Y20 F6000',
    'SIM_RUN CMD="DEPLOY_PROBE" ERROR="dock position"'])
CASES['z_offset still 0: START_PRINT stops before anything (Q241)'] = (config('z_tilt', z_offset='0'), [
    'SIM_RUN CMD="%s" ERROR="PROBE_CALIBRATE"' % PRINT, 'SIM_EXPECT TRIPS=none LOG='])
# no dock: Microprobe's pin goes out and in through Klipper's own steps
MICRO = ('deactivate_on_each_sample: False\nactivate_gcode:\n  SET_PIN PIN=probe_enable VALUE=1\n  G4 P500\n'
         'deactivate_gcode:\n  SET_PIN PIN=probe_enable VALUE=0\n[output_pin probe_enable]\npin: gpio66\nvalue: 0\n[dock_sim]\n')
CASES['Microprobe (no dock)'] = (config('z_tilt', dock='', z_offset='1', probe=MICRO), ['G28', 'Z_TILT_ADJUST', 'G28 Z', 'BED_MESH_CALIBRATE', PRINT])
CASES['Microprobe (no dock), not homed: Z tilt homes first (Q690)'] = (config('z_tilt', dock='', z_offset='1', probe=MICRO), ['Z_TILT_ADJUST'])

# RatOS's slicer profiles (macros/slicer.cfg): the exact lines, in Klipper itself. An unknown command is a failure.
sys.path.insert(0, os.path.join(HERE, '..', 'macro-check'))
import slicers  # noqa: E402
CHECK = ('''
[gcode_macro CHECK_PRINT]
gcode:
  {% if printer.gcode_move.absolute_extrude|string != params.ABS or printer.heater_bed.target != 60 or printer.extruder.target != 230 %}
    {action_raise_error("wrong after START_PRINT: %s %s %s" % (printer.gcode_move.absolute_extrude, printer.heater_bed.target, printer.extruder.target))}
  {% endif %}
[gcode_macro CHECK_LAYER]
gcode:
  {% if printer.print_stats.info.current_layer|string != params.LAYER %}
    {action_raise_error("layer %s, not %s" % (printer.print_stats.info.current_layer, params.LAYER))}
  {% endif %}
''')
for s_name, s_text in slicers.SINGLE.items():
    layers = []
    for n in (2, 3):
        layers += slicers.fill('\n'.join((slicers.LAYER, slicers.BETWEEN, slicers.FILAMENT)), layer=n).split('\n')
        layers += ['CHECK_LAYER LAYER=%d' % n] if 'TOTAL_LAYER_COUNT' in s_text else []
    CASES['RatOS profile: ' + s_name] = (
        config('z_tilt', dock='', z_offset='1', probe=MICRO) + CHECK,
        slicers.fill(s_text).split('\n') + ['CHECK_PRINT ABS=%s' % (s_name != 'SuperSlicer')] + layers
        + ['START_FEATURE FEATURE="Internal infill"', 'END_FEATURE FEATURE="Internal infill"', 'END_PRINT'])

# The user's own steps in Klipper itself, with a probe from a dock: one trip for level + mesh, the print area still used
STEPS = ''.join('[gcode_macro _USER_%s]\ngcode:\n  M118 {params.BED_TEMP|default("-")}\n  G91\n' % n for n in (
    'START_PRINT', 'START_PRINT_BEFORE_HOMING', 'START_PRINT_AFTER_HEATING_BED', 'START_PRINT_BED_MESH', 'START_PRINT_PARK',
    'START_PRINT_AFTER_HEATING_EXTRUDER', 'END_START_PRINT', 'END_PRINT_BEFORE_HEATERS_OFF', 'END_PRINT_AFTER_HEATERS_OFF',
    'END_PRINT_PARK', 'END_PRINT_FINISHED'))
MESH = ('[gcode_macro CHECK_MESH]\ngcode:\n  {% if printer.bed_mesh.mesh_min[0]|float < 90 or printer.bed_mesh.mesh_max[0]|float > 210 %}\n'
        '    {action_raise_error("mesh isn\'t the print area: %s" % printer.bed_mesh.mesh_min|string)}\n  {% endif %}\n')
CASES["the user's own steps, dock probe"] = (config('z_tilt') + '\n' + STEPS + MESH, [
    'SIM_RUN CMD="%s"' % PRINT, 'SIM_EXPECT ATTACHED=0 TRIPS=fetch,back,fetch,back LOG=G28X,G28Y,G28Z,Z_TILT_ADJUST,G28Z,BED_MESH_CALIBRATE',
    'CHECK_MESH', 'END_PRINT'])

# Heat soak switch (macros/heat-soak.cfg, raven_heat_soak.py): real waits, so short ones
def soak(sec):
    return config('z_tilt', dock='', z_offset='1', probe=MICRO) + (
        '\n[gcode_macro RavenOS]\nvariable_bed_heat_soak_time: %s\n[gcode_macro CHECK_SOAK]\ngcode:\n'
        '  {%% if printer["output_pin heat_soak"].value != params.ON|float or printer["raven_heat_soak"].time_left != 0\n'
        '    or (printer.display_status.message or "") != "" or printer.configfile.settings["output_pin heat_soak"].pwm %%}\n'
        '    {action_raise_error("switch: %%s" %% printer["output_pin heat_soak"].value)}\n  {%% endif %%}\n' % sec)


SOAK = 'SIM_RUN CMD="_RAVEN_BED_SOAK" '
CASES['heat soak: never switched, no time set = off'] = (soak(0), ['CHECK_SOAK ON=0', 'M140 S60', SOAK + 'MAX=0.5'])
CASES['heat soak: time in printer.cfg = on, as RatOS; not without a bed temperature'] = (soak(2), [
    'CHECK_SOAK ON=1', SOAK + 'MAX=0.5', 'M140 S60', SOAK + 'MIN=1.9 MAX=3', 'CHECK_SOAK ON=1'])
CASES['heat soak: in a whole print start'] = (soak(3), ['SIM_RUN CMD="%s" MIN=2.9' % PRINT, 'END_PRINT'])
CASES['heat soak: Mainsail switches it off during the soak'] = (soak(30), [
    'M140 S60', 'SIM_LATER AFTER=1 CMD="SET_PIN PIN=heat_soak VALUE=0.00"', SOAK + 'MIN=0.9 MAX=3', 'CHECK_SOAK ON=0'])
CASES['heat soak: KlipperScreen switches it off during a print start'] = (soak(30), [
    'SIM_LATER AFTER=2 CMD="SET_PIN PIN=heat_soak VALUE=0"', 'SIM_RUN CMD="%s" MAX=20' % PRINT, 'CHECK_SOAK ON=0'])
CASES['heat soak: the USE_NO_HEATSOAK button during the soak'] = (soak(30), [
    'M140 S60', 'SIM_LATER AFTER=1 CMD="USE_NO_HEATSOAK"', SOAK + 'MAX=3', 'CHECK_SOAK ON=0'])
CASES['after a restart: still off'] = (soak(30), ['CHECK_SOAK ON=0', 'M140 S60', SOAK + 'MAX=0.5', 'SET_PIN PIN=heat_soak VALUE=1'])
CASES['after a restart: still on'] = (soak(0), ['CHECK_SOAK ON=1', 'RESET_HEATSOAK_SETTINGS', 'CHECK_SOAK ON=0', 'USE_FIXED_HEATSOAK DURATION=0.05',
                                               'CHECK_SOAK ON=1', 'M140 S60', SOAK + 'MIN=2.9 MAX=4', 'RESET_HEATSOAK_SETTINGS'])
CASES['after a restart: reset = what printer.cfg says'] = (soak(0), ['CHECK_SOAK ON=0', 'HEATSOAK_SETTINGS'])

# Sensorless homing (macros/homing.cfg, raven_sensorless.py): TMC2209 on X, TMC5160 on Y, a Y motor with less current than asked
def sensorless():
    t = config('z_tilt', dock='', z_offset='1', probe=MICRO)
    t = t.replace('endstop_pin: ^gpio60', 'endstop_pin: tmc2209_stepper_x:virtual_endstop\nhoming_retract_dist: 0')
    t = t.replace('endstop_pin: ^gpio61', 'endstop_pin: tmc5160_stepper_y:virtual_endstop\nhoming_retract_dist: 0')
    return t + ('\n[tmc2209 stepper_x]\nuart_pin: gpio70\nrun_current: 1.2\nsense_resistor: 0.11\ndiag_pin: ^gpio60\ndriver_SGTHRS: 128\n'
                '[tmc5160 stepper_y]\ncs_pin: gpio71\nspi_software_sclk_pin: gpio72\nspi_software_mosi_pin: gpio73\nspi_software_miso_pin: gpio74\n'
                'run_current: 0.7\nsense_resistor: 0.075\ndiag1_pin: ^!gpio61\ndriver_SGT: 0\n[sensorless_sim]\n'
                '[gcode_macro RavenOS]\nvariable_sensorless_x_current: 0.5\nvariable_sensorless_y_current: 0.9\n')


NORMAL = 'SIM_CURRENT X=1.2 Y=0.7 ACCEL=3000'
CASES['sensorless: low current and acceleration while homing, normal after'] = (sensorless(), [
    NORMAL, 'SIM_RUN CMD="G28"', 'SIM_HOMED LOG=x:0.5/0.5/1000,y:0.9/0.7/1000', NORMAL])
CASES['sensorless: homing fails, the normal current still comes back'] = (sensorless(), [
    'SIM_FAIL AXIS=x', 'SIM_RUN CMD="G28" ERROR="No trigger"', NORMAL, 'SIM_FAIL AXIS=y', 'SIM_RUN CMD="G28" ERROR="No trigger"', NORMAL,
    'SIM_FAIL AXIS=-'] + ['SIM_RUN CMD="G28"', NORMAL] * 5)
CASES['sensorless: a whole print start'] = (sensorless(), ['SIM_RUN CMD="%s"' % PRINT, NORMAL, 'END_PRINT'])

# Priming on a bed that leans 0.1 mm per 100 mm in X and 0.2 in Y: the nozzle's real height over the bed, mesh included
PRIMED = ['SIM_BED X=0.001 Y=0.002', 'SIM_RUN CMD="G28"', 'SIM_EXPECT', 'SIM_RUN CMD="%s"' % PRINT, 'SIM_PRIMED AT=270,20 PUSH=28']
CASES['prime height: the mesh covers only the print'] = (config('none', dock='', z_offset='1', probe=MICRO), PRIMED + ['END_PRINT'])
CASES['prime height: the whole bed is meshed'] = (config('none', dock='', z_offset='1', probe=MICRO), PRIMED[:3] + [
    'SIM_RUN CMD="START_PRINT EXTRUDER_TEMP=220 BED_TEMP=60"', PRIMED[-1]])
CASES['prime height: probe from a dock, no extra trip'] = (config('none'), PRIMED + ['SIM_EXPECT ATTACHED=0 TRIPS=fetch,back LOG=BED_MESH_CALIBRATE'])
CASES['prime blob: 0.6 nozzle, 63 mm in one push'] = (
    config('none', dock='', z_offset='1', probe=MICRO).replace('nozzle_diameter: 0.4', 'nozzle_diameter: 0.6'), PRIMED[:-1] + ['SIM_PRIMED AT=270,20 PUSH=63'])
CASES['prime blob: the extruder allows less, stops before anything'] = (
    config('none', dock='', z_offset='1', probe=MICRO).replace('max_extrude_only_distance: 200', 'max_extrude_only_distance: 20'), [
        'SIM_RUN CMD="%s" ERROR="28 mm of filament in one push"' % PRINT])
CASES['cold pull'] = (config('none', dock='', z_offset='1', probe=MICRO), [
    'SIM_RUN CMD="COLD_PULL"', 'SIM_RUN CMD="COLD_PULL EXTRUSION_TEMP=100" ERROR="lowest extrude"'])

# RatOS's smaller settings and commands, LEDs (docs/design-ratos-parity.md §5)
def small(own='', more=''):
    return config('z_tilt', dock='', z_offset='1', probe=MICRO) + '\n[gcode_macro RavenOS]\n' + own + more + (
        '\n[neopixel nozzle_led_t0]\npin: gpio80\ncolor_order: GRB\n[gcode_macro CHECK]\ngcode:\n'
        '  {% if not (params.OK|lower == "true") %}{action_raise_error("%s" % params.WHAT)}{% endif %}\n'
        '[gcode_macro CHECK_TARGET]\ngcode:\n  CHECK WHAT=target_{printer.extruder.target} OK={printer.extruder.target == params.T|float}\n'
        '[gcode_macro CHECK_LED]\ngcode:\n  {% set c = printer["neopixel nozzle_led_t0"].color_data[0] %}\n'
        '  CHECK WHAT=led_{c[0]}_{c[1]}_{c[2]} OK={"%s,%s,%s" % (c[0], c[1], c[2]) == params.C}\n'
        '[gcode_macro CHECK_MESH_NAME]\ngcode:\n  CHECK WHAT=mesh_{printer.bed_mesh.profile_name} OK={printer.bed_mesh.profile_name == params.N}\n')


CASES['homing order: Y first (Q251)'] = (config('none') + '\n[gcode_macro RavenOS]\nvariable_home_y_first: True\n', ['SIM_RUN CMD="G28"', 'SIM_EXPECT LOG=G28Y,G28X,G28Z'])
CASES['temperature offset, LEDs, mesh and skew profile in a print'] = (
    small('variable_temperature_offset: 7\nvariable_bed_mesh_profile: "mine"\nvariable_skew_profile: "pla"\nvariable_start_print_park_x: 40\n',
          '[skew_correction pla]\nxy_skew: 0.001\nxz_skew: 0\nyz_skew: 0\n'),
    ['G28', 'CHECK_LED C=1.0,1.0,1.0', PRINT, 'CHECK_TARGET T=227', 'CHECK_MESH_NAME N=mine', 'PAUSE', 'CHECK_LED C=0.0,1.0,1.0', 'RESUME',
     'CHECK_TARGET T=227', 'CHECK_LED C=1.0,1.0,1.0', 'M104 S0', 'CHECK_TARGET T=0', 'END_PRINT', 'CHECK_LED C=1.0,0.5,0.0'])
for yf in ('False', 'True'):
    CASES['motors off, home again with mesh and skew still on, Y first: ' + yf] = (small(
        'variable_home_y_first: %s\n' % yf, '[skew_correction pla]\nxy_skew: 0.01\nxz_skew: 0.01\nyz_skew: 0.01\n'), [
        'SIM_BED X=0.001 Y=0.002', 'G28', 'BED_MESH_CALIBRATE', 'SKEW_PROFILE LOAD=pla', 'M84', 'G28', 'M84', 'G28 X', 'G28 Y', 'G28 Z', 'CHECK_MESH_NAME N=default'])
CASES['skew profile that does not exist: prints without'] = (small('variable_skew_profile: "gone"\n'), [PRINT, 'END_PRINT'])
CASES['small commands'] = (small(), [
    'MAYBE_HOME X=1', 'MAYBE_HOME ABL=1', 'CALIBRATE_ADAPTIVE_MESH X0=100 Y0=100 X1=200 Y1=200 PROFILE=area', 'CHECK_MESH_NAME N=area',
    'CALIBRATE_ADAPTIVE_MESH', 'PROBE_FOR_PRIMING', 'CALIBRATE_BED_MESH', 'INITIALIZE_PA_TUNING',
    'SET_CENTER_KINEMATIC_POSITION', 'G28 Z', 'MAYBE_HOME', 'M84',
    'SET_CENTER_KINEMATIC_POSITION', PRINT, 'END_PRINT'])
CASES['tip forming'] = (small('variable_enable_unload_tip_forming: True\nvariable_purge_before_unload: 10\n'), ['UNLOAD_FILAMENT', 'LOAD_FILAMENT'])

# An IDEX with a VAOC switch, in Klipper itself (one Z step here = 0.0125 mm)
def idex(own='', kin='hybrid_corexy', saved=(-0.12, -2, -1.88)):
    t = config('z_tilt', dock='', z_offset='1', probe=MICRO).replace('kinematics: corexy', 'kinematics: ' + kin).replace('[fan]\npin: gpio64\n', '')
    t = t.replace('position_endstop: 0\nposition_min: 0\nposition_max: 300', 'position_endstop: -60\nposition_min: -60\nposition_max: 300', 1)
    t = t.replace('position_endstop: 0\nposition_min: 0\nposition_max: 300', 'position_endstop: 0\nposition_min: 0\nposition_max: 335', 1)
    t = t.replace('position_min: -5\n', 'position_min: -7\n')
    one = t[t.index('[extruder]'):]
    one = one[:one.index('[heater_bed]')].replace('[extruder]', '[extruder1]').replace('gpio62', 'gpio82').replace('analog0', 'analog2')
    for a, b in zip(('step_pin', 'dir_pin', 'enable_pin'), ('gpio83', 'gpio84', '!gpio85')):
        one = '\n'.join('%s: %s' % (a, b) if l.startswith(a + ':') else l for l in one.split('\n'))
    return t + '\n' + one + (
        '[dual_carriage]\naxis: x\nstep_pin: gpio86\ndir_pin: gpio87\nenable_pin: !gpio88\nmicrosteps: 16\nrotation_distance: 40\nendstop_pin: ^gpio89\n'
        'position_endstop: 360\nposition_min: 0\nposition_max: 360\nhoming_speed: 50\nsafe_distance: 55\n'
        '[fan_generic part_fan_t0]\npin: gpio64\n[fan_generic part_fan_t1]\npin: gpio90\n[raven_nozzle_probe]\npin: ^gpio91\nx_offset: 37.5\nz_offset: -7\n'
        '[include RavenOS/macros/idex/*.cfg]\n[save_variables]\nfilename: ~/printer_data/config/ravenos-variables.cfg\n[gcode_macro T0]\nvariable_has_oozeguard: True\n'
        '[gcode_macro T1]\nvariable_has_oozeguard: True\n[neopixel nozzle_led_t0]\npin: gpio80\n[neopixel nozzle_led_t1]\npin: gpio81\n'
        '[gcode_macro RavenOS]\nvariable_vaoc_camera_x: 112.5\nvariable_vaoc_camera_y: 330\nvariable_vaoc_camera_z: 10\n' + own +
        '[gcode_macro CHECK_Z]\ngcode:\n  {% set z = printer.save_variables.variables.idex_zoffset %}\n'
        '  {% if (z - params.Z|float)|abs > 0.0126 or printer.gcode_move.homing_origin.z|abs > 0.001 %}{action_raise_error("T1 Z offset %s, origin %s" % (z, printer.gcode_move.homing_origin.z))}{% endif %}\n'
        '[gcode_macro CHECK_TARGETS]\ngcode:\n  {% if [printer.extruder.target, printer.extruder1.target] != [params.A|float, params.B|float] %}{action_raise_error("targets %s %s" % (printer.extruder.target, printer.extruder1.target))}{% endif %}\n')


def known(z, t0, t1):  # _RAVEN_IDEX_SETUP: batch mode is faster than its start-up timer
    return ['_RAVEN_IDEX_SETUP'] + ['SAVE_VARIABLE VARIABLE=%s VALUE=%s' % kv for kv in (
        ('idex_zoffset', z), ('vaoc_switch_t0_x', 150), ('vaoc_switch_t0_y', 330), ('vaoc_switch_t1_x', 151), ('vaoc_switch_t1_y', 330),
        ('vaoc_switch_t0_z', t0), ('vaoc_switch_t1_z', t1), ('vaoc_xy_done', True), ('vaoc_z_done', True))] + ['_RAVEN_VAOC_DONE']  # Q622


TWO = ('START_PRINT EXTRUDER_TEMP=220,240 EXTRUDER_OTHER_LAYER_TEMP=215,235 BED_TEMP=60 INITIAL_TOOL=0 X0=100 Y0=100 X1=200 Y1=200 '
       'TOTAL_TOOLSHIFTS=2 USED_TOOLS=0,1 MIN_X=100 MAX_X=200 FIRST_X=110 FIRST_Y=110')
for kin in ('hybrid_corexy', 'raven_hybrid_corexy'):
    CASES["IDEX: T1's height on the switch, two-colour print, " + kin] = (idex(kin=kin), known(-0.12, -2, -1.88) + [
        TWO, 'CHECK_Z Z=-0.15', 'CHECK_TARGETS A=220 B=240', 'G1 X110 Y110 Z0.2 F6000', 'T1 X120 Y120', 'G1 X130 E1 F1200', 'T0 X110 Y110', 'END_PRINT', 'CHECK_Z Z=-0.15'])
CASES["IDEX: T1's height more than 0.2 mm off stops the print"] = (idex(), known(0.3, -2, -1.88) + [
    'SIM_RUN CMD="%s" ERROR="Clean both nozzles"' % TWO, 'CHECK_Z Z=0.3', 'G28'])
CASES['IDEX: switched off, the saved height counts'] = (idex('variable_auto_z_offset_calibration: False\n'), known(0.3, -2, -1.88) + [TWO, 'CHECK_Z Z=0.3', 'END_PRINT'])
# Q638: the endstops the saved VAOC spots belong to (this printer: X -60, T1 360, Y 0). Batch mode is faster than the start-up timer.
CHECK_SPOTS = ('[gcode_macro CHECK_SPOTS]\ngcode:\n  {% set v = printer.save_variables.variables %}\n'
               '  {% if (v.idex_ycontrolpoint - params.Y|float)|abs > 0.0001 or (v.idex_xoffset - params.OFF|float)|abs > 0.0001 or v.vaoc_endstops != [-60.0, 360.0, 0.0] %}'
               '{action_raise_error("spots Y %s offset %s record %s" % (v.idex_ycontrolpoint, v.idex_xoffset, v.vaoc_endstops))}{% endif %}\n')
SPOTS_SAVED = ['_RAVEN_IDEX_SETUP'] + ['SAVE_VARIABLE VARIABLE=%s VALUE=%s' % kv for kv in (
    ('idex_xcontrolpoint', 112.5), ('idex_ycontrolpoint', 330), ('idex_zcontrolpoint', 10), ('idex_xoffset', -5.5), ('idex_yoffset', -0.1))]
CASES['IDEX: Y endstop changed by 1.8 mm, the saved VAOC spots follow once (Q638)'] = (idex(CHECK_SPOTS), SPOTS_SAVED + [
    'SAVE_VARIABLE VARIABLE=vaoc_endstops VALUE=[-60.0,360.0,-1.8]', '_RAVEN_VAOC_ENDSTOPS MODE=boot', 'CHECK_SPOTS Y=331.8 OFF=-5.5',
    '_RAVEN_VAOC_ENDSTOPS MODE=boot', 'CHECK_SPOTS Y=331.8 OFF=-5.5'])
CASES['IDEX: T0 X endstop changed by 1 mm moves T1 offset; over 5 mm VAOC stops before moving (Q638)'] = (idex(CHECK_SPOTS), SPOTS_SAVED + [
    'SAVE_VARIABLE VARIABLE=vaoc_endstops VALUE=[-61.0,360.0,0.0]', '_RAVEN_VAOC_ENDSTOPS MODE=boot', 'CHECK_SPOTS Y=330 OFF=-4.5',
    'SAVE_VARIABLE VARIABLE=vaoc_endstops VALUE=[-60.0,360.0,-7.0]', '_RAVEN_VAOC_ENDSTOPS MODE=boot',
    'SIM_RUN CMD="RAVEN_VAOC_START" ERROR="more than 5 mm"', '_RAVEN_VAOC_ENDSTOPS_ADJUST', 'CHECK_SPOTS Y=337 OFF=-4.5'])
CASES['IDEX: copy mode temperatures, made-up position'] = (idex(), known(-0.12, -2, -1.88) + [
    'G28', 'IDEX_COPY', 'M104 S205', 'CHECK_TARGETS A=205 B=205', 'IDEX_SINGLE', 'T1', 'SET_CENTER_KINEMATIC_POSITION', 'G28', 'T1', 'T0', 'M84'])

# The Beacon: saved Z offset, calibration, nozzle touch options, and on an IDEX only the tool with the probe probes
# (raven_probe.py, docs/design-ratos-parity.md §6a). beacon_sim.py stands in for the Beacon's own module.
# A scan compensation mesh as RatOS saves it (its field names): every Beacon test printer has one unless comp=False (Q260)
RATOS_COMP = ('#*#\n#*# [bed_mesh compensation_bed_60C]\n#*# version = 1\n#*# points =\n'
              + ''.join('#*# \t%s\n' % ', '.join('%.6f' % (0.01 * ((i + j) % 2)) for i in range(4)) for j in range(4))
              + '#*# x_count = 4\n#*# y_count = 4\n#*# mesh_x_pps = 2\n#*# mesh_y_pps = 2\n#*# algo = bicubic\n#*# tension = 0.2\n'
              '#*# min_x = 40.0\n#*# max_x = 270.0\n#*# min_y = 40.0\n#*# max_y = 270.0\n#*# ratos_mesh_version = 1\n'
              '#*# ratos_bed_temp = 60.0\n#*# ratos_mesh_kind = compensation\n#*# ratos_beacon_probe_method = cotemporal_point_by_point\n'
              '#*# ratos_notes = made by RatOS\n#*# ratos_chamber_temp = 0.0\n#*# ratos_proximity_mesh_bounds = (40.0, 40.0, 270.0, 270.0)\n')


def beacon(t, own='', saved='', comp=True):
    t = t.replace('[probe]\n', '[beacon]\ncontact_max_hotend_temperature: 275\n').replace('z_offset: 1\n', 'z_offset: 2\n')
    return t + '\n[gcode_macro RavenOS]\nvariable_bed_size: [300, 300]\n' + own + (
        '\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.\n#*#\n'
        '#*# [beacon model default]\n#*# model_offset = 0.0\n' + saved + (RATOS_COMP if comp else ''))


def one(own='', saved='#*#\n#*# [raven_probe]\n#*# z_offset = -0.03000\n', comp=True, offset=None):
    t = config('z_tilt', dock='', z_offset='1', probe=MICRO)
    if offset:
        t = t.replace('x_offset: -20\ny_offset: -20', 'x_offset: %s\ny_offset: %s' % offset)
    return beacon(t, own, saved, comp)


SAVE = 'Z_OFFSET_APPLY_PROBE'
CASES['Beacon: saved Z offset in a print, only the own adjustment is saved'] = (one(), [
    PRINT, 'SIM_ORIGIN Z=0', 'SET_GCODE_OFFSET Z_ADJUST=0.01 MOVE=1', SAVE, 'SAVE_CONFIG', 'SIM_SAVED TEXT="z_offset = -0.02000"', 'SIM_ORIGIN Z=0.01',
    'M104 S270', 'SIM_ORIGIN Z=0.04', 'SAVE_CONFIG', 'SIM_SAVED TEXT="z_offset = -0.02000"', 'END_PRINT', 'SIM_ORIGIN Z=0.01', SAVE, 'SAVE_CONFIG',
    'SIM_SAVED TEXT="z_offset = -0.02000"', 'SET_GCODE_OFFSET Z=0', SAVE + ' CLEAR=1', 'SAVE_CONFIG', 'SIM_SAVED TEXT="z_offset = 0.00000"'])
CASES['Beacon: without the nozzle touch at print start its own command saves'] = (
    one('variable_beacon_contact_start_print_true_zero: False\n', ''), [PRINT, 'SIM_ORIGIN Z=0', 'SET_GCODE_OFFSET Z=-0.1', SAVE, 'SAVE_CONFIG', 'SIM_SAVED TEXT="[beacon]"',
                                                                      'SIM_SAVED TEXT="z_offset = 2.100"', 'SIM_ORIGIN Z=-0.1'])
ALL = 'touch|touch|Z_TILT_ADJUST:%s|touch'
CASES['Beacon: full calibration'] = (one(saved=''), [
    'SIM_TOUCH GROWTH=0.07', 'SIM_SURFACE TILT_X=0.001 ERR=0.03', 'BEACON_RAVENOS_CALIBRATE',
    'SIM_USED LOG="%s|touch|Z_TILT_ADJUST:proximity:5|touch"' % (ALL % 'proximity:5'), 'CHECK_GROWN G=0.07',
    'SIM_SAVED TEXT="[beacon model default]"', 'SIM_SAVED TEXT="[bed_mesh compensation_bed_85C]"', 'SIM_COMP MADE=compensation_bed_85C COUNT=2'])
CASES['Beacon: full calibration'] = (CASES['Beacon: full calibration'][0].replace('\n#*# <', (
    '\n[gcode_macro CHECK_GROWN]\ngcode:\n  {% if (printer.save_variables.variables.nozzle_expansion_coefficient_t0 - params.G|float)|abs > 0.0001 or printer.extruder.target != 0 %}'
    '{action_raise_error("growth")}{% endif %}\n\n#*# <'), 1), CASES['Beacon: full calibration'][1])
CASES['Beacon: a calibration that fails switches the heaters off and lifts'] = (
    one('[gcode_macro CHECK_OFF]\ngcode:\n  {% if printer.extruder.target != 0 or printer.toolhead.position.z < 14.9 %}{action_raise_error("still hot or low")}{% endif %}\n'), [
        'SIM_TOUCH GROWTH=-0.07', 'SIM_RUN CMD="BEACON_CALIBRATE_NOZZLE_TEMP_OFFSET" ERROR="can\'t be right"', 'CHECK_OFF',
        'SIM_TOUCH GROWTH=0.07 LATENCY=7', 'SIM_RUN CMD="BEACON_RAVENOS_CALIBRATE" ERROR="needs 6 or less"', 'CHECK_OFF', 'BEACON_POKE_TEST', 'BEACON_FINAL_CALIBRATION FORCE=1'])
# Scan compensation (docs/design-scan-compensation.md): made from a made-up bed, used at print start, RatOS's mesh too
CHECK_OFF = ('[gcode_macro CHECK_OFF]\ngcode:\n  {% if printer.extruder.target != 0 or printer.heater_bed.target != 0 %}'
             '{action_raise_error("still hot")}{% endif %}\n')
MAKE = ['SIM_SURFACE TILT_X=0.001 TILT_Y=-0.0005 ERR=0.03', 'BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=60', 'CHECK_OFF',
        'SIM_SAVED TEXT="[bed_mesh compensation_bed_60C]"', 'SIM_SAVED TEXT="raven_mesh_kind = compensation"',
        'SIM_COMP MADE=compensation_bed_60C COUNT=1 MATCH=0.016', PRINT, 'SIM_COMP KIND=compensated USED=compensation_bed_60C', 'END_PRINT']
CASES["Beacon: RatOS's compensation mesh is used at print start"] = (one(), [
    PRINT, 'SIM_COMP KIND=compensated USED=compensation_bed_60C', 'SIM_RUN CMD="BEACON_APPLY_SCAN_COMPENSATION" ERROR="already has it"', 'END_PRINT',
    '_TEST_COMPENSATION_MESH_AUTO_SELECTION BED_TEMP=100'])
CASES['Beacon: no compensation mesh yet, the print stops before anything moves (Q260)'] = (one(comp=False), [
    'SIM_RUN CMD="%s" ERROR="no scan compensation mesh yet"' % PRINT, 'SIM_USED LOG=""'])
CASES['Beacon: scan compensation switched off'] = (one('variable_beacon_scan_compensation_enable: False\n', comp=False), [
    PRINT, 'SIM_COMP KIND=measured', 'END_PRINT'])
CASES['Beacon: bed 40 °C away from the compensation mesh: warning; set as error: stops (Q261)'] = (one(), [
    PRINT.replace('BED_TEMP=60', 'BED_TEMP=100'), 'SIM_COMP KIND=compensated USED=compensation_bed_60C', 'END_PRINT',
    'SET_GCODE_VARIABLE MACRO=RavenOS VARIABLE=beacon_scan_compensation_bed_temp_mismatch_is_error VALUE=True',
    'SIM_RUN CMD="%s" ERROR="Stopped"' % PRINT.replace('BED_TEMP=60', 'BED_TEMP=100')])
CASES['Beacon: touch mesh: no scan compensation needed'] = (one('variable_beacon_contact_bed_mesh: True\n', comp=False), [
    PRINT, 'SIM_COMP KIND=measured', 'END_PRINT'])
CASES['Beacon: make one point by point (Beacon on the diagonal), then print with it'] = (one(CHECK_OFF, comp=False), MAKE)
for off in (('0', '-25'), ('25', '0')):
    CASES['Beacon: make one in rows lined up with the Beacon at %s, %s' % off] = (one(CHECK_OFF, comp=False, offset=off), MAKE)
CASES['Beacon: dirty nozzle: nothing saved, heaters off'] = (one(CHECK_OFF, comp=False), [
    'SIM_SURFACE ERR=0.03 DIRTY_EVERY=3', 'SIM_RUN CMD="BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=60" ERROR="had to be done again"',
    'CHECK_OFF', 'SIM_COMP COUNT=0'])
CASES['Beacon: does this printer need scan compensation'] = (one(
    '[gcode_macro CHECK_NEED]\ngcode:\n  {% if printer.raven_scan_comp.offset.needs_compensation|string != params.NEED %}'
    '{action_raise_error("needs: %s" % printer.raven_scan_comp.offset)}{% endif %}\n'), [
    'SIM_SURFACE ERR=0.005', 'BEACON_MEASURE_BEACON_OFFSET', 'CHECK_NEED NEED=False',
    'SIM_SURFACE ERR=0.08', 'BEACON_MEASURE_BEACON_OFFSET', 'CHECK_NEED NEED=True'])
CASES['Beacon: scanning corner speed, and back'] = (one(), [
    'G28', 'BED_MESH_CALIBRATE', 'SIM_USED LOG="BED_MESH_CALIBRATE:proximity:25"', 'SIM_SCV V=5'])
# True zero correction (docs/design-true-zero-correction.md, Q264-Q266): extra touches next to the print start touch
CASES['Beacon: true zero correction on a textured sheet, kept through the print, out on the next homing'] = (one(), [
    'SIM_SURFACE ROUGH=0.05', 'G28', 'SIM_TZC MIN=0 MAX=0 TOUCHES=0', PRINT, 'SIM_TZC MIN=-0.05 MAX=0.05 TOUCHES=7 THROWN=0 REST=0',
    'SET_GCODE_OFFSET Z_ADJUST=0.01 MOVE=1', SAVE, 'SAVE_CONFIG', 'SIM_SAVED TEXT="z_offset = -0.02000"', 'SIM_TZC REST=0.01',
    'END_PRINT', 'SIM_TZC REST=0.01', 'G28', 'SIM_TZC MIN=0 MAX=0 REST=0.01'])
CASES['Beacon: true zero correction: Z-home spot at the mesh edge moves inside, the extra touches fit'] = (one(
    'variable_safe_home_x: 21\nvariable_safe_home_y: 268\nvariable_beacon_contact_start_print_true_zero_fuzzy_position: False\n'), [
    'SIM_SURFACE ROUGH=0.05', PRINT, 'SIM_TZC MIN=-0.05 MAX=0.05 TOUCHES=7 REST=0', 'END_PRINT'])
CASES['Beacon: true zero correction: early contacts thrown away and replaced'] = (one(), [
    'SIM_SURFACE DIRTY_EVERY=2', PRINT, 'SIM_TZC MIN=0 MAX=0 TOUCHES=12 THROWN=5 REST=0'])  # 7 kept (the first touch counts), every 2nd thrown
CASES['Beacon: true zero correction: every touch wrong, the print stops'] = (one(), [
    'SIM_SURFACE DIRTY_EVERY=1', 'SIM_RUN CMD="%s" ERROR="true zero correction failed"' % PRINT])
CASES['Beacon: true zero correction switched off'] = (one().replace('\n#*# <', '\n[raven_true_zero]\ndisabled: True\n\n#*# <', 1), [
    'SIM_SURFACE ROUGH=0.05', PRINT, 'SIM_TZC MIN=0 MAX=0 TOUCHES=0 REST=0'])
CASES['Beacon: true zero correction on the homing touch when the print start touch is off'] = (one(
    'variable_beacon_contact_start_print_true_zero: False\nvariable_beacon_contact_z_homing: True\n', ''), [
    'SIM_SURFACE ROUGH=0.05', 'G28', 'SIM_TZC MIN=-0.05 MAX=0.05 TOUCHES=7 THROWN=0 REST=0', 'G28 X', 'SIM_TZC TOUCHES=7 REST=0',
    'SIM_RUN CMD="%s"' % PRINT, 'SIM_TZC TOUCHES=7 REST=0', 'END_PRINT'])
CASES['Beacon: true zero correction: calibrations never get it, homing not with the print start touch on'] = (one(
    'variable_beacon_contact_z_homing: True\n' + CHECK_OFF, comp=False), [
    'SIM_SURFACE ROUGH=0.05', 'G28', 'SIM_TZC TOUCHES=0', 'BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=60', 'SIM_TZC MIN=0 MAX=0 TOUCHES=0'])
# Adaptive heat soak (docs/design-adaptive-heat-soak.md, Q267-Q272): the Beacon's stream runs faster than real time
SWITCH = ('[gcode_macro CHECK_SWITCH]\ngcode:\n  {% if printer["output_pin heat_soak"].value != params.ON|float or printer.raven_heat_soak.adaptive %}'
          '{action_raise_error("switch: %s" % printer["output_pin heat_soak"].value)}{% endif %}\n')
CASES['Beacon: adaptive heat soak on by default, in a print start the bed settles'] = (one(SWITCH), [
    'CHECK_SWITCH ON=1', 'SIM_SOAK UM=300 TAU=600', PRINT, 'SIM_SOAKED COUNT=1 MIN=900 MAX=3600', 'END_PRINT', 'CHECK_SWITCH ON=1'])
CASES['Beacon: adaptive heat soak: a warm printer goes on after about 7 minutes'] = (one(), [
    PRINT, 'SIM_SOAKED COUNT=1 MIN=400 MAX=460', 'END_PRINT'])
CASES['Beacon: adaptive heat soak: quality 1 is quicker than 5, a longer first layer waits longer'] = (one(), [
    'SIM_SOAK UM=300 TAU=600', 'USE_ADAPTIVE_HEATSOAK QUALITY=1', PRINT, 'SIM_SOAKED MIN=600 MAX=1300', 'END_PRINT',
    'SIM_SOAK UM=300 TAU=600', 'USE_ADAPTIVE_HEATSOAK QUALITY=3 FIRST_LAYER_DURATION=60', PRINT, 'SIM_SOAKED MIN=1500 MAX=3000', 'END_PRINT',
    'SIM_SOAK UM=300 TAU=600', 'USE_ADAPTIVE_HEATSOAK QUALITY=5 FIRST_LAYER_DURATION=10', PRINT, 'SIM_SOAKED MIN=1500 MAX=5400', 'END_PRINT'])
CASES['Beacon: adaptive heat soak: never settles, the maximum wait ends it'] = (one('variable_beacon_adaptive_heat_soak_max_wait: 1800\n'), [
    'SIM_SOAK DRIFT=60', PRINT, 'SIM_SOAKED MIN=1800 MAX=1802', 'END_PRINT'])
CASES['Beacon: adaptive heat soak: minimum wait and extra wait'] = (one(
    'variable_beacon_adaptive_heat_soak_min_wait: 1000\nvariable_beacon_adaptive_heat_soak_extra_wait_after_completion: 2\n'), [
    'SIM_RUN CMD="%s" MIN=1.9' % PRINT, 'SIM_SOAKED MIN=1000 MAX=1012', 'END_PRINT'])
CASES['Beacon: adaptive heat soak: the switch off during the soak, the print goes on'] = (one(SWITCH), [
    'SIM_SOAK DRIFT=60 SPEED=60', 'SIM_LATER AFTER=2 CMD="SET_PIN PIN=heat_soak VALUE=0"', 'SIM_RUN CMD="%s" MAX=20' % PRINT,
    'SIM_SOAKED COUNT=1 MAX=400', 'CHECK_SWITCH ON=0', 'END_PRINT', PRINT, 'SIM_SOAKED COUNT=0'])
CASES['Beacon: adaptive heat soak: switched to a fixed time and back'] = (one(SWITCH), [
    'USE_FIXED_HEATSOAK DURATION=0.05', 'SIM_RUN CMD="%s" MIN=2.9' % PRINT, 'SIM_SOAKED COUNT=0', 'END_PRINT',
    'USE_ADAPTIVE_HEATSOAK', PRINT, 'SIM_SOAKED COUNT=1', 'END_PRINT', 'HEATSOAK_SETTINGS beacon_adaptive_heat_soak=False',
    'SIM_RUN CMD="%s" MIN=2.9' % PRINT, 'SIM_SOAKED COUNT=0', 'END_PRINT', 'RESET_HEATSOAK_SETTINGS', 'CHECK_SWITCH ON=1', PRINT,
    'SIM_SOAKED COUNT=1', 'END_PRINT', 'SIM_RUN CMD="USE_ADAPTIVE_HEATSOAK QUALITY=6" ERROR="QUALITY is 1"',
    'SIM_RUN CMD="HEATSOAK_SETTINGS beacon_adaptive_heat_soak_layer_quality=0" ERROR="1 (rough) to 5"'])
CASES['Beacon: adaptive heat soak off in printer.cfg, no time: no soak'] = (one('variable_beacon_adaptive_heat_soak: False\n' + SWITCH), [
    'CHECK_SWITCH ON=0', PRINT, 'SIM_SOAKED COUNT=0', 'END_PRINT'])
CASES['Beacon: adaptive heat soak: the Beacon reads nothing, the print stops'] = (one(), [
    'SIM_SOAK BAD=1', 'SIM_RUN CMD="%s" ERROR="sent no distances"' % PRINT])
CASES['Beacon: adaptive heat soak: calibrations only wait for a steady bed (100 nm/s)'] = (one(CHECK_OFF, comp=False), [
    'SIM_SOAK UM=300 TAU=600', 'SIM_SURFACE ERR=0.03', 'BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=60', 'SIM_SOAKED COUNT=1 MIN=400 MAX=1500',
    'CHECK_OFF', 'SIM_SOAK UM=300 TAU=600', 'BEACON_WAIT_FOR_PRINTER_HEAT_SOAK _FORCE_THRESHOLD=100 LOG=1', 'SIM_SOAKED COUNT=1 MIN=400 MAX=1500'])
CASES['no Beacon: the adaptive heat soak needs one'] = (soak(0), [
    'SIM_RUN CMD="USE_ADAPTIVE_HEATSOAK" ERROR="needs a Beacon"', 'SIM_RUN CMD="BEACON_WAIT_FOR_PRINTER_HEAT_SOAK" ERROR="needs a Beacon"'])
CASES['Beacon: homing, levelling and mesh by nozzle touch'] = (
    one('variable_beacon_contact_z_homing: True\nvariable_beacon_contact_bed_mesh: True\nvariable_beacon_contact_z_tilt_adjust: True\n'), [
        'G28', PRINT, 'SIM_USED LOG="touch|Z_TILT_ADJUST:contact:2|touch|touch|BED_MESH_CALIBRATE:contact:2"', 'SIM_SCV V=5', 'CALIBRATE_ADAPTIVE_MESH', 'END_PRINT'])
CASES['Beacon: not homed: levelling by touch homes first (Q690)'] = (
    one('variable_beacon_contact_z_homing: True\nvariable_beacon_contact_z_tilt_adjust: True\n'), [
        'Z_TILT_ADJUST', 'SIM_USED LOG="touch|Z_TILT_ADJUST:contact:2"'])
CASES['Beacon: levelling by touch never with a point off the bed'] = (
    one('variable_beacon_contact_z_tilt_adjust: True\n').replace('points: 30,30', 'points: 1,30'), [
        'G28', 'SIM_RUN CMD="Z_TILT_ADJUST" ERROR="isn\'t safely over the bed"', 'SIM_USED LOG=""', 'Z_TILT_ADJUST PROBE_METHOD=proximity'])
BOTH = beacon(idex())
T1 = ['G28', 'T1', 'G1 Z1 F600']
CASES['IDEX: homing, levelling and mesh with T1 active use the tool with the Beacon'] = (BOTH, known(-0.12, -2, -1.88) + sum(
    [T1 + ['SIM_RUN CMD="%s"' % c, 'SIM_RUN CMD="PROBE"', 'SIM_ORIGIN Z=0'] for c in ('G28 Z', 'G28', 'G28 X', 'G28 Y', 'Z_TILT_ADJUST', 'BED_MESH_CALIBRATE')], []))
CASES['IDEX: scan compensation made with T1 active uses T0, then a print uses it'] = (beacon(idex(), CHECK_OFF, comp=False), known(-0.12, -2, -1.88) + [
    'G28', 'T1', 'SIM_SURFACE TILT_X=0.001 ERR=0.03', 'BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=60', 'CHECK_OFF',
    'SIM_COMP MADE=compensation_bed_60C COUNT=1', TWO, 'SIM_COMP KIND=compensated USED=compensation_bed_60C', 'END_PRINT'])
CASES['IDEX: single probing commands stop with T1 active'] = (BOTH, known(-0.12, -2, -1.88) + T1 + [
    'SIM_RUN CMD="%s" ERROR="the probe is on T0"' % c for c in ('PROBE', 'PROBE_ACCURACY', 'BEACON_AUTO_CALIBRATE', 'BEACON_POKE')])
CASES['IDEX: copy mode comes back after homing and levelling'] = (BOTH + '', known(-0.12, -2, -1.88) + [
    'G28', 'IDEX_COPY', 'G28', 'SIM_RUN CMD="PROBE" ERROR="the probe is on T0"', 'Z_TILT_ADJUST', 'SIM_RUN CMD="PROBE" ERROR="the probe is on T0"', 'IDEX_SINGLE', 'PROBE'])
CASES["IDEX: T1's offset is never saved as the Z offset"] = (BOTH, known(-0.12, -2, -1.88) + [
    'G28', 'T1', 'SIM_ORIGIN Z=0.12', 'SET_GCODE_OFFSET Z_ADJUST=0.02', SAVE, 'SAVE_CONFIG', 'SIM_SAVED TEXT="z_offset = 0.02000"'])
CASES['IDEX, normal probe: homing with T1 active, only the own adjustment is saved'] = (idex(), known(-0.12, -2, -1.88) + T1 + [
    'SIM_RUN CMD="G28 Z"', 'T1', 'SIM_RUN CMD="PROBE" ERROR="the probe is on T0"', 'SIM_RUN CMD="%s"' % SAVE, 'M84', 'SIM_RUN CMD="G28"'])

# Q273: the installer links moonraker-timelapse's macros to config/timelapse.cfg and ravenos.cfg includes them when they're
# there (every other case runs without the file). TIMELAPSE_CFG=<moonraker-timelapse>/klipper_macro/timelapse.cfg tries
# the real file; without it a stand-in with the same command name.
TIMELAPSE = os.environ.get('TIMELAPSE_CFG')
FILES = {'timelapse: ravenos.cfg loads config/timelapse.cfg (Q273)': {'timelapse.cfg': open(TIMELAPSE).read() if TIMELAPSE else
                                                                     '[gcode_macro TIMELAPSE_TAKE_FRAME]\ngcode:\n  RESPOND MSG="frame"\n'}}
CASES['timelapse: ravenos.cfg loads config/timelapse.cfg (Q273)'] = (config('none'), [
    'TIMELAPSE_TAKE_FRAME', 'GET_TIMELAPSE_SETUP' if TIMELAPSE else 'TIMELAPSE_TAKE_FRAME'])

# Q274: a plain on/off toolhead LED, as an [output_pin] and as a white-only [led]: on while working, off in standby and after
# M84. Klipper's output_pin status only follows once its queue is flushed on the printer's own timing, which a batch run
# doesn't give, so SET_PIN is wrapped and the value our macro sent is checked. Startup (a 1 s timer, not run in batch
# mode) is checked in the macro check.
LED_CHECK = ('[gcode_macro SET_PIN]\nrename_existing: SET_PIN_BASE\nvariable_sent: -1\ngcode:\n'
             '  {% if params.PIN == "nozzle_led_t0" %}SET_GCODE_VARIABLE MACRO=SET_PIN VARIABLE=sent VALUE={params.VALUE|float}{% endif %}\n'
             '  SET_PIN_BASE {rawparams}\n'
             '[gcode_macro CHECK_LED]\ngcode:\n  {% set want = params.ON|int %}\n'
             '  {% set a = printer["gcode_macro SET_PIN"].sent %}\n  {% set b = printer["led nozzle_led_t1"].color_data[0][3] %}\n'
             '  {% if a != want or b != want %}{action_raise_error("LED %s %s, wanted %s" % (a, b, want))}{% endif %}\n')
CASES['plain on/off toolhead LED (Q274)'] = (config('none') + '\n[output_pin nozzle_led_t0]\npin: gpio67\n[led nozzle_led_t1]\nwhite_pin: gpio68\n' + LED_CHECK, [
    'G28', 'M400', 'CHECK_LED ON=1', '_RAVEN_LED STATUS=error', 'M400', 'CHECK_LED ON=1',
    'M84', 'M400', 'CHECK_LED ON=0', 'G28', '_RAVEN_LED STATUS=standby', 'M400', 'CHECK_LED ON=0'])

CASES = {n: c for n, c in CASES.items() if os.environ.get('ONLY', '') in n}
tmp = tempfile.mkdtemp(prefix='dock-probe-check.')
bad = 0
try:
    k = os.path.join(tmp, 'klipper')
    shutil.copytree(klipper, k, ignore=shutil.ignore_patterns('.git', 'out'))
    for kind in ('extras', 'kinematics'):
        src = os.path.join(raven, 'klippy', kind)
        for f in os.listdir(src):
            if f.endswith('.py'):
                dst = os.path.join(k, 'klippy', kind, f)
                if os.path.lexists(dst):
                    os.remove(dst)
                shutil.copy(os.path.join(src, f), dst)
    for f in ('dock_sim.py', 'sensorless_sim.py'):
        shutil.copy(os.path.join(HERE, f), os.path.join(k, 'klippy', 'extras'))
    shutil.copy(os.path.join(HERE, 'beacon_sim.py'), os.path.join(k, 'klippy', 'extras', 'beacon.py'))
    cfg = os.path.join(tmp, 'config')
    saved = os.path.join(tmp, 'printer_data', 'config', 'ravenos-variables.cfg')
    os.makedirs(os.path.dirname(saved))
    shutil.copytree(raven, os.path.join(cfg, 'RavenOS'), ignore=shutil.ignore_patterns('.git'))
    for name, (text, gcode) in CASES.items():
        open(os.path.join(cfg, 'printer.cfg'), 'w').write(text)
        for f in ('timelapse.cfg',):
            if os.path.exists(os.path.join(cfg, f)):
                os.remove(os.path.join(cfg, f))
        for f, body in FILES.get(name, {}).items():
            open(os.path.join(cfg, f), 'w').write(body)
        g, log = os.path.join(tmp, 'in.gcode'), os.path.join(tmp, 'run.log')
        open(g, 'w').write('\n'.join(gcode) + '\n')
        for f in [log] + ([] if name.startswith('after a restart') else [saved]):
            if os.path.exists(f):
                os.remove(f)
        r = subprocess.run([python, os.path.join(k, 'klippy', 'klippy.py'), os.path.join(cfg, 'printer.cfg'), '-i', g, '-o',
                            os.path.join(tmp, 'out'), '-d', mcu, '-l', log], capture_output=True, text=True, timeout=300, env=dict(os.environ, HOME=tmp))
        ok = r.returncode == 0 and 'Unknown command' not in open(log).read() + r.stdout + r.stderr
        bad += not ok
        print('PASS' if ok else 'FAIL', name)
        if not ok:
            lines = [l for l in open(log).read().split('\n') + r.stderr.split('\n') if l.strip()]
            at = [i for i, l in enumerate(lines) if l.startswith('Traceback')]
            print('   ' + '\n   '.join(lines[at[0]:at[0] + 60] if at else lines[-12:]))
finally:
    shutil.rmtree(tmp) if not os.environ.get("KEEP") else print("kept", tmp)
print('%d of %d passed' % (len(CASES) - bad, len(CASES)))
sys.exit(bad > 0)
