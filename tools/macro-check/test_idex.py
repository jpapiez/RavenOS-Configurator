# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""
IDEX scenarios for the RavenOS macros (T8, docs/design-t8-idex.md). The printer model is shaped like the 500 IDEX:
T0 -59.6..500, T1 0..559.6, safe_distance 55, part fans per tool, no [fan].

  python3 test_idex.py [path/to/RavenOS/macros]
"""
import glob
import importlib.util
import os
import shlex
import sys
import tempfile
import traceback

from klipper_sim import KlipperError, Printer
import slicers

HERE = os.path.dirname(os.path.abspath(__file__))
MACROS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', '..', '..', 'RavenOS', 'macros')
FILES = sorted(glob.glob(os.path.join(MACROS, '*.cfg'))) + sorted(glob.glob(os.path.join(MACROS, 'idex', '*.cfg')))
TEXTS = [open(f).read() for f in FILES]
LIMITS = {'min': (-59.6, 0.0, -5.0), 'max': (500.0, 500.0, 500.0)}
EX = {'max_temp': 300.0, 'min_extrude_temp': 170.0, 'max_extrude_only_distance': 200.0, 'nozzle_diameter': 0.4, 'filament_diameter': 1.75}


def settings(**over):
    s = {
        'extruder': dict(EX), 'extruder1': dict(EX),
        'heater_bed': {},
        'stepper_y': {'endstop_pin': '^PG9'},
        'stepper_x': {'endstop_pin': '^PG6', 'position_min': -59.6, 'position_max': 500.0, 'position_endstop': -59.6},
        'dual_carriage': {'position_min': 0.0, 'position_max': 559.6, 'position_endstop': 559.6, 'safe_distance': 55.0},
        'stepper_z': {'endstop_pin': 'probe:z_virtual_endstop'},
        'beacon': {'x_offset': 0.0, 'y_offset': 19.5},
        'beacon model default': {},
        'bed_mesh': {'mesh_min': (20.0, 20.0), 'mesh_max': (480.0, 480.0)},
        'z_tilt': {},
        'fan_generic part_fan_t0': {}, 'fan_generic part_fan_t1': {},
        'exclude_object': {},
        'save_variables': {},
        'filament_switch_sensor toolhead_filament_sensor_t0': {},
        'filament_switch_sensor toolhead_filament_sensor_t1': {},
        'force_move': {'enable_force_move': True},
    }
    for k, v in over.items():
        k = k.replace('__', ' ')
        if v is None:
            s.pop(k, None)
        else:
            s[k] = v
    return s


def printer(extra_cfg=(), svv=None, t1_filament=True, **over):
    p = Printer(TEXTS + list(extra_cfg), settings(**over), LIMITS, {
        'exclude_object': {'objects': []},
        'filament_switch_sensor toolhead_filament_sensor_t0': {'filament_detected': True, 'enabled': True},
        'filament_switch_sensor toolhead_filament_sensor_t1': {'filament_detected': t1_filament, 'enabled': True},
        'svv': svv or {},
    })
    p.startup()
    return p


def idex(p):
    return p.macros['_RAVEN_IDEX']['vars']


def tvar(p, t):
    return p.macros['T%d' % t]['vars']


def order(log, *wanted):
    i = 0
    for w in wanted:
        while i < len(log) and not log[i].startswith(w):
            i += 1
        assert i < len(log), 'missing (in order): %r\nlog:\n  %s' % (w, '\n  '.join(log))
        i += 1


def raises(fn, text):
    try:
        fn()
    except KlipperError as e:
        assert text in str(e), 'error %r has no %r' % (str(e), text)
        return
    raise AssertionError('no error, expected %r' % text)


def near(a, b, tol=1e-6):
    return abs(a - b) <= tol


TWO = ('EXTRUDER_TEMP=220,240 EXTRUDER_OTHER_LAYER_TEMP=215,235 BED_TEMP=60 INITIAL_TOOL=0 X0=150 Y0=150 X1=250 '
       'Y1=250 TOTAL_LAYER_COUNT=40 TOTAL_TOOLSHIFTS=2 FIRST_X=160 FIRST_Y=160 MIN_X=150 MAX_X=250 USED_TOOLS=0,1')


def start(p, args=TWO):
    p.print_state = 'printing'
    p.cmd('START_PRINT ' + args)


# ---------------------------------------------------------------------------------------------------------- tests
SCRUB = open(os.path.join(HERE, 'fixtures', 'nozzlescrub-user.cfg')).read()  # a user's nozzle brush, written for RatOS


def test_users_ratos_nozzle_brush_runs_from_own_step():
    # The user's own brush macro (written for RatOS) hooks into _USER_START_PRINT_BEFORE_HOMING and reads
    # START_PRINT's initial_tool / both_toolheads: both tools scrub on a two-tool print, only T0 on a T0-only print.
    p = printer(extra_cfg=[SCRUB])
    start(p)
    assert any('Scrubbing T0' in m for m in p.messages), p.messages
    assert any('Scrubbing T1' in m for m in p.messages), p.messages
    assert any(l.startswith('G1 X-18') for l in p.log) and any(l.startswith('G1 X542') for l in p.log), p.log
    i = next(n for n, l in enumerate(p.log) if l.startswith('G1 X542'))
    assert any(l.startswith('Z_TILT_ADJUST') for l in p.log[i:]), 'the scrub runs before levelling'
    p2 = printer(extra_cfg=[SCRUB])
    start(p2, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0 TOTAL_TOOLSHIFTS=0 USED_TOOLS=0')
    assert any('Scrubbing T0' in m for m in p2.messages), p2.messages
    assert not any('Scrubbing T1' in m for m in p2.messages), p2.messages
    assert any('T1 not scheduled' in m for m in p2.messages), p2.messages


def test_startup_geometry_from_the_axis_limits():
    p = printer()
    v = idex(p)
    assert v['park'] == [-57.6, 557.6] and v['load'] == [-32.6, 532.6], v
    assert v['x_min'] == 0 and v['x_max'] == 500
    assert p.carr[0]['mode'] == 'PRIMARY' and p.active_ex == 'extruder'


def test_parking_position_from_printer_cfg():
    p = printer(extra_cfg=['[gcode_macro T1]\nvariable_parking_position: 550\n'])
    assert idex(p)['park'] == [-57.6, 550.0]


def test_safe_distance_missing_or_low_stops():
    raises(lambda: printer(dual_carriage={'position_min': 0.0, 'position_max': 559.6}), 'has no safe_distance')
    raises(lambda: printer(dual_carriage={'position_min': 0.0, 'position_max': 559.6, 'safe_distance': 30.0}),
           'too low')


def test_t1_by_hand_comes_to_the_middle():
    p = printer()
    p.cmd('G28')
    p.cmd('T1')
    assert p.active_ex == 'extruder1' and p.carr[1]['mode'] == 'PRIMARY'
    assert near(p.carr[1]['x'], 250) and near(p.carr[0]['x'], -57.6), p.carr
    assert tvar(p, 1)['active'] and not tvar(p, 0)['active']
    p.cmd('T0')
    assert near(p.carr[0]['x'], 250) and near(p.carr[1]['x'], 557.6), p.carr


def test_t1_not_homed_only_switches():
    p = printer()
    p.cmd('T1')
    assert p.active_ex == 'extruder1' and p.carr[1]['mode'] == 'PRIMARY'
    assert not any(l.startswith('G1') for l in p.log), p.log


def test_two_colour_print():
    p = printer()
    start(p)
    # both tools heat; T1 primes first at the right, T0 last at the left (the first tool)
    assert p.heaters['extruder']['target'] == 220 and p.heaters['extruder1']['target'] == 240
    i = p.log.index('ACTIVATE_EXTRUDER EXTRUDER=extruder1')
    order(p.log[i:], 'G0 X430.0', 'G1 E28.0 F300', 'G1 Z5.0', 'G0 X480.0', 'ACTIVATE_EXTRUDER EXTRUDER=extruder', 'G0 X20.0', 'G1 E28.0 F300', 'G0 X70.0')
    assert idex(p)['printing'] and p.active_ex == 'extruder'
    p.log.clear()
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120.5 Y60.25 Z0.4')
    # first change: T1 purges its first-use 50 mm at its loading spot, then flies to the print
    order(p.log, 'G1 Z2.0', 'G1 E-2.0', 'ACTIVATE_EXTRUDER EXTRUDER=extruder1', 'G1 X532.6', 'G1 E50.0 F300',
          'G1 E-2.0', 'G1 X120.5 Y60.25', 'G1 Z-2.0', 'G1 E2.0')
    assert p.active_ex == 'extruder1' and near(p.carr[1]['x'], 120.5) and near(p.carr[0]['x'], -57.6), p.carr
    # Beacon true zero + nozzle growth (never measured: 0.06/100 °C): T1 at 240 °C sits (240 - 170) x 0.06 / 100 higher
    assert near(p.pos['z'], 0.2 + 0.042) and idex(p)['count'] == 1, p.pos
    p.log.clear()
    p.cmd('T0 X20 Y30')
    # second (last) change: both carriages move at once, T1 is switched off after its last use
    assert 'SET_DUAL_CARRIAGE CARRIAGE=0 MODE=COPY' in p.log, p.log
    assert near(p.carr[0]['x'], 20) and near(p.carr[1]['x'], 557.6), p.carr
    assert p.heaters['extruder1']['target'] == 0 and p.heaters['extruder']['target'] == 220
    assert not p.crashes


def test_prime_heights_per_tool():
    # the default tool (with the Beacon) touches both tools' spots; each tool then primes with its own heights
    p = printer()
    p.bed_at = lambda x, y: x * 0.001
    start(p)
    spots = [(t[1], t[2]) for t in p.touches if t[0] == 'PROBE' and t[2] > 15]
    assert sorted(spots) == [(20.0, 20.0), (70.0, 20.0), (430.0, 20.0), (480.0, 20.0)], spots
    # mesh 145-255: 0.145 left of it, 0.255 right of it
    v = p.macros['_RAVEN_PRIME_PROBE']['vars']
    assert all(near(a, b) for a, b in zip(v['start'] + v['end'], [-0.125, 0.175, -0.075, 0.225])), v
    i = p.log.index('ACTIVATE_EXTRUDER EXTRUDER=extruder1')
    order(p.log[i:], 'G0 Z0.675', 'G1 X472.0 Y20.0 Z0.425', 'ACTIVATE_EXTRUDER EXTRUDER=extruder', 'G0 Z0.375', 'G1 X62.0 Y20.0 Z0.125')
    # one tool (either one): the single-tool corner, front right, along Y (user 2026-12-15)
    for tool in (0, 1):
        p = printer()
        p.bed_at = lambda x, y: 0.0
        start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=%d USED_TOOLS=%d X0=150 Y0=150 X1=250 Y1=250' % (tool, tool))
        assert [(t[1], t[2]) for t in p.touches if t[0] == 'PROBE' and t[2] > 15] == [(480.0, 20.0), (480.0, 70.0)], p.touches
        i = p.log.index('G1 E28.0 F300')
        order(p.log[:i], 'G0 X480.0 Y20.0')
        order(p.log[i:], 'G1 X480.0 Y66.0 ', 'G0 X480.0 Y70.0 ')
    # copy/mirror (as RatOS, Q677): mesh the whole bed, nothing to touch; ONE purge for both toolheads at the same time
    # in mirror mode: T0 a quarter in from the left towards the middle (130 -> 180), T1 mirrored on the right; then the
    # print's mode
    for mode in ('copy', 'mirror'):
        p = printer()
        start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 IDEX_MODE=%s MIN_X=150 MAX_X=250 X0=150 Y0=150 X1=250 Y1=250' % mode)
        assert not [t for t in p.touches if t[0] == 'PROBE' and t[2] > 15] and p.log.count('G1 E28.0 F300') == 1, p.log
        order(p.log, 'SET_DUAL_CARRIAGE CARRIAGE=1 MODE=MIRROR', 'G0 X130.0 Y20.0', 'G1 E28.0 F300', 'G0 X180.0 Y20.0',
              *(['SET_DUAL_CARRIAGE CARRIAGE=1 MODE=COPY'] if mode == 'copy' else []))
        assert [l for l in p.log if l.startswith('SET_DUAL_CARRIAGE CARRIAGE=1 MODE=')][-1].endswith(mode.upper()), p.log


def test_cold_pull_picks_the_tool():
    p = printer()
    p.cmd('G28')
    p.cmd('COLD_PULL TOOLHEAD=1')
    assert p.active_ex == 'extruder1' and near(p.carr[1]['x'], 532.6), p.carr
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=220.0', 'FORCE_MOVE STEPPER=extruder1 DISTANCE=-40', 'SET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=0')
    p.cmd('IDEX_COPY')
    raises(lambda: p.cmd('COLD_PULL'), 'IDEX_SINGLE')


def test_running_print_keeps_its_tool_when_filament_commands_are_refused():
    for cmd in ('LOAD_FILAMENT', 'UNLOAD_FILAMENT', 'COLD_PULL'):
        p = printer()
        start(p)
        n = len(p.log)
        raises(lambda: p.cmd(cmd + ' TOOLHEAD=1'), 'Pause the print')
        assert p.active_ex == 'extruder' and len(p.log) == n, p.log[n:]


def test_spool_join_not_by_a_filament_change():
    # M600 pulls the filament past the sensor: that isn't a runout, the print stays paused
    p = printer()
    p.cmd('JOIN_SPOOLS SPOOLS=0,1')
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0')
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('M600')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert p.paused and p.active_ex == 'extruder' and idex(p)['join']


def test_tool_offsets_and_babystep():
    p = printer(svv={'idex_xoffset': 0.3, 'idex_yoffset': -0.2, 'idex_zoffset': 0.1})
    start(p)
    p.cmd('SET_GCODE_OFFSET Z_ADJUST=0.05')
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    # T1's Z offset (-0.1) + babystep (0.05) + T1's nozzle growth at 240 °C (0.042)
    assert near(p.origin['x'], -0.3) and near(p.origin['y'], 0.2) and near(p.origin['z'], -0.008), p.origin
    assert near(p.carr[1]['x'], 119.7) and near(p.pos['y'], 60.2), (p.carr, p.pos)
    p.cmd('T0 X20 Y30')
    # babystep (0.05) + T0's nozzle growth at 220 °C (0.03)
    assert near(p.origin['x'], 0) and near(p.origin['y'], 0) and near(p.origin['z'], 0.08), p.origin
    assert near(p.carr[0]['x'], 20)
    # the print ends: growth out, babystep and offsets as before
    p.cmd('END_PRINT')
    assert near(p.origin['z'], 0.05), p.origin


def test_offsets_survive_pause_and_resume():
    p = printer(svv={'idex_xoffset': 0.3})
    start(p)
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    p.cmd('PAUSE')
    p.cmd('RESUME')
    assert near(p.origin['x'], -0.3), p.origin
    assert near(p.carr[1]['x'], 119.7), p.carr


def test_file_without_t1_info_keeps_t1_cold_q108():
    p = printer()
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0')
    assert p.heaters['extruder1']['target'] == 0 and idex(p)['used'] == [0]
    assert 'ACTIVATE_EXTRUDER EXTRUDER=extruder1' not in p.log
    # a T1 that still turns up heats at its change
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.log.clear()
    p.cmd('T1 X100 Y100')
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=220.0', 'TEMPERATURE_WAIT SENSOR=extruder1',
          'G1 X100.0 Y100.0')
    assert p.active_ex == 'extruder1'


def test_t1_used_flag_heats_t1():
    p = printer()
    start(p, 'EXTRUDER_TEMP=220,230 BED_TEMP=60 INITIAL_TOOL=0 T0_USED=0 T1_USED=1')
    assert idex(p)['used'] == [0, 1] and p.heaters['extruder1']['target'] == 230


def test_second_temperature_heats_t1():
    p = printer()
    start(p, 'EXTRUDER_TEMP=220,230 BED_TEMP=60')
    assert idex(p)['used'] == [0, 1]


def test_copy_mode_picked_by_hand():
    p = printer()
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    assert p.carr[1]['mode'] == 'COPY' and near(p.carr[0]['x'], 125) and near(p.carr[1]['x'], 375), p.carr
    assert near(p.origin['x'], -125)
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0 USED_TOOLS=0')
    assert p.carr[1]['mode'] == 'COPY', p.carr
    assert p.heaters['extruder']['target'] == 220 and p.heaters['extruder1']['target'] == 220
    p.cmd('G1 X250 Y100 F6000')
    assert near(p.carr[0]['x'], 125) and near(p.carr[1]['x'], 375), p.carr
    p.cmd('M106 S255')
    assert p.fans['part_fan_t0'] == 1 and p.fans['part_fan_t1'] == 1
    p.cmd('SET_PRESSURE_ADVANCE ADVANCE=0.05')
    assert p.pa['extruder']['pressure_advance'] == 0.05 and p.pa['extruder1']['pressure_advance'] == 0.05
    p.cmd('END_PRINT')
    assert p.carr[1]['mode'] == 'INACTIVE' and near(p.origin['x'], 0), (p.carr, p.origin)
    assert near(p.carr[0]['x'], -57.6) and near(p.carr[1]['x'], 557.6)
    assert not idex(p)['printing']


def test_slicer_mode_wins_q107():
    p = printer()
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0 IDEX_MODE=mirror')
    assert p.carr[1]['mode'] == 'MIRROR', p.carr
    p.cmd('G1 X260 Y100 F6000')
    assert near(p.carr[0]['x'], 135) and near(p.carr[1]['x'], 365), p.carr


def test_copy_refuses_tool_changes_and_wide_prints():
    p = printer()
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    raises(lambda: start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=3'),
           'This file has toolhead changes')
    raises(lambda: start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=0 MAX_X=260 TOTAL_TOOLSHIFTS=0'),
           'copy mode fits 250.0')
    raises(lambda: start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=0 MAX_X=230 TOTAL_TOOLSHIFTS=0 IDEX_MODE=mirror'),
           'mirror mode fits 222.5')
    raises(lambda: start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60'), 'needs the print width')
    assert p.bed['target'] == 0, 'heated before the check'


def test_sensorless_y_works_x_is_refused():
    p = printer()
    p.settings['stepper_y'] = {'endstop_pin': 'tmc2209_stepper_y:virtual_endstop'}
    p.cmd('G28')
    assert any(l.startswith('RAVEN_SENSORLESS_HOME AXIS=Y') for l in p.log) and 'G28 X' in p.log, p.log
    p.settings['stepper_x'] = dict(p.settings['stepper_x'], endstop_pin='tmc2209_stepper_x:virtual_endstop')
    raises(lambda: p.cmd('G28'), 'on an IDEX')


def test_copy_mirror_refuse_a_big_t1_z_offset():
    # Q119 = 1: 0.2 mm or more (RatOS's "unacceptable") blocks copy/mirror; under it prints
    p = printer(svv={'idex_zoffset': 0.25})
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    raises(lambda: start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0'), "T1's Z offset is 0.250 mm")
    p = printer(svv={'idex_zoffset': -0.15})
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0')


def test_t1_offset_only_refuses_where_t1_cant_reach():
    # Q650: the 500's real case (T1 X offset -5.5077, the skew square on T0) prints; the old check refused any offset
    # over 1.5 mm. T1 reaches G-code X -5.5..554.1 here, so a T1 print over the whole bed is fine too.
    skew = ('EXTRUDER_TEMP=210,248 BED_TEMP=55 INITIAL_TOOL=0 IDEX_MODE=single TOTAL_TOOLSHIFTS=0 '
            'MIN_X=186.864 MAX_X=313.136 USED_TOOLS=0')
    p = printer(svv={'idex_xoffset': -5.5077})
    p.cmd('G28')
    start(p, skew)
    p = printer(svv={'idex_xoffset': -5.5077})
    p.cmd('G28')
    start(p, TWO.replace('MIN_X=150 MAX_X=250', 'MIN_X=0 MAX_X=500'))
    # the other way round T1 loses the left strip: X 0..8 is out of its reach
    p = printer(svv={'idex_xoffset': 8.0})
    p.cmd('G28')
    raises(lambda: start(p, TWO.replace('MIN_X=150', 'MIN_X=2')), 'T1 reaches X 8.0 to 567.6 with its offset')
    assert p.bed['target'] == 0, 'heated before the check'
    p = printer(svv={'idex_xoffset': 8.0})
    p.cmd('G28')
    start(p, skew.replace('MIN_X=186.864', 'MIN_X=2'))


def test_single_tool_part_fan_follows_the_tool():
    p = printer()
    p.cmd('G28')
    p.cmd('M106 S128')
    assert near(p.fans['part_fan_t0'], 0.502) and 'part_fan_t1' not in p.fans
    p.cmd('T1')
    p.cmd('M106 S255')
    assert p.fans['part_fan_t1'] == 1
    p.cmd('M107')
    assert p.fans['part_fan_t1'] == 0


def test_runout_with_spool_join():
    p = printer()
    p.cmd('JOIN_SPOOLS SPOOLS=0,1')
    assert idex(p)['join']
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0')
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert not p.paused and p.active_ex == 'extruder1', (p.paused, p.active_ex)
    assert p.heaters['extruder']['target'] == 0 and p.heaters['extruder1']['target'] == 220
    assert near(p.carr[1]['x'], 160) and near(p.carr[0]['x'], -57.6), p.carr
    assert not idex(p)['join']


def test_runout_join_without_filament_stays_paused():
    p = printer(t1_filament=False)
    p.cmd('JOIN_SPOOLS SPOOLS=0,1')
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0')
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert p.paused and any('Spool join failed' in m for m in p.messages), p.messages


def test_remap_prints_t0_with_t1():
    p = printer()
    p.cmd('G28')
    p.cmd('REMAP_TOOLHEADS TOOLHEADS=0,1')
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0')
    assert p.active_ex == 'extruder1' and p.heaters['extruder1']['target'] == 220
    assert p.heaters['extruder']['target'] == 0


def test_purge_longer_than_the_extruder_allows():
    p = printer(extruder=dict(EX, max_extrude_only_distance=40.0))
    raises(lambda: start(p), 'longer than max_extrude_only_distance')


def test_standby_temperature():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_toolchange_standby_temp: 150\n'])
    start(p)
    assert p.heaters['extruder1']['target'] == 150 and tvar(p, 1)['standby']
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    assert p.heaters['extruder1']['target'] == 240 and p.heaters['extruder']['target'] == 150
    assert tvar(p, 0)['standby'] and not tvar(p, 1)['standby']


def test_shaper_per_tool():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_shaper_x_freq: [50.0, 48.0, 40.0, 42.0]\n'
                           'variable_shaper_x_type: ["mzv", "ei", "mzv", "mzv"]\n'])
    p.cmd('G28')
    p.cmd('T1')
    # Q642 = 1: no value for an axis in this mode = that axis's shaper off
    assert p.shaper == {'SHAPER_FREQ_X': '48.0', 'SHAPER_TYPE_X': 'ei', 'SHAPER_FREQ_Y': '0'}, p.shaper


def test_pid_tune_tool_at_the_bed_centre():
    # user 2026-12-14: T1 heated for a PID tune while parked on its pad. Now: home first (always on T0, never T1: the
    # graphite bed), then the tool to the bed centre, then the tune
    for t in (0, 1):
        p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_bed_size: [500, 500]\n'])
        p.cmd('T1')  # not homed: only switches
        p.log.clear()
        p.cmd('PID_CALIBRATE_HOTEND TOOLHEAD=%d TEMP=235' % t)
        i = p.log.index('PID_CALIBRATE HEATER=%s TARGET=235' % ('extruder1' if t else 'extruder'))
        pre = p.log[:i]
        order(pre, 'SET_DUAL_CARRIAGE CARRIAGE=0 MODE=PRIMARY', 'ACTIVATE_EXTRUDER EXTRUDER=extruder', 'G28 X', 'G28 Z')
        assert p.homed == 'xyz' and p.primary() == t and p.active_ex == ('extruder1' if t else 'extruder'), (t, p.carr)
        assert near(p.carr[t]['x'], 250) and near(p.pos['y'], 250) and near(p.pos['z'], 15), (t, p.carr, p.pos)
        assert 'T%d at the bed centre (X 250.0 Y 250.0 Z 15.0) for the PID tune' % t in p.messages, p.messages
    # homed with T1 active: no new G28, T1 straight to the centre
    p = printer()
    p.cmd('G28')
    p.cmd('T1')
    p.log.clear()
    p.cmd('PID_CALIBRATE_HOTEND TOOLHEAD=1')
    assert not any(l.startswith('G28') for l in p.log) and p.primary() == 1 and near(p.carr[1]['x'], 250), p.log  # no bed_size: the middle of the X both tools reach
    p = printer()
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    raises(lambda: p.cmd('PID_CALIBRATE_HOTEND TOOLHEAD=0'), 'one toolhead at a time')


def test_load_filament_on_t1_switches_tool():
    p = printer()
    p.cmd('G28')
    p.cmd('LOAD_FILAMENT TOOLHEAD=1')
    assert p.active_ex == 'extruder1' and near(p.carr[1]['x'], 532.6), p.carr


# ---------------------------------------------------------------------------------------------------------- VAOC
VAOC_CFG = '[gcode_macro RavenOS]\nvariable_vaoc_camera_x: 212.5\nvariable_vaoc_camera_y: 530.5\nvariable_vaoc_camera_z: 10\n'


def vaoc_printer(svv=None, extra_cfg=(), **over):
    over.setdefault('neopixel__VAOC_LED', {})
    p = printer(extra_cfg=[VAOC_CFG, *extra_cfg], svv=svv, t1_filament=False, **over)
    p.extra['filament_switch_sensor toolhead_filament_sensor_t0']['filament_detected'] = False
    p.hi['y'] = 533.65  # the 500's Y reaches past the bed to the camera
    return p


def vaoc(p):
    return p.macros['_RAVEN_VAOC_STATE']['vars']


def svv(p):
    return p.extra['svv']


def test_vaoc_start_homes_and_brings_t0_to_the_camera():
    p = vaoc_printer()
    p.cmd('G28')
    p.cmd('G1 Z2 F600')  # low over the bed: the climb to vaoc_safe_z (10, user 2026-12-08) must come first
    p.cmd('SET_GCODE_OFFSET Z=0.05')
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    assert vaoc(p)['started'] and vaoc(p)['led'] and p.leds['VAOC_LED'] == (1, 1, 1)
    assert near(vaoc(p)['gcode_z'], 0.05) and p.origin == {'x': 0, 'y': 0, 'z': 0}, p.origin
    assert p.active_ex == 'extruder' and near(p.pos['x'], 212.5) and near(p.pos['y'], 530.5) and near(p.pos['z'], 10)
    # RatOS behaviour: T1 waits near the camera (212.5 + safe_distance 55 + 50), lined up BEFORE Y goes to the back,
    # never at its far park in a back corner (nozzle cleaner / cutter there)
    assert near(p.carr[1]['x'], 317.5), p.carr
    # the Z climb (to toolhead Z 10 with the 0.05 babystep still on) comes before any X/Y move to the camera
    order(p.log, 'G1 Z2', 'G1 Z9.95', 'G1 X212.5', 'G1 X317.5', 'G1 Y530.5', 'G1 Z10')


def test_vaoc_full_run_saves_t1_offset_and_second_run_is_centred():
    p = vaoc_printer()
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    p.run('G91\nG0 X0.2 Y-0.1\nG90')  # user centres T0
    p.cmd('RAVEN_VAOC_SET_REFERENCE')
    assert near(svv(p)['idex_xcontrolpoint'], 212.7) and near(svv(p)['idex_ycontrolpoint'], 530.4)
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert p.active_ex == 'extruder1' and near(p.pos['x'], 212.7) and near(p.pos['y'], 530.4), p.pos
    assert near(p.carr[0]['x'], 212.7 - 105), p.carr  # T0 waits next to the camera, not at its far park
    p.run('G91\nG0 X0.35 Y0.12\nG90')  # user centres T1: it sits 0.35 / 0.12 from T0
    p.cmd('RAVEN_VAOC_SAVE_OFFSET X=0.35 Y=0.12')
    assert near(svv(p)['idex_xoffset'], -0.35) and near(svv(p)['idex_yoffset'], -0.12), svv(p)
    # applied right away: T1 didn't move, its G-code position is the reference again
    assert near(p.pos['x'], 213.05) and near(p.pos['x'] - p.origin['x'], 212.7), (p.pos, p.origin)
    p.cmd('RAVEN_VAOC_END')
    assert any('by 0.37 mm' in m for m in p.messages), p.messages
    assert not vaoc(p)['started'] and not vaoc(p)['led'] and p.active_ex == 'extruder'
    assert near(p.carr[1]['x'], 557.6) and p.origin == {'x': 0, 'y': 0, 'z': 0}, (p.carr, p.origin)
    # second run: T1 comes straight onto T0's reference with its offset
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.pos['x'], 213.05) and near(p.pos['y'], 530.52), p.pos


def test_vaoc_auto_align_adjust_undo_done():
    p = vaoc_printer(svv={'idex_xoffset': -0.1, 'idex_yoffset': 0.05, 'idex_zoffset': 0.0})
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    raises(lambda: p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=0.1 DY=0'), 'T1 must be the tool')
    p.cmd('RAVEN_VAOC_SET_REFERENCE')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.pos['x'], 212.6) and near(p.pos['y'], 530.45), p.pos  # lands at camera − offset
    # the page sees T1's nozzle 0.3 right and 0.1 down of T0's spot: the offset grows by that, T1 doesn't move yet
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=0.3 DY=-0.1')
    assert near(svv(p)['idex_xoffset'], 0.2) and near(svv(p)['idex_yoffset'], -0.05), svv(p)
    assert near(p.pos['x'], 212.6) and near(vaoc(p)['auto_offset'][0], -0.1), (p.pos, vaoc(p))
    # back onto the reference: T1 now lands 0.3 further left, 0.1 further up
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.pos['x'], 212.3) and near(p.pos['y'], 530.55), p.pos
    # a second small correction keeps the first "before" value
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=-0.02 DY=0.01')
    assert near(svv(p)['idex_xoffset'], 0.18) and near(vaoc(p)['auto_offset'][1], 0.05)
    # Stop / give up: the offset from before comes back and is applied at once
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET UNDO=1')
    assert near(svv(p)['idex_xoffset'], -0.1) and near(svv(p)['idex_yoffset'], 0.05) and vaoc(p)['auto_offset'] is None
    assert near(p.pos['x'], 212.3) and near(p.origin['x'], 0.1) and near(p.origin['y'], -0.05), (p.pos, p.origin)
    # done: kept
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=0.25 DY=0')
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DONE=1')
    assert near(svv(p)['idex_xoffset'], 0.15) and vaoc(p)['auto_offset'] is None
    # more than 10 mm away from where Auto align started is refused, nothing changes (Q117: T1 may sit ~8 mm off)
    raises(lambda: p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=10.5 DY=0'), 'more than 10 mm')
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=6 DY=0')
    raises(lambda: p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=4.5 DY=0'), 'more than 10 mm')
    assert near(svv(p)['idex_xoffset'], 6.15)
    # a new Start forgets an unfinished Auto align
    p.cmd('RAVEN_VAOC_END')
    p.cmd('RAVEN_VAOC_START')
    assert vaoc(p)['auto_offset'] is None


def test_vaoc_leave_mid_auto_align_back_to_normal():
    # Q123: the page closed in the middle of Auto align (or Finish pressed): its corrections undone, printer back to normal
    p = vaoc_printer(svv={'idex_xoffset': -0.1, 'idex_yoffset': 0.05, 'idex_zoffset': 0.0})
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    p.cmd('RAVEN_VAOC_SET_REFERENCE')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=0.3 DY=-0.1')
    p.cmd('RAVEN_VAOC_END')
    assert near(svv(p)['idex_xoffset'], -0.1) and near(svv(p)['idex_yoffset'], 0.05) and vaoc(p)['auto_offset'] is None, svv(p)
    assert not vaoc(p)['started']
    assert p.pos['z'] >= 10 - 1e-6, p.pos
    assert any('by 0.0 mm' in m for m in p.messages), p.messages
    assert p.active_ex == 'extruder' and p.carr[0]['mode'] == 'PRIMARY' and near(p.carr[1]['x'], 557.6), p.carr  # T0 the tool, T1 parked
    i = p.macros['_RAVEN_IDEX']['vars']
    assert near(p.carr[0]['x'], (i['x_min'] + i['x_max']) / 2), (p.carr, i)  # T0 in the X middle
    assert abs(p.pos['y'] - (p.lo['y'] + p.hi['y']) / 2) < 0.5, p.pos  # Y in the middle (within T1's small offset)


def test_vaoc_refuses_loaded_filament_and_wrong_steps():
    p = vaoc_printer()
    p.extra['filament_switch_sensor toolhead_filament_sensor_t1']['filament_detected'] = True
    raises(lambda: p.cmd('RAVEN_VAOC_START'), 'Filament in T1')
    p = vaoc_printer()
    raises(lambda: p.cmd('RAVEN_VAOC_LOAD_TOOL T=0'), "isn't started")
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_OFFSET X=0 Y=0'), 'T1 must be the tool')
    p.run('G91\nG0 X6\nG90')
    raises(lambda: p.cmd('RAVEN_VAOC_SET_REFERENCE'), 'more than 5 mm from the camera')
    raises(lambda: p.cmd('RAVEN_VAOC_Z_OFFSET'), 'no VAOC switch')


def test_vaoc_without_camera_or_far_reference():
    p = printer(t1_filament=False)
    p.extra['filament_switch_sensor toolhead_filament_sensor_t0']['filament_detected'] = False
    raises(lambda: p.cmd('RAVEN_VAOC_START'), 'No VAOC camera')
    p = vaoc_printer(svv={'idex_xcontrolpoint': 150.0, 'idex_ycontrolpoint': 530.5})
    raises(lambda: p.cmd('RAVEN_VAOC_START'), 'RAVEN_VAOC_RESET_POINT')
    p.cmd('RAVEN_VAOC_RESET_POINT')
    p.cmd('RAVEN_VAOC_START')
    # Q342: the camera past Y max names INCREASE_Y_MAX
    p = vaoc_printer()
    p.hi['y'] = 520.0
    raises(lambda: p.cmd('RAVEN_VAOC_START'), 'INCREASE_Y_MAX')


def test_vaoc_camera_cooling_on_a_warm_bed():
    p = vaoc_printer()
    p.bed['temperature'] = 60.0
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert p.fans == {'part_fan_t0': 0.0, 'part_fan_t1': 0.3}, p.fans
    p.cmd('RAVEN_VAOC_END')
    assert p.fans == {'part_fan_t0': 0.0, 'part_fan_t1': 0.0}, p.fans


def test_vaoc_reset_offset_takes_it_off_t1():
    p = vaoc_printer(svv={'idex_xoffset': -0.4, 'idex_yoffset': 0.2, 'idex_zoffset': 0.0})
    p.cmd('G28')
    p.cmd('T1')
    assert near(p.origin['x'], 0.4), p.origin
    p.cmd('RAVEN_VAOC_RESET_OFFSET')
    assert near(p.origin['x'], 0) and near(p.origin['y'], 0) and svv(p)['idex_xoffset'] == 0.0


def test_vaoc_t1_endstop_done_moves_offset_into_endstop():
    # Q130: the page wrote the new endstop (old + idex_xoffset); the variables follow: X offset 0, T1's switch centre moves
    p = vaoc_printer(svv={'idex_xoffset': -6.6233, 'idex_yoffset': -0.1224, 'vaoc_switch_t1_x': 253.5, 'vaoc_switch_t1_y': 530.5})
    p.cmd('RAVEN_VAOC_ENDSTOP_DONE SHIFT=-6.6233')
    v = svv(p)
    assert near(v['idex_xoffset'], 0) and near(v['idex_yoffset'], -0.1224), v
    assert near(v['vaoc_switch_t1_x'], 246.8767) and near(v['vaoc_switch_t1_y'], 530.5), v
    # a shift that doesn't match the saved offset, or one over 10 mm, is refused and nothing changes
    for off, bad, text in ((-6.6233, 'SHIFT=-3', "doesn't match"), (-12.0, 'SHIFT=-12', 'more than 10 mm')):
        p2 = vaoc_printer(svv={'idex_xoffset': off})
        raises(lambda: p2.cmd('RAVEN_VAOC_ENDSTOP_DONE ' + bad), text)
        assert svv(p2)['idex_xoffset'] == off


# Q638: the endstops the saved VAOC spots belong to (the 500 on 2026-12-21: X -59.6, T1 559.6, Y 543.65)
Y_END = {'endstop_pin': '^PG9', 'position_endstop': 543.65, 'position_max': 543.65}
SPOTS = {'idex_xcontrolpoint': 210.2255, 'idex_ycontrolpoint': 528.5355, 'idex_zcontrolpoint': -3.8,
         'idex_xoffset': -5.5077, 'idex_yoffset': -0.1086,
         'vaoc_switch_t0_x': 247.7255, 'vaoc_switch_t0_y': 528.5355, 'vaoc_switch_t1_x': 253.2332, 'vaoc_switch_t1_y': 528.6441}


def endstop_printer(rec, y=543.65, x=-59.6, t1=559.6, extra=None):
    v = {**SPOTS, **(extra or {})}
    if rec is not None:
        v['vaoc_endstops'] = rec
    return vaoc_printer(svv=v, stepper_y={**Y_END, 'position_endstop': y},
                        stepper_x={'endstop_pin': '^PG6', 'position_min': x, 'position_max': 500.0, 'position_endstop': x},
                        dual_carriage={'position_min': 0.0, 'position_max': t1, 'position_endstop': t1, 'safe_distance': 55.0})


def test_vaoc_endstops_first_time_recorded_q638():
    p = endstop_printer(None)
    assert svv(p)['vaoc_endstops'] == [-59.6, 559.6, 543.65], svv(p)
    assert near(svv(p)['idex_ycontrolpoint'], 528.5355) and near(svv(p)['idex_xoffset'], -5.5077)
    # a printer without any VAOC values yet: nothing recorded at Klipper start (VAOC start records it)
    p2 = vaoc_printer(stepper_y=dict(Y_END))
    assert 'vaoc_endstops' not in svv(p2), svv(p2)


def test_vaoc_endstops_y_change_moves_the_spots_once_q638():
    # the user corrects the Y endstop by +1.8 mm: the same spot on the machine is now 1.8 mm higher in Y
    p = endstop_printer([-59.6, 559.6, 541.85])
    v = svv(p)
    assert near(v['idex_ycontrolpoint'], 530.3355) and near(v['vaoc_switch_t0_y'], 530.3355) and near(v['vaoc_switch_t1_y'], 530.4441), v
    assert near(v['idex_xcontrolpoint'], 210.2255) and near(v['idex_xoffset'], -5.5077) and near(v['idex_yoffset'], -0.1086), v
    assert v['vaoc_endstops'] == [-59.6, 559.6, 543.65], v
    assert any('Y endstop changed by +1.80 mm since the last VAOC' in m for m in p.messages), p.messages
    assert not any('X offset follows' in m for m in p.messages), p.messages
    # next Klipper start: nothing shifts again
    p2 = vaoc_printer(svv=dict(v), stepper_y=dict(Y_END))
    assert near(svv(p2)['idex_ycontrolpoint'], 530.3355) and not any('changed by' in m for m in p2.messages), p2.messages


def test_vaoc_endstops_x_changes_move_t1_offset_q638():
    # T0's X endstop -1: T0's spots -1, T1's offset -1 (T1's own numbers stay)
    p = endstop_printer([-58.6, 559.6, 543.65], x=-59.6)
    v = svv(p)
    assert near(v['idex_xcontrolpoint'], 209.2255) and near(v['vaoc_switch_t0_x'], 246.7255) and near(v['vaoc_switch_t1_x'], 253.2332), v
    assert near(v['idex_xoffset'], -6.5077), v
    assert any("T1's X offset follows: -5.508 -> -6.508 mm" in m for m in p.messages), p.messages
    # T1's X endstop +2: T1's switch +2, its offset -2
    p = endstop_printer([-59.6, 557.6, 543.65])
    v = svv(p)
    assert near(v['vaoc_switch_t1_x'], 255.2332) and near(v['idex_xoffset'], -7.5077) and near(v['idex_xcontrolpoint'], 210.2255), v


def test_vaoc_endstops_over_5mm_asks_first_q638():
    p = endstop_printer([-59.6, 559.6, 536.45])  # Y +7.2
    v = svv(p)
    assert near(v['idex_ycontrolpoint'], 528.5355) and v['vaoc_endstops'] == [-59.6, 559.6, 536.45], v
    assert any('Y endstop changed by +7.20 mm' in m and 'not moved' in m for m in p.messages), p.messages
    assert p.macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done'], 'a Y change keeps T1 prints going'
    log = len(p.log)
    raises(lambda: p.cmd('RAVEN_VAOC_START'), 'more than 5 mm')
    assert not any(l.startswith(('G28', 'G1')) for l in p.log[log:]), p.log[log:]
    assert near(svv(p)['idex_ycontrolpoint'], 528.5355)
    p.cmd('_RAVEN_VAOC_ENDSTOPS_ADJUST')
    assert near(svv(p)['idex_ycontrolpoint'], 535.7355) and svv(p)['vaoc_endstops'] == [-59.6, 559.6, 543.65], svv(p)
    # an X change over 5 mm: T1's offset would be off, so prints with T1 wait for VAOC until it's adjusted
    p = endstop_printer([-59.6, 566.0, 543.65], extra={'vaoc_xy_done': True, 'vaoc_z_done': True})
    assert not p.macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done']
    p.cmd('_RAVEN_VAOC_ENDSTOPS_ADJUST')
    assert near(svv(p)['idex_xoffset'], 0.8923) and p.macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done'], svv(p)


def test_vaoc_endstop_done_keeps_the_record_in_step_q638():
    # the page's "Move into T1's endstop": the new endstop (559.6 - 5.5077) is loaded at the restart, nothing shifts twice
    p = endstop_printer([-59.6, 559.6, 543.65])
    p.cmd('RAVEN_VAOC_ENDSTOP_DONE SHIFT=-5.5077')
    v = dict(svv(p))
    assert near(v['vaoc_endstops'][1], 554.0923) and near(v['idex_xoffset'], 0) and near(v['vaoc_switch_t1_x'], 247.7255), v
    p2 = vaoc_printer(svv=v, stepper_y=dict(Y_END),
                      dual_carriage={'position_min': 0.0, 'position_max': 554.0923, 'position_endstop': 554.0923, 'safe_distance': 55.0})
    assert near(svv(p2)['idex_xoffset'], 0) and near(svv(p2)['vaoc_switch_t1_x'], 247.7255), svv(p2)
    assert not any('changed by' in m for m in p2.messages), p2.messages


SWITCH = {'pin': '^PG10', 'x_offset': 37.5, 'y_offset': 0.0, 'z_offset': -7.0}


CENTRES = {'vaoc_switch_t0_x': 250.0, 'vaoc_switch_t0_y': 530.5, 'vaoc_switch_t1_x': 250.0, 'vaoc_switch_t1_y': 530.5}


CLICKS = {'vaoc_switch_t0_z': 0.50, 'vaoc_switch_t1_z': 0.62}
VAOC_DONE = {'vaoc_xy_done': True, 'vaoc_z_done': True}  # Q622: without it a print with T1 doesn't start


def switch_printer(svv=None, centres=True, clicks=True, **over):
    over.setdefault('raven_nozzle_probe', dict(SWITCH))
    p = vaoc_printer(svv={**(CENTRES if centres else {}), **(CLICKS if clicks else {}), **(svv or {})}, **over)
    # the 500's VAOC: switch 37.5 mm right of the camera; T1's nozzle sticks 0.12 mm further down than T0's
    p.nozzle_switch = {'xy': (250.0, 530.5), 'z': {'extruder': 0.50, 'extruder1': 0.62},
                       'growth': {'extruder': 0.07, 'extruder1': 0.09}}
    return p


def test_vaoc_switch_cold_z_offset():
    p = switch_printer()
    p.cmd('RAVEN_VAOC_START')
    p.heaters['extruder']['temperature'] = 120.0  # T0 still warm: it waits until it has cooled
    p.heaters['extruder']['target'] = 200.0
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    assert p.heaters['extruder']['target'] == 0 and p.heaters['extruder1']['target'] == 0
    assert any('waiting for T0 to cool' in m for m in p.messages), p.messages
    assert [(e, t) for e, t, _ in p.switch_probes] == [('extruder', 0.0), ('extruder1', 25.0)], p.switch_probes
    prm = p.switch_probes[0][2]
    assert prm['SAMPLES'] == '5' and prm['SAMPLES_DROP'] == '1' and prm['PROBE_SPEED'] == '3' \
        and prm['SAMPLES_TOLERANCE'] == '0.005' and prm['SAMPLES_TOLERANCE_RETRIES'] == '10' \
        and prm['SAMPLES_RESULT'] == 'median', prm
    # T0 0.50 − T1 0.62: T1 sticks down 0.12 mm, RatOS's sign
    assert near(svv(p)['idex_zoffset'], -0.12) and near(vaoc(p)['offset_z'], -0.12), svv(p)
    assert any('0.1 mm' not in m and 'bad' in m for m in p.messages), p.messages
    # back on T0 over the camera, at the height from before, no offset on T0
    assert p.active_ex == 'extruder' and near(p.pos['x'], 212.5) and near(p.pos['z'], 15) and near(p.origin['z'], 0), (p.pos, p.origin)
    # T1 now carries +0.12 in Z: at the focus height its nozzle tip is where T0's was
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.origin['z'], 0.12) and near(p.pos['z'], 10.12), (p.pos, p.origin)
    # a second run measures the same, offset unchanged (the old offset doesn't leak into the heights)
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    assert near(svv(p)['idex_zoffset'], -0.12) and p.active_ex == 'extruder1', svv(p)


def test_vaoc_switch_z_over_1mm_is_not_saved():
    # Q119 = 1: T1 1.5 mm lower than T0 = a wrong measurement (or a loose nozzle): error, the old value stays
    p = switch_printer(svv={'idex_zoffset': -0.05})
    p.nozzle_switch['z']['extruder1'] = 2.0
    p.cmd('RAVEN_VAOC_START')
    raises(lambda: p.cmd('RAVEN_VAOC_Z_OFFSET'), 'more than 1 mm')
    assert near(svv(p)['idex_zoffset'], -0.05), svv(p)


def test_toolchange_with_big_t1_offset_stays_in_range():
    # the 500: T1's nozzle ~7.8 mm from T0's (Q117). The parked T1 must not be pushed by its offset past X max (559.6)
    p = vaoc_printer(svv={'idex_xoffset': -7.78, 'idex_yoffset': -0.14, 'idex_zoffset': 0.0})
    p.cmd('G28')
    p.cmd('T1')
    assert p.active_ex == 'extruder1' and p.carr[1]['x'] <= 559.6, p.carr
    p.cmd('G1 X250 Y250')
    assert near(p.pos['x'], 257.78) and near(p.pos['y'], 250.14), p.pos  # machine = G-code + T1's offset
    p.cmd('T0')
    p.cmd('G1 X250 Y250')
    assert p.active_ex == 'extruder' and near(p.pos['x'], 250) and near(p.carr[1]['x'], 557.6), (p.pos, p.carr)


def test_vaoc_switch_centre_first():
    # design-t8 §3.11 (Q120/Q124): each tool centred on the switch by hand before VAOC; T1 starts from the gap
    p = switch_printer(centres=False)
    p.extra['filament_switch_sensor toolhead_filament_sensor_t0']['filament_detected'] = True
    raises(lambda: p.cmd('RAVEN_VAOC_GO_SWITCH T=0'), 'Filament in T0')
    p.extra['filament_switch_sensor toolhead_filament_sensor_t0']['filament_detected'] = False
    # first time: RatOS's spot (camera 212.5 + 37.5), from the safe height, down to Z 0
    p.cmd('RAVEN_VAOC_GO_SWITCH T=0')
    assert p.active_ex == 'extruder' and near(p.pos['x'], 250.0) and near(p.pos['y'], 530.5) and near(p.pos['z'], 0), p.pos
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_SWITCH T=1'), 'T1 must be the active tool')
    p.cmd('G91'); p.cmd('G1 X-4.15 Y-0.52'); p.cmd('G90')
    p.cmd('RAVEN_VAOC_SAVE_SWITCH T=0')
    assert near(svv(p)['vaoc_switch_t0_x'], 245.85) and near(svv(p)['vaoc_switch_t0_y'], 529.98), svv(p)
    # T1: T0 parks, T1 comes to the same first-time spot (machine X/Y, no offset)
    p.cmd('RAVEN_VAOC_GO_SWITCH T=1')
    assert p.active_ex == 'extruder1' and near(p.carr[0]['x'], 250.0 - 75) and near(p.pos['x'], 250.0) and near(p.pos['z'], 0), (p.pos, p.carr)
    p.cmd('G91'); p.cmd('G1 X13'); p.cmd('G90')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_SWITCH T=1'), 'more than 10 mm')
    p.cmd('G91'); p.cmd('G1 X-9.37 Y-0.38'); p.cmd('G90')
    p.cmd('RAVEN_VAOC_SAVE_SWITCH T=1')
    assert near(svv(p)['vaoc_switch_t1_x'], 253.63) and near(svv(p)['vaoc_switch_t1_y'], 530.12), svv(p)
    # a second visit goes straight to the saved centre
    p.cmd('RAVEN_VAOC_GO_SWITCH T=0')
    assert near(p.pos['x'], 245.85) and near(p.pos['y'], 529.98) and near(p.carr[1]['x'], 245.85 + 75), (p.pos, p.carr)
    # Start: T1 has no X/Y offset yet → it starts from the switch centres (RatOS sign: T0 − T1)
    p.cmd('RAVEN_VAOC_START')
    assert near(svv(p)['idex_xoffset'], -7.78) and near(svv(p)['idex_yoffset'], -0.14), svv(p)
    # the Z measurement presses each nozzle on its own centre (the model refuses more than 0.05 mm off)
    p.nozzle_switch['xy'] = {'extruder': (245.85, 529.98), 'extruder1': (253.63, 530.12)}
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    assert near(svv(p)['idex_zoffset'], -0.12), svv(p)
    # a saved offset is never overwritten by the switch centres
    p.cmd('RAVEN_VAOC_END')
    svv(p)['idex_xoffset'] = -7.5
    p.cmd('RAVEN_VAOC_START')
    assert near(svv(p)['idex_xoffset'], -7.5), svv(p)


def test_vaoc_switch_centre_zero_counts_as_not_set_q627():
    # 500, 2026-12-21: the user cleared the centres by setting them to 0; GO_SWITCH must not drive to X0 Y0
    p = switch_printer(centres=False)
    for k in ('vaoc_switch_t0_x', 'vaoc_switch_t0_y', 'vaoc_switch_t1_x', 'vaoc_switch_t1_y'):
        svv(p)[k] = 0
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'Save the switch centre')
    p.cmd('RAVEN_VAOC_GO_SWITCH T=0')
    assert near(p.pos['x'], 250.0) and near(p.pos['y'], 530.5), p.pos


def test_vaoc_one_click_switch_centres_from_the_camera_q627():
    # Q627 = 1 (2026-12-21): nothing set up before (centres 0, no click heights, no reference, no focus): Start goes,
    # the switch centres come from the camera (+ [raven_nozzle_probe] 37.5 / 0), the Z step searches for the clicks
    p = switch_printer(centres=False, clicks=False, svv={k: 0 for k in CENTRES})
    p.lo['z'] = -7.0
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    assert near(p.pos['z'], 10), p.pos
    # auto focus: the 500's sharp height −3.9 is 13.9 mm from the setup's camera Z 10, fine with no reference yet
    p.run('G90\nG1 Z-3.9')
    p.cmd('RAVEN_VAOC_SAVE_FOCUS T=0')
    assert near(p.macros['_RAVEN_VAOC_FOCUS']['vars']['t0_z'], -3.9)
    p.run('G1 Z-6.8')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_FOCUS T=0'), "that's not a focus")
    p.run('G1 Z-3.9')
    # T0 found 3.6 / 0.7 mm from the setup's camera spot (the 500, 8 Dec): centred there = the reference
    p.run('G91\nG0 X-3.6 Y-0.7\nG90')
    p.cmd('RAVEN_VAOC_SET_REFERENCE')
    v = svv(p)
    assert near(v['vaoc_switch_t0_x'], 208.9 + 37.5) and near(v['vaoc_switch_t0_y'], 529.8), v
    # T1 lined up by Auto align: offset X 0.3 Y −0.1 → its nozzle is on the camera at reference − offset
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DX=0.3 DY=-0.1')
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DONE=1')
    v = svv(p)
    assert near(v['vaoc_switch_t1_x'], 208.6 + 37.5) and near(v['vaoc_switch_t1_y'], 529.9), v
    # Z on the switch with no click heights: each tool searches slowly (1 mm/s), then 5 exact presses; T0 first
    p.nozzle_switch = {'xy': {'extruder': (246.4, 529.8), 'extruder1': (246.1, 529.9)}, 'z': {'extruder': -6.534, 'extruder1': -6.556}}
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    pr = [(e, d['PROBE_SPEED'], d['SAMPLES']) for e, _, d in p.switch_probes]
    assert pr == [('extruder', '1', '1'), ('extruder', '3', '5'), ('extruder1', '1', '1'), ('extruder1', '3', '5')], pr
    v = svv(p)
    assert near(v['vaoc_switch_t0_z'], -6.534) and near(v['vaoc_switch_t1_z'], -6.556) and near(v['idex_zoffset'], 0.022), v
    # the next run presses straight away (no search), still T0 first
    n = len(p.switch_probes)
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    assert [(e, d['SAMPLES']) for e, _, d in p.switch_probes[n:]] == [('extruder', '5'), ('extruder1', '5')], p.switch_probes[n:]
    # a by-hand T1 save (Save T1 offset) also gives T1's switch centre from where T1 sits on the camera
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    p.run('G91\nG0 X0.05\nG90')
    x = p.pos['x']
    p.cmd('RAVEN_VAOC_SAVE_OFFSET')
    assert near(svv(p)['vaoc_switch_t1_x'], x + 37.5), svv(p)


def test_vaoc_guarded_move_refuses_below_zero_away_from_camera_2026_12_21():
    # 2026-12-21 the 500's plate was ruined: Z −3 sent with the nozzle over the bed centre, then dragged to the camera.
    # _RAVEN_VAOC_MOVE is the page's only way to move: below Z 0 only inside the camera/switch window, read *now*
    p = switch_printer(centres=False, clicks=False, svv={k: 0 for k in CENTRES})
    p.lo['z'] = -7.0
    raises(lambda: p.cmd('_RAVEN_VAOC_MOVE Z=-3'), "isn't running")
    p.cmd('RAVEN_VAOC_START')
    # today's case: homed, nozzle over the bed centre → Z −3 refused, nothing moves
    p.run('G90\nG1 X250 Y250 Z10')
    raises(lambda: p.cmd('_RAVEN_VAOC_MOVE Z=-3'), 'refused')
    raises(lambda: p.cmd('_RAVEN_VAOC_MOVE DZ=-13'), 'refused')
    assert near(p.pos['z'], 10) and near(p.pos['x'], 250), p.pos
    # up and sideways above Z 0 is fine anywhere
    p.cmd('_RAVEN_VAOC_MOVE DX=1 DY=1')
    assert near(p.pos['x'], 251), p.pos
    # over the camera: focus below Z 0, jogs and the search (±8 X, ±2 Y) all go
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    p.cmd('_RAVEN_VAOC_MOVE Z=-5.35 F=300')
    assert near(p.pos['z'], -5.35), p.pos
    p.cmd('_RAVEN_VAOC_MOVE DX=-8 DY=2 F=1200')
    p.cmd('_RAVEN_VAOC_MOVE DX=16 DY=-4')
    p.cmd('_RAVEN_VAOC_MOVE DX=-8 DY=2')
    # leaving the window sideways below Z 0 is refused; straight up always goes
    x, y = p.pos['x'], p.pos['y']
    raises(lambda: p.cmd('_RAVEN_VAOC_MOVE DX=20'), 'refused')
    raises(lambda: p.cmd('_RAVEN_VAOC_MOVE DY=-10'), 'refused')
    assert near(p.pos['x'], x) and near(p.pos['y'], y), p.pos
    p.cmd('_RAVEN_VAOC_MOVE DZ=15')
    assert near(p.pos['z'], 9.65), p.pos
    # the switch spot (camera + [raven_nozzle_probe] 37.5 / 0) counts as inside too
    p.cmd('_RAVEN_VAOC_MOVE DX=37.5')
    p.cmd('_RAVEN_VAOC_MOVE Z=-6')
    assert near(p.pos['z'], -6), p.pos


def test_vaoc_switch_perfect_band_and_missing_switch():
    p = switch_printer()
    p.nozzle_switch['z']['extruder1'] = 0.51
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    assert any('perfect' in m for m in p.messages), p.messages
    p = vaoc_printer()
    p.cmd('RAVEN_VAOC_START')
    raises(lambda: p.cmd('RAVEN_VAOC_Z_OFFSET'), 'no VAOC switch')
    raises(lambda: p.cmd('RAVEN_VAOC_TEMP_OFFSET'), 'no VAOC switch')
    p = switch_printer()
    raises(lambda: p.cmd('RAVEN_VAOC_Z_OFFSET'), "isn't started")


def test_vaoc_switch_hot_growth():
    p = switch_printer()
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_TEMP_OFFSET')
    temps = [(e, t) for e, t, _ in p.switch_probes]
    assert temps == [('extruder', 150.0), ('extruder', 250.0)] * 2 + [('extruder1', 150.0), ('extruder1', 250.0)] * 2, temps
    assert near(svv(p)['nozzle_expansion_coefficient_t0'], 0.07) and near(svv(p)['nozzle_expansion_coefficient_t1'], 0.09), svv(p)
    assert p.heaters['extruder']['target'] == 0 and p.heaters['extruder1']['target'] == 0
    assert p.active_ex == 'extruder' and near(p.pos['x'], 212.5) and near(p.pos['z'], 15), p.pos
    # T0 goes over the switch before it heats (no ooze on the camera window)
    order(p.log, 'G1 X250.0 Y530.5', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150')
    assert any('T0 0.0700 mm, T1 0.0900 mm' in m for m in p.messages), p.messages


def test_toolshift_config_q350():
    p = printer()
    s = p.macros['RAVENOS']['vars']
    before = dict(s)
    p.cmd('TOOLSHIFT_CONFIG SPEED=250 Z_HOP=1.5 SYNC_FANS=1 FIRST_PURGE=40')
    s = p.macros['RAVENOS']['vars']
    assert s['toolchange_travel_speed'] == 250 and s['toolchange_zhop'] == 1.5 and s['toolchange_sync_fans'] is True
    assert s['toolchange_first_purge'] == 40.0
    # Q350 = 1: what isn't passed keeps the printer's value (RatOS would reset it to its default)
    for k in ('toolchange_travel_accel', 'toolchange_retraction', 'toolchange_purge', 'toolchange_standby_temp'):
        assert s[k] == before[k], k
    assert 'Toolhead change values' in p.messages[-1] and 'travel 250 mm/s' in p.messages[-1], p.messages[-1]
    raises(lambda: p.cmd('TOOLSHIFT_CONFIG SPEED=0'), 'at least 1')
    raises(lambda: p.cmd('TOOLSHIFT_CONFIG SYNC_FANS=2'), '0 or 1')
    raises(lambda: p.cmd('TOOLSHIFT_CONFIG SPEEDY=1'), 'unknown parameter SPEEDY')
    p.cmd('TOOLSHIFT_CONFIG STANDBY_TEMP=-1')
    assert p.macros['RAVENOS']['vars']['toolchange_standby_temp'] == -1.0


def test_z_probe_test_saves_nothing():
    p = switch_printer()
    p.nozzle_switch['z']['extruder1'] = 0.51
    before = dict(svv(p))
    p.cmd('Z_PROBE_TEST')
    tools = [e for e, _, _ in p.switch_probes]
    assert tools == ['extruder', 'extruder1'] * 5, tools
    assert svv(p) == before, (before, svv(p))
    res = [m for m in p.messages if m.startswith('Z probe test T')]
    assert len(res) == 2 and all('5 presses, range 0.0000 mm: good' in m for m in res), res
    # debug was off: on for the test, off again
    assert not p.macros['_RAVEN_DEBUG']['vars']['enabled']
    p = switch_printer()
    p.cmd('Z_PROBE_TEST_T1 HOT=true T1_TEMP=160 BED_TEMP=60')
    assert [e for e, _, _ in p.switch_probes] == ['extruder1'] * 5
    assert 'TEMPERATURE_WAIT SENSOR=extruder1 MINIMUM=158.0 MAXIMUM=165.0' in p.log, p.log
    assert p.heaters['extruder1']['target'] == 0
    raises(lambda: vaoc_printer().cmd('Z_PROBE_TEST'), 'no VAOC switch')


def test_probing_always_with_the_tool_that_has_the_probe():
    # G28 Z with T1 active drove T1's nozzle into the bed: the Beacon was parked with T0 (found 2026-12-10)
    off = {'idex_xoffset': 0.3, 'idex_yoffset': -0.2, 'idex_zoffset': 0.1}
    for dt in (0, 1):
        own = ['[gcode_macro RavenOS]\nvariable_default_toolhead: %d\n' % dt]
        for c in ('G28 Z', 'G28', 'G28 X', 'G28 Y', 'Z_TILT_ADJUST', 'BED_MESH_CALIBRATE'):
            for rel in (False, True):
                p = printer(extra_cfg=own, svv=dict(off))
                p.cmd('G28')
                p.cmd('T%d' % (1 - dt))
                assert p.active_ex == ('extruder' if dt else 'extruder1')
                p.cmd('G1 Z0.3 F600')
                if rel:
                    p.cmd('G91')
                p.cmd(c)
                assert p.carr[dt]['mode'] == 'PRIMARY' and p.active_ex == ('extruder1' if dt else 'extruder'), (dt, c, p.carr)
                assert all(near(p.origin[a], 0) for a in 'xyz') and idex(p)['applied'] == [0.0, 0.0, 0.0], (dt, c, p.origin)
                assert p.abs_xyz != rel and not p.crashes, (dt, c, rel)
    for mode in ('copy', 'mirror'):
        for c in ('G28', 'G28 Z', 'Z_TILT_ADJUST', 'BED_MESH_CALIBRATE'):
            p = printer()
            p.cmd('G28')
            p.cmd('IDEX_' + mode.upper())
            before = dict(p.origin)
            p.cmd(c)
            assert p.carr[1]['mode'] == mode.upper() and p.origin == before and not p.crashes, (mode, c, p.carr, p.origin)


def test_beacon_full_calibration_idex():
    # with the VAOC switch: its hot button measures the growth; without: the default tool on the bed
    p = switch_printer()
    p.cmd('G28')
    p.cmd('T1')
    p.cmd('BEACON_RAVENOS_CALIBRATE')
    assert p.saved == 1 and len([x for x in p.touches if x[0] == 'BEACON_POKE']) == 5, p.touches
    assert any('VAOC hot button' in m for m in p.messages)
    p = printer(beacon={'x_offset': 0.0, 'y_offset': 19.5, 'contact_max_hotend_temperature': 275.0})
    p.touch_growth = 0.06
    p.cmd('BEACON_RAVENOS_CALIBRATE')
    assert p.saved == 1 and near(p.extra['svv']['nozzle_expansion_coefficient_t0'], 0.06) and 'nozzle_expansion_coefficient_t1' not in p.extra['svv']


def test_scan_comp_idex_made_and_used_with_the_tool_that_has_the_beacon():
    # made with T1 active: the default tool (with the Beacon) measures; the full calibration makes it too
    p = switch_printer()
    p.cmd('G28')
    p.cmd('T1')
    p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=70')
    assert p.comp == [('made', 'compensation_bed_70C', 150.0)] and p.saved == 1 and not p.crashes, p.comp
    p = switch_printer()
    p.cmd('G28')
    p.cmd('T1')
    p.cmd('BEACON_RAVENOS_CALIBRATE')
    assert [c[0] for c in p.comp] == ['made'], p.comp


def test_vaoc_switch_hot_only_with_beacon_true_zero():
    p = switch_printer(beacon=None)
    p.cmd('RAVEN_VAOC_START')
    raises(lambda: p.cmd('RAVEN_VAOC_TEMP_OFFSET'), 'Beacon contact true zero')
    p = switch_printer()
    p.macros['RAVENOS']['vars']['beacon_contact_start_print_true_zero'] = False
    p.cmd('RAVEN_VAOC_START')
    raises(lambda: p.cmd('RAVEN_VAOC_TEMP_OFFSET'), 'Beacon contact true zero')
    p = switch_printer(extruder1=dict(EX, max_temp=240.0))
    p.cmd('RAVEN_VAOC_START')
    raises(lambda: p.cmd('RAVEN_VAOC_TEMP_OFFSET'), "extruder1's max_temp")


# ---------------------------------------------------------------------------------------------------- Beacon contact
GROWN = {'nozzle_expansion_coefficient_t0': 0.07, 'nozzle_expansion_coefficient_t1': 0.09}


def test_idex_true_zero_by_the_default_tool_growth_per_tool():
    p = printer(svv=dict(GROWN, idex_zoffset=-0.12))
    start(p)
    # T0 (the default tool, with the Beacon) cleans its tip and touches; T1 never touches
    assert p.touches and all(t[3] == 170.0 for t in p.touches), p.touches
    assert [t[0] for t in p.touches].count('BEACON_AUTO_CALIBRATE') == 1
    assert p.mesh_zero, 'mesh not zeroed at the touch'
    # the print starts on T0 at 220 °C: (220 - 170) x 0.07 / 100 = 0.035
    assert near(p.origin['z'], 0.035), p.origin
    assert not any('never measured' in m or 'outside' in m for m in p.messages), p.messages
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120.5 Y60.25 Z0.4')
    # T1: its Z offset (+0.12) and its own growth at 240 °C: 70 x 0.09 / 100 = 0.063
    assert near(p.origin['z'], 0.12 + 0.063), p.origin
    p.cmd('T0 X20 Y30')
    assert near(p.origin['z'], 0.035), p.origin
    p.cmd('END_PRINT')
    assert near(p.origin['z'], 0), p.origin


def test_idex_copy_mode_uses_the_default_tools_growth():
    p = printer(svv=GROWN)
    start(p, 'EXTRUDER_TEMP=220,250 BED_TEMP=60 IDEX_MODE=copy MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0 USED_TOOLS=0,1')
    assert p.carr[1]['mode'] == 'COPY', p.carr
    assert near(p.origin['z'], 0.035), p.origin


def test_idex_growth_values_checked_at_print_start():
    p = printer(svv={'nozzle_expansion_coefficient_t0': 0.07, 'nozzle_expansion_coefficient_t1': 0.13})
    start(p)
    assert any("T1's nozzle growth 0.13" in m and 'outside 0.05-0.10' in m for m in p.messages), p.messages
    p = printer(svv={'nozzle_expansion_coefficient_t0': -0.02})
    raises(lambda: start(p), "T0's nozzle growth (-0.02")
    p = printer()
    start(p)
    assert sum('never measured' in m for m in p.messages) == 2, p.messages


def get_z_printer(**kw):
    # the 500 after the user's centring: clean nozzles click below RatOS's −7 (Q133); no click heights saved yet
    p = switch_printer(clicks=False, **kw)
    p.nozzle_switch = {'xy': (250.0, 530.5), 'z': {'extruder': -7.214, 'extruder1': -7.251}}
    return p


def test_vaoc_get_z_finds_click_below_ratos_floor():
    # design-t8 §3.14 (Q133/Q135): search at RatOS's −7 first → no click, nothing saved; deeper box value → found
    p = get_z_printer()
    p.cmd('RAVEN_VAOC_START')
    # Q627: VAOC's Z step searches for the click itself the first time; at RatOS's −7 there's none: stopped, nothing saved
    raises(lambda: p.cmd('RAVEN_VAOC_Z_OFFSET'), 'no trigger down to Z -7.000')
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'Finish VAOC first')
    p.cmd('RAVEN_VAOC_END')
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'no trigger down to Z -7.000')
    assert 'vaoc_switch_t0_z' not in svv(p) and 'idex_zoffset' not in svv(p), svv(p)
    srch = p.switch_probes if hasattr(p, 'switch_probes') else []
    assert srch == [], srch  # the model logs only probes that clicked
    # the box: outside RatOS's −7 … −10 refused, −7.5 saved
    raises(lambda: p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-6.9'), 'refused')
    raises(lambda: p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-10.1'), 'refused')
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-7.5')
    assert svv(p)['vaoc_switch_search_floor'] == -7.5, svv(p)
    p.cmd('RAVEN_VAOC_GET_Z')
    pr = [(e, d) for e, _, d in p.switch_probes]
    assert [e for e, _ in pr] == ['extruder', 'extruder', 'extruder1', 'extruder1'], pr
    search, exact = pr[0][1], pr[1][1]
    assert search['PROBE_SPEED'] == '1' and search['SAMPLES'] == '1' and float(search['FLOOR']) == -7.5, search
    assert exact['SAMPLES'] == '5' and exact['SAMPLES_DROP'] == '1' and exact['PROBE_SPEED'] == '3' \
        and near(float(exact['FLOOR']), -8.214) and exact['SAMPLES_RESULT'] == 'median', exact
    v = svv(p)
    assert near(v['vaoc_switch_t0_z'], -7.214) and near(v['vaoc_switch_t1_z'], -7.251), v
    assert near(v['idex_zoffset'], 0.037), v
    assert any('good' in m for m in p.messages), p.messages
    # back to T0 over its switch centre at Z 0, T1 carries its new Z offset
    assert p.active_ex == 'extruder' and near(p.pos['z'], 0) and near(p.pos['x'], 250.0), p.pos
    # every VAOC Z step now presses no deeper than each tool's click − 1 mm
    p.cmd('RAVEN_VAOC_START')
    n = len(p.switch_probes)
    p.cmd('RAVEN_VAOC_Z_OFFSET')
    floors = [float(d['FLOOR']) for _, _, d in p.switch_probes[n:]]
    assert near(floors[0], -8.214) and near(floors[1], -8.251), floors
    assert near(svv(p)['idex_zoffset'], 0.037), svv(p)


def test_vaoc_get_z_refusals_and_cold_wait():
    p = get_z_printer(centres=False)
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'Save the switch centre')
    p = get_z_printer()
    p.extra['filament_switch_sensor toolhead_filament_sensor_t1']['filament_detected'] = True
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'Filament in T1')
    p.extra['filament_switch_sensor toolhead_filament_sensor_t1']['filament_detected'] = False
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-10')
    p.heaters['extruder1']['temperature'] = 90.0
    p.heaters['extruder1']['target'] = 200.0
    p.cmd('RAVEN_VAOC_GET_Z')
    assert p.heaters['extruder1']['target'] == 0 and any('waiting for T1 to cool' in m for m in p.messages), p.messages
    # Get Z-offset moves the tools itself: no "Jog it onto the middle" hint (user 2026-12-08); Go to switch keeps it
    assert not any('Jog it onto' in m for m in p.messages), p.messages
    p.cmd('RAVEN_VAOC_GO_SWITCH T=1')
    assert 'Jog it onto the middle' in p.messages[-1], p.messages[-1]
    # T1 1.5 mm longer than T0: wrong measurement, nothing saved
    p = get_z_printer(svv={'idex_zoffset': -0.05})
    p.nozzle_switch['z']['extruder1'] = -8.4
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-9')
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'more than 1 mm')
    assert near(svv(p)['idex_zoffset'], -0.05) and 'vaoc_switch_t0_z' not in svv(p), svv(p)
    # no switch on this printer
    p = vaoc_printer()
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'no VAOC switch')
    raises(lambda: p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-7'), 'no VAOC switch')


def back_to_normal(p):
    # out of the VAOC: lifted, Y in the middle, single mode with T0 in the X middle and T1 parked
    i = p.macros['_RAVEN_IDEX']['vars']
    assert p.pos['z'] >= 10 - 1e-6, p.pos
    assert abs(p.pos['y'] - (p.lo['y'] + p.hi['y']) / 2) < 0.5, p.pos
    assert p.active_ex == 'extruder' and near(p.carr[1]['x'], 557.6), p.carr
    assert near(p.carr[0]['x'], (i['x_min'] + i['x_max']) / 2), (p.carr, i)


def test_vaoc_get_z_failure_leaves_the_vaoc():
    # 2026-12-08 on the 500: a failed search stopped with T0 still over the switch at the back. Now every failure
    # takes the tools out of the VAOC first (lift, Y middle, T1 parks, T0 to the centre), then stops; nothing saved.
    p = get_z_printer()
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'no trigger down to Z -7.000')
    back_to_normal(p)
    assert 'vaoc_switch_t0_z' not in svv(p) and 'idex_zoffset' not in svv(p), svv(p)
    # T1 fails after T0 was fine: still out, still nothing saved
    p = get_z_printer()
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-7.23')
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'Nothing saved')
    back_to_normal(p)
    assert 'vaoc_switch_t0_z' not in svv(p) and 'idex_zoffset' not in svv(p), svv(p)
    # over 1 mm: out of the VAOC, nothing saved
    p = get_z_printer(svv={'idex_zoffset': -0.05})
    p.nozzle_switch['z']['extruder1'] = -8.4
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-9')
    raises(lambda: p.cmd('RAVEN_VAOC_GET_Z'), 'more than 1 mm')
    back_to_normal(p)
    assert near(svv(p)['idex_zoffset'], -0.05), svv(p)


def test_homing_at_the_vaoc_leaves_it_first():
    # 2026-12-08: G28 with T0 over the VAOC switch moved X straight out sideways at the back. Now: out of the VAOC
    # first (lift, Y middle, T1 parks, T0 centre), then the homing.
    p = get_z_printer()
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-7.5')
    p.cmd('RAVEN_VAOC_GET_Z')
    assert p.pos['y'] > 520 and near(p.pos['z'], 0), p.pos
    p.cmd('G28')
    assert any('out of the VAOC first' in m for m in p.messages), p.messages
    assert 'xyz' == ''.join(sorted(p.homed)), p.homed
    # T1's offset taken back off leaves a float crumb in the Z origin (1.7e-18 on the 500): the end move to Z 0
    # must not print it as "Z-1.7e-18" (Klipper: E-18, cold extrude error)
    p = get_z_printer()
    p.cmd('RAVEN_VAOC_SET_SEARCH_FLOOR Z=-7.5')
    p.origin['z'] = 1.734723475976807e-18
    p.cmd('RAVEN_VAOC_GET_Z')
    assert p.active_ex == 'extruder' and abs(p.pos['z']) < 1e-6, p.pos
    # VAOC running: G28 finishes it properly first (Z babystep back, LED off)
    p = vaoc_printer()
    p.cmd('RAVEN_VAOC_START')
    assert vaoc(p)['started']
    p.cmd('G28')
    assert not vaoc(p)['started'] and any('VAOC finished' in m for m in p.messages), p.messages
    # away from the VAOC: plain homing, no extra moves
    p = vaoc_printer()
    p.cmd('G28')
    p.cmd('G28')
    assert not any('out of the VAOC first' in m for m in p.messages), p.messages


def test_vaoc_result_in_the_console_q139():
    # Q139 = 1: the VAOC result (same rules as the page's pop-up, apps/pi-pages/src/vaoc-result.ts)
    p = vaoc_printer(svv={'idex_xoffset': -0.1803, 'idex_yoffset': -0.1528, 'idex_zoffset': 0.0225})
    p.cmd('RAVEN_VAOC_START')
    p.cmd('SAVE_VARIABLE VARIABLE=idex_xoffset VALUE=0.1102')
    p.cmd('SAVE_VARIABLE VARIABLE=idex_yoffset VALUE=-0.1023')
    p.cmd('RAVEN_VAOC_END')
    n = len(p.messages)
    p.cmd('RAVEN_VAOC_RESULT XY=checked')
    m = p.messages[n:]
    # one console block (RAVEN_RESPOND), not 3 entries
    assert m == ['VAOC result\nX/Y aligned (last 2 checks within ±0.030 mm), T1 offset X 0.1102 Y -0.1023, changed 0.295 mm\n'
                 'T1 Z offset +0.022 mm: good.\nReady for single, toolhead-change, copy and mirror prints.'], m
    for z, want in [(0.07, 'copy and mirror only with a 0.3 mm first layer'), (0.142, 'copy and mirror NOT recommended'),
                    (-0.3, "DON'T print copy or mirror")]:
        p.cmd('SAVE_VARIABLE VARIABLE=idex_zoffset VALUE=%s' % z)
        n = len(p.messages)
        p.cmd('RAVEN_VAOC_RESULT XY=hand Z_MEASURED=0')
        m = p.messages[n:]
        assert len(m) == 1 and 'set by hand' in m[0] and 'not measured in this run' in m[0] and want in m[0], m
    # shown again without parameters (page ?result=1, also after a Klipper restart): the last run's way and change
    p.macros['_RAVEN_VAOC_STATE']['vars']['start_offset'] = [0.0, 0.0]
    n = len(p.messages)
    p.cmd('RAVEN_VAOC_RESULT')
    m = p.messages[n:]
    assert len(m) == 1 and 'set by hand' in m[0] and 'changed 0.295 mm' in m[0] and 'not measured in this run' in m[0], m


def progress_steps(p):
    """The VAOC page's progress banner texts in order (_RAVEN_VAOC_SAY → _RAVEN_VAOC_STATE.progress)."""
    import ast
    out = []
    for line in p.log:
        if line.startswith('SET_GCODE_VARIABLE MACRO=_RAVEN_VAOC_STATE VARIABLE=progress VALUE='):
            out.append(ast.literal_eval(shlex.split(line)[-1].split('=', 1)[1]))
    return out


def test_vaoc_progress_banner_follows_the_printer():
    # user 2026-12-08: the page can't show the camera while homing/moving, so the macros say what happens next
    p = vaoc_printer()
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    steps = progress_steps(p)
    want = ['Checking the printer', 'Homing X, Y and Z (about a minute)', 'Single mode on T0, T1 parks', 'Camera and LED on',
            'T0 moves to the camera', 'T1 parks next to the camera', 'T0 moves over the camera',
            'T0 lowers to the camera focus height', 'T0 is over the camera']
    assert [x for x in steps if x in want] == want, steps
    assert vaoc(p)['progress'] == 'T0 is over the camera'
    # each text only once the moves before it are done (M400 first)
    for i, line in enumerate(p.log):
        if 'VARIABLE=progress' in line:
            assert p.log[i - 1] == 'M400', p.log[i - 2:i + 1]
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert 'Switching to T1' in progress_steps(p) and vaoc(p)['progress'] == 'T1 is over the camera'
    # finished: the banner text is cleared
    p.cmd('RAVEN_VAOC_END')
    assert vaoc(p)['progress'] == '' and 'Leaving the VAOC: Z up, T1 parks, T0 to the middle' in progress_steps(p)
    # an apostrophe in a text can't break the G-code line
    p.cmd('_RAVEN_VAOC_SAY MSG="T1\'s nozzle"')
    assert vaoc(p)['progress'] == 'T1’s nozzle', vaoc(p)['progress']


def test_vaoc_focus_per_tool_q142():
    # Q142 = 3 (2026-12-09): each tool keeps its own sharp height over the camera (machine Z); moving between the tools
    # lands each one sharp. Not set yet = the reference Z (as before).
    p = vaoc_printer(svv={'idex_xoffset': 0.0, 'idex_yoffset': 0.0, 'idex_zoffset': 0.04})
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    assert near(p.pos['z'], 10), p.pos
    p.run('G91\nG0 Z-0.15\nG90')  # the user brings T0 into focus
    p.cmd('RAVEN_VAOC_SAVE_FOCUS T=0')
    foc = lambda: p.macros['_RAVEN_VAOC_FOCUS']['vars']
    assert near(foc()['t0_z'], 9.85) and foc()['t1_z'] is None, foc()
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_FOCUS T=1'), 'T1 must be the tool over the camera')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    # not set yet: the reference Z in T1's G-code coordinates (its Z offset on), as before
    assert near(p.pos['z'] - p.origin['z'], 10), (p.pos, p.origin)
    p.run('G91\nG0 Z0.1\nG90')
    machine_t1 = p.pos['z']
    p.cmd('RAVEN_VAOC_SAVE_FOCUS T=1')
    assert near(foc()['t1_z'], machine_t1) and near(foc()['t0_z'], 9.85), foc()
    # between the tools: each to its own machine height, whatever its G-code offset
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    assert near(p.pos['z'], 9.85), p.pos
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.pos['z'], machine_t1), (p.pos, machine_t1)
    p.run('G91\nG0 Z1\nG90')
    p.cmd('RAVEN_VAOC_Z_FOCUS')
    assert near(p.pos['z'], machine_t1), p.pos
    # wrong heights / spots are refused
    p.run('G91\nG0 Z4\nG90')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_FOCUS T=1'), "that's not a focus")
    p.cmd('RAVEN_VAOC_END')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_FOCUS T=0'), "isn't started")


def test_vaoc_save_focus_t1_with_a_big_x_offset():
    # 2026-12-21 run 5 on the 500: T1 offset X -5.412, T1 centred over the camera sits at carriage X 215.63
    # (reference 210.22): the 5 mm check compared that with the reference and refused T1's focus
    p = vaoc_printer(svv={'idex_xoffset': -5.412, 'idex_yoffset': -0.133, 'idex_zoffset': 0.0})
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    p.cmd('RAVEN_VAOC_SET_REFERENCE')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    v = svv(p)
    assert near(p.pos['x'], v['idex_xcontrolpoint'] + 5.412), (p.pos, v)
    p.cmd('RAVEN_VAOC_SAVE_FOCUS T=1')
    assert near(p.macros['_RAVEN_VAOC_FOCUS']['vars']['t1_z'], p.pos['z'])
    # really off the camera (6 mm beyond where T1 belongs) is still refused
    p.run('G91\nG0 X6\nG90')
    raises(lambda: p.cmd('RAVEN_VAOC_SAVE_FOCUS T=1'), 'more than 5 mm from the camera')
    p.cmd('RAVEN_VAOC_END')


def test_vaoc_led_old_and_new_name():
    # 2026-12-13: written as VAOC_LED so Mainsail shows "VAOC LED"; configs written before still say vaoc_led
    for name in ('VAOC_LED', 'vaoc_led'):
        p = vaoc_printer(**{'neopixel__VAOC_LED': None, 'neopixel__' + name: {}})
        p.cmd('RAVEN_VAOC_LED ON=1')
        assert p.leds[name] == (1, 1, 1), p.leds
        p.cmd('RAVEN_VAOC_LED ON=0')
        assert p.leds[name] == (0, 0, 0) and not vaoc(p)['led']
    p = vaoc_printer(neopixel__VAOC_LED=None)
    p.cmd('RAVEN_VAOC_LED ON=1')
    assert any('no VAOC light' in m for m in p.messages), p.messages


def test_vaoc_focus_from_the_calibration_file():
    # the page keeps the focus heights in ravenos-calibration.cfg (printer.cfg includes it last): Klipper merges the
    # section into vaoc.cfg's _RAVEN_VAOC_FOCUS, so a restart keeps them
    over = '[gcode_macro _RAVEN_VAOC_FOCUS]\nvariable_t0_z: 9.62\nvariable_t1_z: 9.71\n'
    p = printer(extra_cfg=[VAOC_CFG, over], t1_filament=False, neopixel__VAOC_LED={})
    p.extra['filament_switch_sensor toolhead_filament_sensor_t0']['filament_detected'] = False
    p.hi['y'] = 533.65
    p.cmd('RAVEN_VAOC_START')
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=0')
    assert near(p.pos['z'], 9.62), p.pos
    p.cmd('RAVEN_VAOC_LOAD_TOOL T=1')
    assert near(p.pos['z'], 9.71), p.pos


# ---- slicer profiles made for RatOS: start G-code → our post-processor → macros
def post_process(text):
    spec = importlib.util.spec_from_file_location('ravenos_gcode', os.path.join(MACROS, '..', 'scripts', 'ravenos-gcode.py'))
    pp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pp)
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, 'print.gcode')
        open(path, 'w').write(text)
        res = pp.process(path)
        return res, open(path).read()


def slicer_file(name, initial, tools):
    """A small two-layer file with relative E, the way the slicer writes it."""
    out = slicers.HEADER[name] + slicers.fill(slicers.IDEX[name], initial=initial) + '\n'
    if name != 'SuperSlicer':  # SuperSlicer with "Only custom Start G-Code" sends no extrusion mode of its own
        out += 'M83\n'
    out += 'T%d\n' % initial
    for layer in (1, 2):
        out += slicers.fill(slicers.LAYER, layer=layer) + '\n'
        if layer == 2 and name != 'PrusaSlicer':
            out += 'M104 S%d\n' % (slicers.OTHER1 if initial else slicers.OTHER0)
        order_ = tools if layer == 1 else tools[::-1]
        for k, t in enumerate(order_):
            if k:
                out += 'T%d\n' % t
            y = 110 + 20 * t
            out += 'G1 X110 Y%d F9000\nG1 Z%.1f F600\nG1 X190 Y%d E3 F3000\nG1 X190 Y%d E0.2\n' % (y, 0.2 * layer, y, y + 5)
    return out + 'END_PRINT\n'


def test_every_ratos_slicer_profile_prints():
    for name in slicers.IDEX:
        for initial, tools in ((0, [0]), (1, [1]), (0, [0, 1]), (1, [1, 0])):
            what = (name, initial, tools)
            res, text = post_process(slicer_file(name, initial, tools))
            assert res['used_tools'] == [str(t) for t in tools], (what, res)
            p = printer()
            p.print_state = 'printing'
            seen = {}
            for line in text.split('\n'):
                if line.startswith('END_PRINT'):
                    assert p.stats_info == {'TOTAL_LAYER': 40, 'CURRENT_LAYER': 2}, (what, p.stats_info)
                    break
                p.cmd(line)
                if line.startswith('START_PRINT'):
                    assert p.bed['target'] == slicers.BED, what
                    assert p.active_ex == ('extruder1' if initial else 'extruder'), what
                    assert p.abs_e == (name != 'SuperSlicer'), what
                    for t, temp in ((0, slicers.T0), (1, slicers.T1)):
                        h = p.heaters['extruder1' if t else 'extruder']
                        assert h['target'] == (temp if t in tools else 0), (what, t, h)
                if ' E' in line and line.startswith('G1'):
                    seen[p.active_ex] = True
                    assert not p.abs_e, what
            assert sorted(seen) == sorted('extruder1' if t else 'extruder' for t in tools), (what, seen)
            p.cmd('END_PRINT')
            assert p.heaters['extruder']['target'] == 0 and p.heaters['extruder1']['target'] == 0, what


def test_own_steps_on_idex():
    names = ['START_PRINT', 'START_PRINT_BEFORE_HOMING', 'START_PRINT_AFTER_HEATING_BED', 'START_PRINT_BED_MESH', 'START_PRINT_PARK',
             'START_PRINT_AFTER_HEATING_EXTRUDER', 'END_START_PRINT', 'END_PRINT_BEFORE_HEATERS_OFF', 'END_PRINT_AFTER_HEATERS_OFF',
             'END_PRINT_PARK', 'END_PRINT_FINISHED']
    own = ['[gcode_macro _USER_%s]\ngcode:\n  M118 %s\n  G91\n' % (n, n) for n in names]
    for mode in ('single', 'copy', 'mirror'):
        args = TWO if mode == 'single' else 'EXTRUDER_TEMP=220 BED_TEMP=60 MIN_X=200 MAX_X=300 TOTAL_TOOLSHIFTS=0 IDEX_MODE=' + mode
        p, plain = printer(extra_cfg=own), printer()
        for q in (p, plain):
            start(q, args)
        assert p.carr == plain.carr and p.pos == plain.pos and p.abs_xyz, (mode, p.carr, plain.carr)
        i = p.log.index('M118 START_PRINT_AFTER_HEATING_EXTRUDER')
        assert any(l.startswith('TEMPERATURE_WAIT SENSOR=extruder1 MINIMUM') for l in p.log[:i]), mode
        for q in (p, plain):
            q.cmd('END_PRINT')
        assert p.carr == plain.carr and p.carr[1]['mode'] == 'INACTIVE', (mode, p.carr)
        assert [l[5:] for l in p.log if l.startswith('M118')] == names, (mode, p.log)


# ---- RatOS's smaller settings on an IDEX (design-ratos-parity.md §5)
def test_temperatures_in_copy_mode_and_standby():
    p = printer(extra_cfg=['[gcode_macro T1]\nvariable_temperature_offset: 5\n'])
    p.cmd('G28')
    p.cmd('IDEX_COPY')
    p.cmd('M104 S230')  # the slicer's second-layer temperature: both tools print
    assert p.heaters['extruder']['target'] == 230 and p.heaters['extruder1']['target'] == 235
    p.cmd('M109 S240')
    assert p.heaters['extruder']['temperature'] == 240 and p.heaters['extruder1']['temperature'] == 245
    p.cmd('IDEX_SINGLE')
    p.cmd('M104 S200')
    assert p.heaters['extruder']['target'] == 200 and p.heaters['extruder1']['target'] == 245
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_toolchange_standby_temp: 150\nvariable_temperature_offset: 3\n'])
    start(p)
    assert p.heaters['extruder1']['target'] == 153
    p.cmd('M104 S235 T1')
    assert p.heaters['extruder1']['target'] == 153, 'a waiting tool heated up'
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    assert p.heaters['extruder1']['target'] == 243 and p.heaters['extruder']['target'] == 153
    p.cmd('M104 S0 T0')
    assert p.heaters['extruder']['target'] == 0


def test_filament_values_per_tool():
    p = printer(extra_cfg=['[gcode_macro T1]\nvariable_purge_after_load: 33\nvariable_enable_runout_detection: False\n'])
    p.cmd('LOAD_FILAMENT TOOLHEAD=1')
    assert 'G1 E33.0 F300' in p.log, p.log
    p.log.clear()
    p.cmd('LOAD_FILAMENT TOOLHEAD=0')
    assert 'G1 E33.0 F300' not in p.log
    p.cmd('G28')
    start(p)
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=1')
    assert not p.paused


def test_set_center_kinematic_position_on_idex():
    for name in ('SET_CENTER_KINEMATIC_POSITION',):
        p = printer()
        p.cmd('G28')
        p.cmd('T1')
        p.cmd(name)
        assert (p.carr[0]['x'], p.carr[1]['x']) == (125, 375) and p.active_ex == 'extruder' and p.primary() == 0, p.carr
        p.cmd('G28')
        assert p.homed == 'xyz'
    raises(lambda: printer().cmd('PID_CALIBRATE_HOTEND'), 'TOOLHEAD=0')


def test_led_per_tool():
    p = printer(neopixel__nozzle_led_t0={}, neopixel__nozzle_led_t1={})
    start(p)
    assert p.leds == {'nozzle_led_t0': (1, 1, 1), 'nozzle_led_t1': (1, 1, 1)}, p.leds
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_toolchange_standby_temp: 150\n'], neopixel__nozzle_led_t0={}, neopixel__nozzle_led_t1={})
    start(p)
    assert p.leds == {'nozzle_led_t0': (1, 1, 1), 'nozzle_led_t1': (1, 0.5, 0)}, p.leds
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    assert p.leds == {'nozzle_led_t0': (1, 0.5, 0), 'nozzle_led_t1': (1, 1, 1)}, p.leds
    p = printer(neopixel__nozzle_led_t0={}, neopixel__nozzle_led_t1={})
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0 USED_TOOLS=0')
    assert p.leds['nozzle_led_t1'] == (0, 0, 1), p.leds



def test_printer_led_follows_the_printing_tool_q460():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_toolchange_standby_temp: 150\n'], neopixel__printer_led={})  # lower case, as Klipper's configfile.settings
    start(p)
    assert p.leds['PRINTER_LED'] == (1, 1, 1), p.leds  # T0 prints, T1 on standby: the strip shows T0's colour
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    assert p.leds['PRINTER_LED'] == (1, 1, 1), p.leds

def test_plain_on_off_led_per_tool_q274():
    pins = {'output_pin__nozzle_led_t0': {'pin': 'PA1'}, 'output_pin__nozzle_led_t1': {'pin': 'PA2'}}
    p = printer(**pins)
    start(p)
    assert p.pins == {'nozzle_led_t0': 1, 'nozzle_led_t1': 1}, p.pins
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_toolchange_standby_temp: 150\n'], **pins)
    start(p)
    assert p.pins == {'nozzle_led_t0': 1, 'nozzle_led_t1': 0}, p.pins  # parked tool off
    p.cmd('G1 X160 Y160 Z0.2 F9000')
    p.cmd('T1 X120 Y60')
    assert p.pins == {'nozzle_led_t0': 0, 'nozzle_led_t1': 1}, p.pins
    p = printer(**pins)
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0 USED_TOOLS=0')
    assert p.pins == {'nozzle_led_t0': 1, 'nozzle_led_t1': 0}, p.pins  # unused tool off


def test_auto_z_at_print_start_q253():
    old = {**VAOC_DONE, 'idex_zoffset': -0.12}
    p = switch_printer(svv=old)
    p.nozzle_switch['growth'] = {}
    p.nozzle_switch['z']['extruder1'] = 0.65  # T1 0.03 mm longer than last time
    p.cmd('SET_GCODE_OFFSET Z=0.04')          # the user's babystep
    start(p)
    assert near(svv(p)['idex_zoffset'], -0.15), svv(p)
    assert svv(p)['vaoc_switch_t0_z'] == 0.50 and svv(p)['vaoc_switch_t1_z'] == 0.62, svv(p)
    assert [(e, t) for e, t, _ in p.switch_probes] == [('extruder', 150.0), ('extruder1', 150.0)], p.switch_probes
    order(p.log, 'Z_TILT_ADJUST', 'RAVEN_NOZZLE_PROBE', 'RAVEN_NOZZLE_PROBE', 'SAVE_VARIABLE VARIABLE=idex_zoffset', 'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE')
    assert p.active_ex == 'extruder' and p.heaters['extruder1']['target'] == 240
    assert vaoc(p)['progress'] == '' and near(vaoc(p)['offset_z'], -0.15)
    p.cmd('END_PRINT')
    assert near(p.origin['z'], 0.04), p.origin


def test_auto_z_only_when_it_counts():
    def probes(args=TWO, **kw):
        p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12}, **kw)
        p.nozzle_switch['growth'] = {}
        start(p, args)
        return len(getattr(p, 'switch_probes', [])), p
    assert probes()[0] == 2
    assert probes('EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0 USED_TOOLS=0')[0] == 0
    n, p = probes('EXTRUDER_TEMP=90,240 BED_TEMP=60 INITIAL_TOOL=1 USED_TOOLS=1')  # T1 only: T0's temperature doesn't count
    assert n == 2 and p.switch_probes[0][1] == 150 and p.heaters['extruder']['target'] == 0
    n, p = probes(clicks=False)
    assert n == 0 and any("isn't measured before this print" in m for m in p.messages)
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12})
    p.macros['RAVENOS']['vars']['auto_z_offset_calibration'] = False
    start(p)
    assert not hasattr(p, 'switch_probes')


def test_auto_z_stops_the_print_when_it_cant_be_right():
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12})
    p.nozzle_switch['growth'] = {}
    p.nozzle_switch['z']['extruder1'] = 0.95  # plastic on T1's tip
    raises(lambda: start(p), 'Clean both nozzles')
    assert svv(p)['idex_zoffset'] == -0.12 and p.pos['y'] < 300 and p.active_ex == 'extruder', (svv(p), p.pos)
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12})
    p.nozzle_switch['z']['extruder'] = -3.0   # no click
    raises(lambda: start(p), 'no trigger')
    assert svv(p)['idex_zoffset'] == -0.12 and p.pos['y'] < 300, p.pos


def test_auto_z_wipes_at_the_oozeguard():
    guard = ''.join('[gcode_macro T%d]\nvariable_has_oozeguard: True\n' % t for t in (0, 1))
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12})
    p.nozzle_switch['growth'] = {}
    start(p)
    assert not any('-32.6' in l for l in p.log)
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12}, extra_cfg=[guard])
    p.nozzle_switch['growth'] = {}
    start(p)
    order(p.log, 'G1 X-57.6', 'G1 X-32.6', 'G1 X-57.6', 'G1 X-32.6', 'G1 X-57.6', 'G1 X557.6', 'G1 X532.6', 'RAVEN_NOZZLE_PROBE')


# ------------------------------------------------------------------------------------- nozzle brush (Q405–Q410)
BRUSH = ('[gcode_macro _RAVEN_WIPE_CONFIG]\nvariable_scrub_pattern: "x"\nvariable_t0_x_start: -49\nvariable_t0_x_end: -18\n'
         'variable_t0_y_start: 5\nvariable_t0_y_end: 5\nvariable_t1_x_start: 542\nvariable_t1_x_end: 510\n'
         'variable_t1_y_start: 5\nvariable_t1_y_end: 5\nvariable_z_safe_height: 20\nvariable_z_scrub_height: 5\n'
         'variable_scrub_speed: 6000\nvariable_scrub_count: 2\n')
BRUSH_ON = '[gcode_macro RavenOS]\nvariable_nozzle_wipe_enable: True\n'


def brush_log(p):
    return [l.rsplit(' F', 1)[0] for l in p.log if l.startswith('G0 X') and l.endswith('F6000')]


def test_brush_idex_both_tools_before_the_switch_and_before_printing_q406():
    p = switch_printer(svv={**VAOC_DONE, 'idex_zoffset': -0.12}, extra_cfg=[BRUSH_ON, BRUSH])
    p.nozzle_switch['growth'] = {}
    start(p)
    # Z touch: both tools touch the VAOC switch → both wipe (T1 first, T0 = active last); then both again before printing
    assert brush_log(p) == ['G0 X510.0', 'G0 X542.0', 'G0 X-18.0', 'G0 X-49.0'] * 2, brush_log(p)
    order(p.log, 'Z_TILT_ADJUST', 'SET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=150.0',
          'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150.0', 'G0 X510.0 F6000', 'G0 X-18.0 F6000',
          'RAVEN_NOZZLE_PROBE', 'RAVEN_NOZZLE_PROBE', 'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE',
          'G0 X510.0 F6000', 'G0 X-18.0 F6000', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220.0')
    assert p.active_ex == 'extruder' and p.heaters['extruder1']['target'] == 240


def test_brush_idex_one_tool_print():
    p = printer(extra_cfg=[BRUSH_ON, BRUSH])
    start(p, 'EXTRUDER_TEMP=220 BED_TEMP=60 INITIAL_TOOL=0 TOTAL_TOOLSHIFTS=0 USED_TOOLS=0')
    # no switch touch (T1 unused); Beacon true zero with T0, then before printing T0 only
    assert brush_log(p) == ['G0 X-18.0', 'G0 X-49.0'] * 2, brush_log(p)
    assert p.heaters['extruder1']['target'] == 0


def test_brush_idex_t1_ignores_its_tool_offset():
    p = printer(extra_cfg=[BRUSH], svv={'idex_xoffset': 0.4, 'idex_yoffset': -0.2})
    p.cmd('G28')
    p.cmd('NOZZLE_WIPE TOOL=1')
    # T1's G-code offset is taken out: the nozzle lands on the brush wherever VAOC put the offset
    # (T1 active: G-code X = machine X - (-0.4), Y = machine Y - 0.2)
    assert brush_log(p) == ['G0 X510.4', 'G0 X542.4'], brush_log(p)
    order(p.log, 'G0 X542.4 Y4.8', 'G0 X510.4 F6000')
    assert p.active_ex == 'extruder', 'back to the tool that was active'


def test_brush_idex_checks_t1_and_its_travel():
    p = printer(extra_cfg=[BRUSH_ON, BRUSH.replace('variable_t1_x_start: 542', 'variable_t1_x_start: "?"')])
    raises(lambda: start(p), 't1_x_start is empty, enter your value')
    assert not any(l.startswith('G28') for l in p.log)
    p = printer(extra_cfg=[BRUSH.replace('variable_t1_x_start: 542', 'variable_t1_x_start: 570')])
    p.cmd('G28')
    raises(lambda: p.cmd('NOZZLE_WIPE'), "t1_x_start 570 is outside T1's X travel (0.0 to 559.6)")
    p = printer(extra_cfg=[BRUSH.replace('variable_t0_x_start: -49', 'variable_t0_x_start: -70')])
    p.cmd('G28')
    raises(lambda: p.cmd('NOZZLE_WIPE TOOL=0'), "t0_x_start -70 is outside T0's X travel (-59.6 to 500.0)")


def test_chamber_preheat_stirs_with_the_default_tools_fan_only():
    p = printer(['[gcode_macro RavenOS]\nvariable_chamber_heater_enable: True\n'], temperature_sensor__chamber={})
    start(p, TWO + ' CHAMBER_TEMP=45')
    order(p.log, 'G0 Z100.0', 'SET_FAN_SPEED FAN=part_fan_t0 SPEED=0.35', 'M140 S115',
          'TEMPERATURE_WAIT SENSOR="temperature_sensor chamber" MINIMUM=45.0', 'SET_FAN_SPEED FAN=part_fan_t0 SPEED=0', 'G28 Z')
    assert not any(l.startswith('SET_FAN_SPEED FAN=part_fan_t1 SPEED=0.35') for l in p.log)
    p.cmd('END_PRINT')
    assert p.timers['_RAVEN_CHAMBER_HOLD'] == 0


def asked(p):
    return len([m for m in p.messages if m.startswith('action:prompt_begin VAOC calibration not done yet')])


def test_no_copy_mirror_or_t1_print_before_vaoc_q622():
    done = lambda p: p.macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done']
    one = TWO.replace('220,240', '220').replace('215,235', '215').replace('USED_TOOLS=0,1', 'USED_TOOLS=0').replace('TOOLSHIFTS=2', 'TOOLSHIFTS=0')
    # picked by hand: the box, nothing moves, the mode stays single
    for c in ('IDEX_COPY', 'IDEX_MIRROR'):
        p = vaoc_printer()
        n = len(p.log)
        p.cmd(c)
        assert asked(p) == 1 and not p.homed and not any(l.startswith(('G0', 'G1', 'G28', 'SET_DUAL')) for l in p.log[n:]), p.log[n:]
    # a print: cancelled before anything heats or moves, no red error
    for args in (one + ' IDEX_MODE=copy', one + ' IDEX_MODE=mirror', TWO, one.replace('INITIAL_TOOL=0', 'INITIAL_TOOL=1').replace('USED_TOOLS=0', 'USED_TOOLS=1')):
        p = vaoc_printer()
        n = len(p.log)
        start(p, args)
        assert asked(p) == 1 and p.print_state == 'cancelled' and not p.homed, args
        assert not any(l.startswith(('G0', 'G1', 'G28', 'M104', 'M109', 'M140', 'M190', 'SET_HEATER')) for l in p.log[n:]), p.log[n:]
    # T0 alone prints as before; with remapping it prints with T1, so it asks
    p = vaoc_printer()
    start(p, one)
    assert not asked(p) and p.print_state == 'printing' and p.homed == 'xyz'
    p = vaoc_printer()
    idex(p)['remap'] = True
    start(p, one)
    assert asked(p) == 1 and p.print_state == 'cancelled'
    # an IDEX without a VAOC camera can't do VAOC: not asked
    p = printer()
    p.cmd('IDEX_COPY')
    assert not asked(p) and p.homed == 'xyz'
    # No: closed, nothing moves. Yes: homes and says where to go
    p = vaoc_printer()
    p.cmd('IDEX_COPY')
    p.cmd('_RAVEN_VAOC_ASK_NO')
    assert p.messages[-2] == 'action:prompt_end' and not p.homed
    p.cmd('_RAVEN_VAOC_ASK_YES')
    assert p.homed == 'xyz' and any('click VAOC in Mainsail' in m for m in p.messages)
    # offsets saved before this check existed count, also 0 after the endstop took them over
    for old in ({'idex_xoffset': 0.3}, {'idex_yoffset': -0.1}, {'idex_xoffset': 0.0, 'idex_yoffset': 0.0, 'vaoc_last_result': 'checked,1'}):
        p = vaoc_printer(svv=dict(old))
        assert done(p) and svv(p)['vaoc_xy_done'] is True and svv(p)['vaoc_z_done'] is True, (old, svv(p))
        p.cmd('IDEX_COPY')
        assert not asked(p)
    # Reset asks again
    p.cmd('RAVEN_VAOC_RESET_OFFSET')
    assert not done(p) and svv(p)['vaoc_xy_done'] is False


def test_vaoc_done_needs_xy_and_height_q622():
    done = lambda p: p.macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done']
    # started and left again: the starting point from the switch centres isn't a measurement
    p = switch_printer(svv={'vaoc_switch_t1_x': 250.4}, clicks=False)
    p.cmd('RAVEN_VAOC_START')
    assert near(svv(p)['idex_xoffset'], -0.4) and not done(p)
    again = vaoc_printer(svv=dict(svv(p)), raven_nozzle_probe=dict(SWITCH))
    assert not done(again), svv(again)
    # Auto align's X/Y saved, the height not yet
    p.cmd('RAVEN_VAOC_ADJUST_OFFSET DONE=1')
    assert svv(p)['vaoc_xy_done'] is True and not done(p)
    p.cmd('RAVEN_VAOC_END')
    p.nozzle_switch['z'] = {'extruder': -6.5, 'extruder1': -6.6}
    svv(p)['vaoc_switch_t1_x'] = 250.0  # the model has one switch spot for both tools
    p.cmd('RAVEN_VAOC_GET_Z')
    assert done(p), svv(p)
    assert vaoc_printer(svv=dict(svv(p)), raven_nozzle_probe=dict(SWITCH)).macros['_RAVEN_VAOC_ASK']['vars']['vaoc_done']
    # without a switch X/Y is enough
    p = vaoc_printer()
    p.cmd('_RAVEN_VAOC_DONE XY=1')
    assert done(p)


def main():
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith('test_')]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print('ok   ', name)
        except Exception:
            failed += 1
            print('FAIL ', name)
            traceback.print_exc()
    print('\n%d passed, %d failed' % (len(tests) - failed, failed))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
