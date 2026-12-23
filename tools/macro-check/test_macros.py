# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""
Scenarios for the RavenOS macros (T6 step 4, docs/design-t6-config-writer.md "Step 4"). Made-up printer data.

  python3 test_macros.py [path/to/RavenOS/macros]

Needs Jinja2 2.11.3 + MarkupSafe 1.1.1 (Klipper's pinned versions), e.g. in a venv.
"""
import glob
import os
import sys
import traceback

from klipper_sim import KlipperError, Printer
import slicers

HERE = os.path.dirname(os.path.abspath(__file__))
MACROS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', '..', '..', 'RavenOS', 'macros')
TEXTS = [open(f).read() for f in sorted(glob.glob(os.path.join(MACROS, '*.cfg')))]

LIMITS = {'min': (0.0, -10.0, -5.0), 'max': (400.0, 410.0, 380.0)}


def settings(**over):
    s = {
        'extruder': {'min_extrude_temp': 170.0, 'max_extrude_only_distance': 200.0, 'nozzle_diameter': 0.4, 'filament_diameter': 1.75},
        'heater_bed': {},
        'stepper_x': {'endstop_pin': '^PG6'},
        'stepper_y': {'endstop_pin': '^PG9'},
        'stepper_z': {'endstop_pin': 'probe:z_virtual_endstop'},
        'probe': {'x_offset': -30.0, 'y_offset': 15.0, 'z_offset': 1.2},
        'bed_mesh': {'mesh_min': (20.0, 20.0), 'mesh_max': (380.0, 380.0)},
        'z_tilt': {},
        'fan': {},
        'exclude_object': {},
        'idle_timeout': {'timeout': 1800.0},
        'filament_switch_sensor toolhead_filament_sensor_t0': {},
        'force_move': {'enable_force_move': True},
    }
    for k, v in over.items():
        k = k.replace('__', ' ')
        if v is None:
            s.pop(k, None)
        else:
            s[k] = v
    return s


def printer(extra_cfg=(), objects=(), detected=True, started=True, sensor_on=True, **over):
    p = Printer(TEXTS + list(extra_cfg), settings(**over), LIMITS, {
        'exclude_object': {'objects': list(objects)},
        'filament_switch_sensor toolhead_filament_sensor_t0': {'filament_detected': detected, 'enabled': sensor_on},
    })
    if started:
        p.startup()
    return p


def order(log, *wanted):
    """Each wanted line (prefix match) appears in the log, in this order."""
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


def start(p, args='EXTRUDER_TEMP=240 BED_TEMP=60 X0=150 Y0=150 X1=250 Y1=250 TOTAL_LAYER_COUNT=40'):
    p.print_state = 'printing'
    p.cmd('START_PRINT ' + args)


# ---------------------------------------------------------------------------------------------------------- tests
def test_start_print_order_q91():
    p = printer()
    start(p)
    # Home, probe soaks at the centre at Z 2 while the bed heats, level, mesh, nozzle heats at the centre (user 2026-12-14), prime.
    order(p.log, 'SET_PRINT_STATS_INFO TOTAL_LAYER=40', 'M140 S60', 'G28 X', 'G28 Y', 'G28 Z', 'M104 S150',
          'RAVEN_HOMING_MOVE X=200.0 Y=200.0', 'G0 Z2', 'M190 S60', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=150.0 MAXIMUM=155.0',
          'Z_TILT_ADJUST', 'G28 Z', 'BED_MESH_CALIBRATE MESH_MIN=145.0,145.0 MESH_MAX=255.0,255.0', 'M104 S240',
          'G0 X200.0 Y200.0', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240.0 MAXIMUM=245.0', 'G1 E28.0 F300')
    assert p.extruder['target'] == 240 and p.bed['target'] == 60
    assert p.fans['fan'] == 0, p.fans


def test_heat_soak_switch_q249():
    # off from the start; on = 15 min after the bed is hot and before levelling; the switch counts for every print
    p = printer()
    start(p)
    assert p.soaked == []
    p = printer()
    p.cmd('SET_PIN PIN=heat_soak VALUE=1.00')
    start(p)
    order(p.log, 'M190 S60', 'RAVEN_HEAT_SOAK TIME=900', 'Z_TILT_ADJUST', 'BED_MESH_CALIBRATE')
    p.cmd('END_PRINT')
    start(p)
    assert p.soaked == [900.0, 900.0]
    p.cmd('END_PRINT')
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=0')
    assert len(p.soaked) == 2, 'soaked a cold bed'


def test_heat_soak_ratos_commands():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_bed_heat_soak_time: 600\nvariable_hotend_heat_soak_time: 30\n'])
    v = p.macros['RAVENOS']['vars']
    start(p)  # a time in printer.cfg = on, as RatOS
    assert p.soaked == [600.0]
    order(p.log, 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240.0', 'G4 P30000', 'G1 E28.0 F300')
    p.cmd('END_PRINT')
    p.cmd('USE_NO_HEATSOAK')
    start(p)
    assert p.soaked == [600.0]
    p.cmd('USE_FIXED_HEATSOAK DURATION=2.5')
    assert p.soak_on and p.macros['RAVENOS']['vars']['bed_heat_soak_time'] == 150
    assert '2.5 min' in p.messages[-1], p.messages[-1]
    p.cmd('USE_FIXED_HEATSOAK')
    assert p.macros['RAVENOS']['vars']['bed_heat_soak_time'] == 600
    p.cmd('USE_FIXED_HEATSOAK DURATION=0')
    assert not p.soak_on and p.macros['RAVENOS']['vars']['bed_heat_soak_time'] == 600
    p.cmd('HEATSOAK_SETTINGS bed_heat_soak_time=300 hotend_heat_soak_time=0')
    v = p.macros['RAVENOS']['vars']
    assert p.soak_on and v['bed_heat_soak_time'] == 300 and v['hotend_heat_soak_time'] == 0
    assert 'heat soak on, bed 300 s, hotend 0 s' in p.messages[-1], p.messages[-1]
    p.cmd('HEATSOAK_SETTINGS bed_heat_soak_time=0')
    assert not p.soak_on
    p.cmd('RESET_HEATSOAK_SETTINGS')
    assert 'heat soak on, bed 600 s, hotend 30 s' in p.messages[-1], p.messages[-1]
    for bad in ('USE_FIXED_HEATSOAK DURATION=abc', 'USE_FIXED_HEATSOAK DURATION=-1', 'HEATSOAK_SETTINGS bed_heat_soak_time=x'):
        raises(lambda: p.cmd(bad), '0 or more')
    raises(lambda: p.cmd('HEATSOAK_SETTINGS foo=1'), 'has no foo')


def test_start_print_stops_until_the_probe_is_calibrated_q241():
    for over, text in ((dict(probe={'x_offset': 0.0, 'y_offset': 0.0, 'z_offset': 0.0}), 'PROBE_CALIBRATE'),
                       (dict(probe=None, bltouch={'x_offset': 0.0, 'y_offset': 0.0, 'z_offset': 0.0}), 'PROBE_CALIBRATE'),
                       (dict(BEACON, beacon__model__default=None), 'BEACON_RAVENOS_CALIBRATE')):
        p = printer(**over)
        raises(lambda: start(p), text)
        assert not any(l.startswith(('M140', 'M104', 'G28', 'G0', 'G1')) for l in p.log), p.log


def test_start_print_levels_and_homes_only_once():
    p = printer()
    start(p)
    p.cmd('END_PRINT')
    p.cmd('G28')
    p.log.clear()
    start(p)
    assert not any(l.startswith('G28') or l == 'Z_TILT_ADJUST' for l in p.log), p.log


def test_start_print_park_primeblob():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_start_print_park_in: "primeblob"\n'])
    start(p)
    i = next(n for n, l in enumerate(p.log) if l.startswith('TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240'))
    order(p.log[:i], 'M104 S240', 'G0 Z3 F900', 'G0 X380.0 Y20.0')


def test_z_homes_with_the_nozzle_at_the_centre_q403():
    # Q403 = 1 (as RatOS): the nozzle goes to the centre, the probe measures at its offset (-30, 15) beside it
    p = printer()
    p.cmd('G28')
    i = p.log.index('G28 Z')
    travel = [l for l in p.log[:i] if l.startswith('RAVEN_HOMING_MOVE X')][-1]
    assert travel.startswith('RAVEN_HOMING_MOVE X=200.0 Y=200.0'), travel  # no bed_size: middle of the axis travel
    assert p.homed == 'xyz'


def test_z_home_centre_is_the_bed_not_the_axis_travel():
    # the 500 IDEX: X travel -59.6..500 (T0's park beside the bed) put the nozzle at 220.2 instead of the bed centre 250
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_bed_size: [300, 340]\n'])
    p.cmd('G28')
    i = p.log.index('G28 Z')
    moves = [l for l in p.log[:i] if l.startswith('RAVEN_HOMING_MOVE')]
    assert moves[-1].startswith('RAVEN_HOMING_MOVE X=150.0 Y=170.0'), moves
    # after X and after Y each axis goes to the bed centre too
    assert any(l.startswith('RAVEN_HOMING_MOVE X=150.0 S') for l in moves) and any(l.startswith('RAVEN_HOMING_MOVE Y=170.0 S') for l in moves), moves


def test_z_endstop_homes_the_nozzle_at_the_centre():
    p = printer(stepper_z={'endstop_pin': '^PG10'})
    p.cmd('G28')
    i = p.log.index('G28 Z')
    assert [l for l in p.log[:i] if l.startswith('RAVEN_HOMING_MOVE X')][-1].startswith('RAVEN_HOMING_MOVE X=200.0 Y=200.0')


def test_sensorless_homing():
    sl = dict(stepper_x={'endstop_pin': 'tmc2209_stepper_x:virtual_endstop'}, stepper_y={'endstop_pin': 'tmc2209_stepper_y:virtual_endstop'})
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_sensorless_x_current: 0.55\n'], **sl)
    p.cmd('G28')
    # each axis goes to its middle before the next one homes
    order(p.log, 'RAVEN_SENSORLESS_HOME AXIS=X CURRENT=0.55 ACCEL=1000', 'RAVEN_HOMING_MOVE X=200.0 S', 'RAVEN_SENSORLESS_HOME AXIS=Y CURRENT=0.9 ACCEL=1000',
          'RAVEN_HOMING_MOVE Y=200.0 S', 'G28 Z')
    assert 'G28 X' not in p.log and p.homed == 'xyz'
    # only Y: X keeps its normal endstop
    p = printer(stepper_y=sl['stepper_y'])
    p.cmd('G28')
    order(p.log, 'G28 X', 'RAVEN_SENSORLESS_HOME AXIS=Y', 'G28 Z')


def test_g28_x_alone_leaves_y_and_z_unhomed():
    p = printer()
    p.cmd('G28 X')
    assert p.homed == 'x', p.homed


def test_g28_z_homes_x_and_y_first():
    # never "home first" (user 2026-12-14): G28 Z homes the X and Y that aren't homed, then Z
    p = printer()
    p.cmd('G28 Z')
    order(p.log, 'G28 X', 'G28 Y', 'G28 Z')
    assert p.homed == 'xyz', p.homed
    p = printer()
    p.cmd('G28 X')
    p.log.clear()
    p.cmd('G28 Z')
    assert 'G28 X' not in p.log and p.homed == 'xyz', p.log


def test_adaptive_mesh_from_object_labels():
    p = printer(objects=[{'name': 'part'}])
    start(p)
    order(p.log, 'BED_MESH_CALIBRATE ADAPTIVE=1 ADAPTIVE_MARGIN=5')


def test_full_mesh_without_print_area():
    p = printer()
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60')
    assert 'BED_MESH_CALIBRATE PROFILE="ravenos"' in p.log, p.log  # Q517: kept as 'ravenos'


def test_mesh_off_loads_default_or_says_so():
    off = ['[gcode_macro RavenOS]\nvariable_calibrate_bed_mesh: False\n']
    p = printer(extra_cfg=off)
    start(p)
    assert not any(l.startswith('BED_MESH_CALIBRATE') for l in p.log)
    assert any('no saved' in m for m in p.messages), p.messages
    p = printer(extra_cfg=off)
    p.mesh_profiles['ravenos'] = {}
    start(p)
    assert 'BED_MESH_PROFILE LOAD="ravenos"' in p.log


def test_qgl_printer():
    p = printer(z_tilt=None, quad_gantry_level={})
    start(p)
    order(p.log, 'QUAD_GANTRY_LEVEL', 'G28 Z')


def test_start_print_needs_extruder_temp():
    raises(lambda: start(printer(), 'BED_TEMP=60'), 'EXTRUDER_TEMP')


def test_prime_blob_front_right_by_default():
    p = printer()
    start(p)
    spot = p.macros['_RAVEN_PRIME_SPOT']['vars']
    assert (spot['x'], spot['y'], spot['dx'], spot['dy']) == (380.0, 20.0, 0, 1), spot
    # as RatOS: down next to the spot, 28 mm in one push, up with 5 mm, across, a short line, away: 50 mm along Y
    order(p.log, 'G0 X380.0 Y35.0', 'G0 Z0.5 F900', 'G0 X380.0 Y20.0', 'G1 E28.0 F300', 'M106 S102', 'G1 Z5.0 E5 F100',
          'G1 X380.0 Y35.0 Z5.0 E1.0 F3000', 'G1 X380.0 Y40.0 Z3.8 E0.2 F3000', 'G1 X380.0 Y62.0 Z0.2 E0.2 F3000', 'M106 S0',
          'G1 X380.0 Y66.0 E0.6 F3000', 'G0 X380.0 Y70.0', 'G0 Z2.0')


def test_prime_direction():
    for cfg, want in (('nozzle_prime_start_y: "max"', (380.0, 0, -1)), ('nozzle_prime_start_y: 250', (250, 0, -1)), ('nozzle_prime_start_y: 100', (100, 0, 1)),
                      ('nozzle_prime_start_y: 100\nvariable_nozzle_prime_direction: "backwards"', (100, 0, -1)),
                      ('nozzle_prime_start_y: 250\nvariable_nozzle_prime_direction: "forwards"', (250, 0, 1)),
                      # no room that way: along X
                      ('nozzle_prime_direction: "backwards"', (20.0, -1, 0))):
        p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_%s\n' % cfg])
        start(p)
        v = p.macros['_RAVEN_PRIME_SPOT']['vars']
        assert v['ok'] and (v['y'], v['dx'], v['dy']) == want, (cfg, v)


def test_prime_blob_per_nozzle_and_extruder_limit():
    for nozzle, push in ((0.25, 'G1 E10.9375 F300'), (0.4, 'G1 E28.0 F300'), (0.6, 'G1 E63.0 F300'), (0.8, 'G1 E63.0 F300')):
        ex = {'min_extrude_temp': 170.0, 'max_extrude_only_distance': 200.0, 'nozzle_diameter': nozzle, 'filament_diameter': 1.75}
        p = printer(extruder=ex)
        start(p)
        assert push in p.log, (nozzle, [l for l in p.log if l.startswith('G1 E')])
    p = printer(extruder=dict(ex, max_extrude_only_distance=50.0))
    raises(lambda: start(p), '63 mm of filament in one push')
    for bad in ('nozzle_priming: "blob"', 'nozzle_prime_direction: "left"'):
        p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_%s\n' % bad])
        raises(lambda: start(p), bad.split(':')[0] + ' must be')
        assert not any(l.startswith(('M140', 'M104', 'G28', 'G0', 'G1')) for l in p.log), p.log


# a bed that leans: 0.001 mm per mm in X, 0.002 in Y, 0 in the middle
def LEAN(x, y): return (x - 200) * 0.001 + (y - 200) * 0.002


def test_prime_height_probe():
    p = printer(probe={'x_offset': -20.0, 'y_offset': 15.0, 'z_offset': 1.2})
    p.bed_at = LEAN
    start(p)
    # the probe, not the nozzle, over both ends; after the mesh, before the nozzle heats up
    assert p.measured == [(380.0, 20.0), (380.0, 70.0)], p.measured
    order(p.log, 'BED_MESH_CALIBRATE MESH_MIN', 'PROBE', 'PROBE', 'M104 S240')
    # the mesh (145-255) holds its edge value at (255, 145): -0.055. The bed there: -0.18 and -0.08
    v = p.macros['_RAVEN_PRIME_PROBE']['vars']
    assert abs(v['start'][0] + 0.125) < 1e-6 and abs(v['end'][0] + 0.025) < 1e-6, v
    order(p.log, 'G0 Z0.375 F900', 'G1 E28.0 F300', 'G1 Z4.875 E5 F100', 'G1 X380.0 Y62.0 Z0.175')
    # the whole bed is meshed: nothing to measure, and nothing left from the print before
    p.cmd('END_PRINT')
    p.measured.clear()
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60')
    v = p.macros['_RAVEN_PRIME_PROBE']['vars']
    assert p.measured == [] and v['start'] == [0.0, 0.0] and v['end'] == [0.0, 0.0], (p.measured, v)


def test_prime_height_stays_in_the_mesh_area_and_stops_past_the_edge():
    near_edge = '[gcode_macro RavenOS]\nvariable_nozzle_prime_start_y: 5\nvariable_nozzle_prime_start_x: 100\n'
    p = printer(extra_cfg=[near_edge])
    start(p)
    assert p.measured == [(100.0, 20.0), (100.0, 55.0)], p.measured
    p = printer(extra_cfg=[near_edge + 'variable_probe_for_priming_disable_mesh_constraints: True\n'])
    start(p)
    assert p.measured == [(100.0, 5.0), (100.0, 55.0)], p.measured
    p = printer()
    p.bed_at = lambda x, y: -1.4 if y < 30 else 0.0
    raises(lambda: start(p), "past the bed's edge")
    assert not any(l.startswith('G1 E') for l in p.log)


def test_prime_height_not_without_priming_mesh_or_probe():
    for cfg, over in (('nozzle_priming: False', {}), ('calibrate_bed_mesh: False', {}), ('mesh_margin: 5', dict(bed_mesh=None)),
                      ('mesh_margin: 5', dict(probe=None, stepper_z={'endstop_pin': '^PG10'}))):
        p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_%s\n' % cfg], **over)
        start(p)
        assert p.measured == [], (cfg, p.measured)


def test_prime_height_beacon_touch_or_scan():
    p = printer(**BEACON)
    p.bed_at = LEAN
    start(p)
    spots = [t for t in touches(p, 'PROBE') if t[1] > 300]
    # the nozzle touches, below 180 °C, with nozzle and Beacon inside the mesh area
    assert [(t[1], t[2]) for t in spots] == [(380.0, 20.0), (380.0, 70.0)] and all(t[3] == 170.0 for t in spots), spots
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_contact_prime_probing: False\n'], **BEACON)
    start(p)
    assert p.measured[-2:] == [(380.0, 20.0), (380.0, 70.0)] and not [t for t in touches(p, 'PROBE') if t[1] > 300], p.measured
    assert p.log.count('PROBE PROBE_METHOD=proximity') == 2


def test_cold_pull():
    p = printer()
    p.cmd('COLD_PULL')
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220.0', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=220.0', 'G4 P3000', 'G1 E30 F300',
          'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=80.0', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=80.0 MAXIMUM=82.0', 'G4 P10000',
          'FORCE_MOVE STEPPER=extruder DISTANCE=-40 VELOCITY=5 ACCEL=100', 'FORCE_MOVE STEPPER=extruder DISTANCE=-200 VELOCITY=20 ACCEL=500',
          'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=0')
    assert p.extruder['target'] == 0 and p.abs_e
    p.log.clear()
    p.cmd('COLD_PULL EXTRUSION_TEMP=260 COLD_PULL_TEMP=110')
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=260.0', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=110.0')
    for bad, text in (('EXTRUSION_TEMP=150', 'lowest extrude'), ('COLD_PULL_TEMP=230', 'lower than'), ('COLD_PULL_TEMP=x', 'lower than')):
        p = printer()
        raises(lambda: p.cmd('COLD_PULL ' + bad), text)
        assert p.log == [], p.log


def test_cold_pull_during_a_print_only_when_paused():
    p = printer()
    start(p)
    n = len(p.log)
    raises(lambda: p.cmd('COLD_PULL'), 'Pause the print')
    assert len(p.log) == n
    p.cmd('G1 X100 Y120 Z0.6 F6000')
    p.cmd('PAUSE')
    p.cmd('COLD_PULL')
    n = len(p.log)
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')  # the sensor saw our own filament leave
    assert len(p.log) == n, p.log[n:]
    p.cmd('LOAD_FILAMENT')  # at the temperature the print was paused with
    assert p.extruder['target'] == 240
    p.cmd('RESUME')
    assert p.print_state == 'printing' and (p.pos['x'], p.pos['y'], p.pos['z']) == (100.0, 120.0, 0.6), p.pos


def test_prime_spot_moves_off_the_print():
    p = printer()
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60 X0=0 Y0=0 X1=400 Y1=100')
    v = p.macros['_RAVEN_PRIME_SPOT']['vars']
    assert (v['y'], v['dx'], v['dy']) == (110.0, -1, 0), v
    # only the way along Y is blocked: same spot, along X
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60 X0=20 Y0=40 X1=380 Y1=300')
    v = p.macros['_RAVEN_PRIME_SPOT']['vars']
    assert (v['y'], v['dx'], v['dy']) == (20.0, -1, 0), v


def test_priming_skipped_when_the_print_covers_the_bed():
    p = printer()
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60 X0=0 Y0=0 X1=400 Y1=400')
    assert any('priming skipped' in m for m in p.messages), p.messages
    assert not any(l.startswith('G1 E28.0') for l in p.log)


def test_settings_override_in_printer_cfg_q90():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_nozzle_priming: "primeline"   # mine\nvariable_end_print_park_in: "front"\n'])
    start(p)
    line = [l for l in p.log if l.startswith('G1 X')][-1]
    assert line.startswith('G1 X280.0 Z0.3 E'), line  # 100 mm line from x 380 towards the centre
    assert p.macros['RAVENOS']['vars']['macro_travel_speed'] == 150  # the rest keeps our defaults
    p.cmd('END_PRINT')
    assert p.pos['y'] == -5.0, p.pos  # end_print_park_in front


def test_priming_off():
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_nozzle_priming: False\n'])
    start(p)
    i = next(n for n, l in enumerate(p.log) if l.startswith('TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240'))
    assert p.pos['y'] == 200.0 and p.pos['z'] >= 50, p.pos
    assert not any(l.startswith('G1 E28.0') for l in p.log[i:])


def test_pause_resume():
    p = printer()
    start(p)
    p.cmd('G1 X100 Y120 Z0.6 F6000')
    p.cmd('PAUSE')
    assert p.paused and p.print_state == 'paused'
    assert p.pos['y'] == 405.0 and abs(p.pos['z'] - 20.6) < 1e-6, p.pos
    p.cmd('RESUME')
    assert not p.paused and p.print_state == 'printing'
    assert (p.pos['x'], p.pos['y'], p.pos['z']) == (100.0, 120.0, 0.6), p.pos
    order(p.log, 'G1 E-1.5', 'M109 S240', 'G1 E1.5')


def test_resume_refuses_after_motors_off():
    p = printer()
    start(p)
    p.cmd('PAUSE')
    p.cmd('M84')
    raises(lambda: p.cmd('RESUME'), 'lost its position')


def test_runout_pauses_front_and_unloads_q92():
    p = printer()
    start(p)
    p.cmd('G1 X100 Y120 Z0.6 F6000')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert p.paused and p.pos['y'] == -5.0, p.pos
    assert p.extruder['target'] == 240  # kept hot
    order(p.log, 'G4 P3000', 'G1 E10 F300', 'G1 E-5 F3600', 'G4 P3000', 'G1 E5 F6000', 'G1 E-15 F6000', 'G1 E-150.0 F300')
    assert not any(l.startswith('SET_HEATER_TEMPERATURE') for l in p.log)  # paused: print temperature kept
    assert any('ran out on T0' in m for m in p.messages)
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')  # the user pushes new filament in (grab + load), then resumes
    p.cmd('RESUME')
    assert p.print_state == 'printing'


def test_runout_ignored_when_not_printing():
    p = printer()
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert p.log == [] and not p.paused


def test_m600():
    p = printer()
    start(p)
    p.cmd('M600')
    assert p.paused and p.pos['y'] == 405.0  # as on RatOS: the normal pause position
    assert any('Filament change' in m for m in p.messages)


def test_load_q93_cold_heats_to_load_temp():
    p = printer()
    p.cmd('LOAD_FILAMENT')
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220.0', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=220.0',
          'G1 E30.0 F3600', 'G1 E35.0 F600', 'G4 P1000')
    assert not any(l.startswith('G1 E') and 'F300' in l for l in p.log)  # purge_after_load 0


def test_load_uses_temp_param_and_target():
    p = printer()
    p.cmd('LOAD_FILAMENT TEMP=250')
    assert 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=250.0' in p.log
    p = printer()
    p.cmd('M109 S235')  # already hotter than 220: left as it is
    p.cmd('UNLOAD_FILAMENT')
    assert not any(l.startswith('SET_HEATER_TEMPERATURE') for l in p.log) and p.extruder['target'] == 235


def test_load_refused_while_printing():
    p = printer()
    start(p)
    raises(lambda: p.cmd('LOAD_FILAMENT'), 'Pause the print')


def test_load_longer_than_extruder_allows():
    p = printer(extruder={'min_extrude_temp': 170.0, 'max_extrude_only_distance': 100.0, 'nozzle_diameter': 0.4, 'filament_diameter': 1.75})
    raises(lambda: p.cmd('UNLOAD_FILAMENT'), 'max_extrude_only_distance (100.0 mm)')


def test_button_unloads_when_not_printing():
    p = printer()
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0')
    order(p.log, 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=220.0', 'G1 E10', 'G1 E-15', 'G1 E-150')


def test_button_during_startup_is_a_false_trigger():
    for on in (True, False):  # Q504: ignored, no shutdown (_RAVEN_FILAMENT_STARTUP gives the warning)
        p = printer(started=False, sensor_on=on)
        p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0')
        assert p.log == [], p.log


def test_insert_grabs_and_loads_when_idle_q95():
    p = printer()
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')
    order(p.log, 'FORCE_MOVE STEPPER=extruder DISTANCE=5 VELOCITY=1', 'M400', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=220.0',
          'G1 E30.0', 'G1 E35.0')


def test_insert_after_runout_loads_but_does_not_resume():
    p = printer()
    start(p)
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    p.log.clear()
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')
    order(p.log, 'FORCE_MOVE', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240.0', 'G1 E30.0')
    assert p.paused


def test_insert_ignored_while_printing_or_switched_off():
    p = printer()
    start(p)
    n = len(p.log)
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')
    assert len(p.log) == n
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_enable_insert_detection: False\n'])
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')
    assert p.log == []


def test_insert_t1_grabs_with_extruder1():
    p = printer(extruder1={})
    p.cmd('_RAVEN_INSERT TOOLHEAD=1')
    assert p.log[1] == 'FORCE_MOVE STEPPER=extruder1 DISTANCE=5 VELOCITY=1', p.log


def test_tangle_lever_pauses_print():
    p = printer()
    start(p)
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0 TANGLE=1')
    assert p.paused and p.pos['y'] == -5.0  # runout_park_in, as on RatOS
    assert not any(l.startswith('G1 E-150') for l in p.log)  # a clog isn't unloaded
    assert any('tangle' in m for m in p.messages)


def test_plain_orbiter_button_ignored_while_printing():
    p = printer()
    start(p)
    n = len(p.log)
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0')
    assert len(p.log) == n and not p.paused


def test_end_print():
    p = printer()
    start(p)
    p.cmd('END_PRINT')
    assert p.extruder['target'] == 0 and p.bed['target'] == 0
    assert p.homed == '' and p.fans['fan'] == 0 and p.mesh is None
    order(p.log, 'G1 E-10', 'TURN_OFF_HEATERS', 'G0 Z22', 'G0 X200.0 Y405.0', 'M84')  # heaters off before parking, as RatOS


def test_cancel_while_paused():
    p = printer()
    start(p)
    p.cmd('PAUSE')
    p.cmd('CANCEL_PRINT')
    assert not p.paused and p.print_state == 'cancelled'


def test_idex_part_fans_without_m106_q89():
    p = printer(fan=None, fan_generic__part_fan_t0={}, fan_generic__part_fan_t1={})
    start(p)
    p.cmd('END_PRINT')
    assert 'M106' not in ' '.join(p.log)
    assert p.fans == {'part_fan_t0': 0.0, 'part_fan_t1': 0.0}, p.fans


FILTER_SETTINGS = '[gcode_macro RavenOS]\nvariable_chamber_filter_enable_at: "%s"\nvariable_chamber_filter_disable_period: %s\nvariable_chamber_filter_disable_bed_temp: %s\n'


def test_chamber_filter_print_hooks_q110():
    # Defaults: on after the print start at 0.5, off 300 s after the end; a new print cancels the pending off.
    p = printer(fan_generic__filter={})
    p.cmd('START_PRINT EXTRUDER_TEMP=240 BED_TEMP=60')
    order(p.log, 'G28', 'SET_FAN_SPEED FAN=filter SPEED=0.5')
    p.cmd('END_PRINT')
    assert p.fans['filter'] == 0.5 and p.timers['_RAVEN_FILTER_OFF_TIMER'] == 300, (p.fans, p.timers)
    p.cmd('START_PRINT EXTRUDER_TEMP=240 BED_TEMP=60')
    assert p.timers['_RAVEN_FILTER_OFF_TIMER'] == 0
    # print_end: on at disable_speed at the end; off once the bed is below 50 °C (no timer).
    p = printer([FILTER_SETTINGS % ('print_end', 0, 50)], fan_generic__filter={})
    p.cmd('START_PRINT EXTRUDER_TEMP=240 BED_TEMP=60')
    assert p.fans.get('filter', 0.0) == 0.0
    p.cmd('END_PRINT')
    order(p.log, 'TURN_OFF_HEATERS', 'SET_FAN_SPEED FAN=filter SPEED=1.0', 'TEMPERATURE_WAIT SENSOR=heater_bed MAXIMUM=50', 'SET_FAN_SPEED FAN=filter SPEED=0')
    assert p.timers['_RAVEN_FILTER_OFF_TIMER'] == 0
    # Both off-rules set: warned at the start.
    p = printer([FILTER_SETTINGS % ('after_print_start', 300, 50)], fan_generic__filter={})
    p.cmd('START_PRINT EXTRUDER_TEMP=240 BED_TEMP=60')
    assert any('not both' in m for m in p.messages), p.messages


def test_chamber_filter_buttons_and_no_filter():
    p = printer(fan_generic__filter={})
    p.cmd('CHAMBER_FILTER_ON')
    assert p.fans['filter'] == 0.5
    p.cmd('CHAMBER_FILTER_OFF')
    assert p.fans['filter'] == 0.0
    q = printer()
    q.cmd('CHAMBER_FILTER_ON')
    assert 'No chamber filter' in q.messages[-1]
    q.log.clear()
    start(q)
    q.cmd('END_PRINT')
    assert 'filter' not in ' '.join(q.log)


def test_park_homes_first():
    p = printer()
    p.cmd('PARK POSITION=front')
    assert p.homed == 'xyz', p.homed
    order(p.log, 'G28 Z', 'G0 Z')


def test_park_bad_position():
    p = printer()
    p.cmd('G28')
    raises(lambda: p.cmd('PARK POSITION=left'), "not 'left'")


def test_settings_listing():
    p = printer()
    p.cmd('RAVENOS')
    assert p.messages and 'nozzle_priming: primeblob' in p.messages[-1]


# ---------------------------------------------------------------------------------------------------- Beacon contact
BEACON = dict(probe=None, beacon={'x_offset': 0.0, 'y_offset': 22.5}, beacon__model__default={})


def touches(p, name=None):
    return [t for t in getattr(p, 'touches', []) if name is None or t[0] == name]


def test_no_beacon_no_touch_and_temperature_wrappers_change_nothing():
    p = printer()
    start(p)
    assert touches(p) == [] and p.origin['z'] == 0, (p.origin, touches(p))
    p.cmd('M104 S250')
    p.cmd('M109 S245')
    p.cmd('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=230')
    assert p.origin['z'] == 0 and p.extruder['target'] == 230


def test_beacon_true_zero_default_no_clean_q404():
    # Q404: no dabbing on the bed by default; the user keeps the nozzle 100 % clean, the console says so before the touch
    p = printer(**BEACON)
    start(p)
    order(p.log, 'Z_TILT_ADJUST', 'G28 Z', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=170.0',
          'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=170.0 MAXIMUM=175.0', 'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE',
          'RAVEN_MESH_ZERO', 'M104 S240')
    assert not [t for t in touches(p, 'PROBE') if t[2] == 10.0], touches(p, 'PROBE')
    assert any('100 % clean' in m for m in p.messages), p.messages
    (cal,) = touches(p, 'BEACON_AUTO_CALIBRATE')
    assert ((cal[1] - 200) ** 2 + (cal[2] - 200) ** 2) ** 0.5 <= 20.0 + 1e-6, cal


def test_beacon_true_zero_order_clean_touch_mesh_zero():
    p = printer(extra_cfg=[own(beacon_contact_wipe_before_true_zero=True)], **BEACON)
    start(p)
    # switched on (as RatOS): level, clean the tip at X50 Y10 at 170 °C, touch at the Z-home spot (fuzzy), mesh, zero the mesh there
    order(p.log, 'Z_TILT_ADJUST', 'G28 Z', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=170.0',
          'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=170.0 MAXIMUM=175.0', 'PROBE PROBE_METHOD=contact SAMPLES=1',
          'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE', 'RAVEN_MESH_ZERO', 'M104 S240')
    probes = [t for t in touches(p, 'PROBE') if t[1] < 300]  # without the prime spot
    # one settling touch at X50 Y10, then 6 stepping by the tip width (0.4 nozzle: 2.5 x 0.4 = 1.0 mm)
    assert [round(t[1], 3) for t in probes] == [50.0, 50.0, 51.0, 52.0, 53.0, 54.0, 55.0], probes
    assert all(t[2] == 10.0 and t[3] == 170.0 for t in probes), probes
    # each of the 6 is pressed 0.1 mm deeper for 0.2 s, then lifted to Z 2
    assert p.log.count('G0 Z-0.1 F900') == 6 and p.log.count('G4 P200') == 6, p.log
    (cal,) = touches(p, 'BEACON_AUTO_CALIBRATE')
    assert cal[3] == 170.0 and cal[4] == {}, cal
    # Z-home spot = the nozzle at the bed centre (200, 200) (Q403 = 1), moved at most 20 mm
    assert ((cal[1] - 200) ** 2 + (cal[2] - 200) ** 2) ** 0.5 <= 20.0 + 1e-6, cal
    assert p.mesh_zero == (round(cal[1], 3), round(cal[2], 3)), (p.mesh_zero, cal)
    # the print starts with the growth for 240 °C: (240 - 170) x 0.06 / 100 = 0.042 (never measured: 0.06)
    assert abs(p.origin['z'] - 0.042) < 1e-9, p.origin
    assert any('never measured' in m for m in p.messages), p.messages


def test_beacon_fuzzy_spot_varies_and_stays_inside():
    spots = set()
    for _ in range(15):
        p = printer(**BEACON)
        start(p)
        (cal,) = touches(p, 'BEACON_AUTO_CALIBRATE')
        assert ((cal[1] - 200) ** 2 + (cal[2] - 200) ** 2) ** 0.5 <= 20.0 + 1e-6, cal
        spots.add((round(cal[1], 1), round(cal[2], 1)))
    assert len(spots) > 10, spots


def test_beacon_settings_off():
    cfg = """[gcode_macro RavenOS]
variable_beacon_contact_wipe_before_true_zero: False
variable_beacon_contact_start_print_true_zero_fuzzy_position: False
variable_beacon_contact_calibrate_model_on_true_zero: False
variable_beacon_contact_expansion_compensation: False
"""
    p = printer(extra_cfg=[cfg], **BEACON)
    start(p)
    assert [t[1] for t in touches(p, 'PROBE')] == [380.0, 380.0], touches(p)  # only the prime spot
    (cal,) = touches(p, 'BEACON_AUTO_CALIBRATE')
    assert (cal[1], cal[2]) == (200.0, 200.0) and cal[4] == {'SKIP_MODEL_CREATION': '1'} and cal[3] == 170.0, cal
    assert p.origin['z'] == 0, p.origin
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_contact_start_print_true_zero: False\n'], **BEACON)
    start(p)
    assert not touches(p, 'BEACON_AUTO_CALIBRATE') and p.origin['z'] == 0 and not hasattr(p, 'mesh_zero')


def test_beacon_zero_reference_in_bed_mesh_wins_with_a_warning():
    p = printer(bed_mesh={'mesh_min': (20.0, 20.0), 'mesh_max': (380.0, 380.0), 'zero_reference_position': (200.0, 200.0)}, **BEACON)
    start(p)
    assert not hasattr(p, 'mesh_zero') and any('zero_reference_position is set' in m for m in p.messages), p.messages


def test_beacon_growth_follows_temperature_and_comes_out_at_the_end():
    p = printer(**BEACON)
    p.cmd('SET_GCODE_OFFSET Z=0.05')  # the user's babystep
    start(p)
    assert abs(p.origin['z'] - 0.092) < 1e-9, p.origin
    p.cmd('M104 S270')       # +100 °C over the touch: 0.06
    assert abs(p.origin['z'] - 0.11) < 1e-9, p.origin
    p.cmd('M109 S220')
    assert abs(p.origin['z'] - 0.08) < 1e-9, p.origin
    p.cmd('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=200')
    assert abs(p.origin['z'] - 0.068) < 1e-9, p.origin
    p.cmd('M104 S0')         # a heater off keeps the last offset
    assert abs(p.origin['z'] - 0.068) < 1e-9, p.origin
    p.cmd('END_PRINT')
    assert abs(p.origin['z'] - 0.05) < 1e-9, p.origin
    p.cmd('M104 S250')       # no print: nothing follows
    assert abs(p.origin['z'] - 0.05) < 1e-9, p.origin
    # cancel takes it out too
    p = printer(**BEACON)
    start(p)
    p.cmd('CANCEL_PRINT')
    assert abs(p.origin['z']) < 1e-9, p.origin


def test_beacon_growth_left_over_from_an_aborted_print_comes_out():
    p = printer(**BEACON)
    start(p)
    p.print_state = 'error'  # the print died without END_PRINT / CANCEL_PRINT
    start(p)
    assert abs(p.origin['z'] - 0.042) < 1e-9, p.origin


# ---- Beacon calibration, saved Z offset, nozzle touch options (docs/design-ratos-parity.md §6a)
HOT = dict(BEACON, beacon={'x_offset': 0.0, 'y_offset': 22.5, 'contact_max_hotend_temperature': 275.0}, save_variables={})


def test_beacon_full_calibration_single_tool():
    for name in ('BEACON_RAVENOS_CALIBRATE',):
        p = printer(**HOT)
        p.touch_growth = 0.07
        p.cmd(name)
        order(p.log, 'G28 X', 'BEACON_AUTO_CALIBRATE', 'BEACON_AUTO_CALIBRATE SKIP_MODEL_CREATION=1', 'Z_TILT_ADJUST',
              'BEACON_AUTO_CALIBRATE SKIP_MODEL_CREATION=1', 'BEACON_POKE',
              'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=250',
              'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=250',
              'SAVE_VARIABLE VARIABLE=nozzle_expansion_coefficient_t0', 'TURN_OFF_HEATERS', 'SAVE_CONFIG')
        assert abs(p.extra['svv']['nozzle_expansion_coefficient_t0'] - 0.07) < 1e-6 and p.saved == 1, p.extra['svv']
        pokes = touches(p, 'BEACON_POKE')
        assert len(pokes) == 15 and all((t[1], t[2]) == (200.0, 200.0) and t[4]['BOTTOM'] == '-1.0' for t in pokes), pokes
        grown = [t for t in touches(p, 'PROBE') if t[4].get('SAMPLES') == '5']
        assert [t[3] for t in grown] == [150, 250, 150, 250] and all((t[1], t[2]) == (200.0, 200.0) for t in grown), grown
        assert p.extruder['target'] == 0 and p.bed['target'] == 0
        # then the scan compensation mesh (as RatOS's step 5): hot bed, nozzle 150 °C, levelled again, a fresh touch
        order(p.log, 'SAVE_VARIABLE VARIABLE=nozzle_expansion_coefficient_t0', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150',
              'M190 S85.0', 'Z_TILT_ADJUST', 'BEACON_AUTO_CALIBRATE', '_RAVEN_SCAN_COMP_MEASURE PROFILE="auto" DESIRED_SPACING=10.0',
              'TURN_OFF_HEATERS', 'SAVE_CONFIG')
        assert p.comp == [('made', 'compensation_bed_85C', 150.0)], p.comp
        # the hot bed model isn't needed: every print start makes one (the 2nd fresh model is the compensation's touch)
        assert len([t for t in touches(p, 'BEACON_AUTO_CALIBRATE') if 'SKIP_MODEL_CREATION' not in t[4]]) == 2
    # calibrations never get the true zero correction (Q265)
    assert all(t[4].get('SKIP_MULTIPOINT_PROBING') == '1' for t in touches(p, 'BEACON_AUTO_CALIBRATE')), touches(p)


# ---------------------------------------------------------------------------------------------- scan compensation
def test_scan_comp_added_after_the_scan_before_the_mesh_is_zeroed():
    p = printer(**BEACON)
    start(p)
    order(p.log, '_RAVEN_SCAN_COMP_CHECK PROFILE="auto" BED_TEMP=60.0 STRICT=0', 'G28', 'BED_MESH_CALIBRATE',
          'BEACON_APPLY_SCAN_COMPENSATION PROFILE="auto"', 'RAVEN_MESH_ZERO')
    assert p.comp == [('applied', 'ravenos', 'auto')], p.comp


def test_scan_comp_missing_stops_the_print_before_anything_moves_q260():
    p = printer(**BEACON)
    p.comp_profiles = {}
    raises(lambda: start(p), 'no scan compensation mesh yet')
    assert p.homed == '' and p.bed['target'] == 0 and p.extruder['target'] == 0, p.log


def test_scan_comp_not_used_when_off_with_touch_mesh_or_no_meshing():
    for own in ({'beacon_scan_compensation_enable': False}, {'beacon_contact_bed_mesh': True}, {'calibrate_bed_mesh': False}):
        p = printer(**BEACON)
        p.comp_profiles = {}
        p.macros['RAVENOS']['vars'].update(own)
        start(p)
        assert p.comp == [] and not any('SCAN_COMP' in l for l in p.log), (own, p.log)


def test_scan_comp_strict_bed_temperature_goes_to_the_check_q261():
    p = printer(**BEACON)
    p.macros['RAVENOS']['vars']['beacon_scan_compensation_bed_temp_mismatch_is_error'] = True
    start(p)
    assert '_RAVEN_SCAN_COMP_CHECK PROFILE="auto" BED_TEMP=60.0 STRICT=1' in p.log, p.log


def test_scan_comp_made_on_its_own():
    p = printer(**HOT)
    p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=100')
    order(p.log, 'G28 X', 'BEACON_AUTO_CALIBRATE SKIP_MODEL_CREATION=1', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150',
          'M190 S100.0', 'Z_TILT_ADJUST', 'BEACON_AUTO_CALIBRATE', '_RAVEN_SCAN_COMP_MEASURE PROFILE="auto"', 'TURN_OFF_HEATERS', 'SAVE_CONFIG')
    assert p.comp == [('made', 'compensation_bed_100C', 150.0)] and p.saved == 1, p.comp
    assert p.extruder['target'] == 0 and p.bed['target'] == 0


def test_scan_comp_checks_before_it_moves():
    p = printer(**dict(HOT, beacon__model__default=None))
    raises(lambda: p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH'), 'Calibrate your Beacon first')
    assert p.homed == '' and p.bed['target'] == 0
    p = printer(**HOT)
    p.print_state = 'printing'
    raises(lambda: p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH'), 'not during a print')
    p = printer(**HOT)
    p.macros['RAVENOS']['vars']['beacon_scan_compensation_enable'] = False
    p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH')
    assert p.homed == '' and p.saved == 0 and any('switched off' in m for m in p.messages)


def test_scan_comp_failure_switches_the_heaters_off():
    p = printer(**HOT)

    def broken(params):
        raise KlipperError('Scan compensation: 9 touches had to be done again. Nothing saved.')
    p.do__RAVEN_SCAN_COMP_MEASURE = broken
    raises(lambda: p.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH'), 'Nothing saved')
    assert p.extruder['target'] == 0 and p.bed['target'] == 0 and p.saved == 0


def test_beacon_offset_measured_with_settled_mechanics():
    p = printer(**HOT)
    p.cmd('BEACON_MEASURE_BEACON_OFFSET')
    order(p.log, 'BEACON_AUTO_CALIBRATE SKIP_MODEL_CREATION=1', 'BEACON_POKE', '_RAVEN_BEACON_OFFSET_SPOTS')
    assert len(touches(p, 'BEACON_POKE')) == 10 and p.comp == [('offset',)]


def test_beacon_poke_test_stops_above_six():
    for latency, stops in (([6], False), ([6, 6, 6, 6, 7], True), ([3, -1, 3, 3, 3], True)):
        p = printer(**HOT)
        p.touch_growth, p.latency = 0.07, list(latency)
        if stops:
            raises(lambda: p.cmd('BEACON_RAVENOS_CALIBRATE'), 'oke test')
            assert p.saved == 0 and p.extruder['target'] == 0
        else:
            p.cmd('BEACON_RAVENOS_CALIBRATE')
            assert p.saved == 1
    # on its own it only reports
    p = printer(**HOT)
    p.latency = [12]
    p.cmd('BEACON_POKE_TEST')
    assert any('12.0' in m and 'risky' in m for m in p.messages) and p.saved == 0, p.messages


def test_beacon_growth_that_cant_be_right_is_not_saved_and_the_heater_goes_off():
    for growth in ([-0.07], [0.09, 0.06]):
        p = printer(**HOT)
        p.touch_growth = list(growth)
        raises(lambda: p.cmd('BEACON_CALIBRATE_NOZZLE_TEMP_OFFSET'), "can't be right")
        assert 'nozzle_expansion_coefficient_t0' not in p.extra.get('svv', {}) and p.extruder['target'] == 0


def test_beacon_calibration_checks_before_it_moves():
    cases = ((printer(), 'no Beacon'), (printer(**dict(BEACON, save_variables={})), 'contact_max_hotend_temperature'),
             (printer(**dict(HOT, extruder=dict(settings()['extruder'], max_temp=250.0))), 'max_temp'))
    for p, text in cases:
        raises(lambda: p.cmd('BEACON_RAVENOS_CALIBRATE'), text)
        assert p.homed == '' and p.extruder['target'] == 0
    p = printer(**HOT)
    p.print_state = 'printing'
    for c in ('BEACON_RAVENOS_CALIBRATE', 'BEACON_INITIAL_CALIBRATION', 'BEACON_POKE_TEST', 'BEACON_CALIBRATE_NOZZLE_TEMP_OFFSET', 'BEACON_FINAL_CALIBRATION FORCE=1'):
        raises(lambda: p.cmd(c), 'not during a print')


def test_beacon_hot_model_only_when_needed():
    p = printer(**HOT)
    p.cmd('BEACON_FINAL_CALIBRATION')
    assert not touches(p) and any('Not needed' in m for m in p.messages)
    p.cmd('BEACON_FINAL_CALIBRATION FORCE=True BED_TEMP=70')
    order(p.log, 'M190 S70', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=150', 'BEACON_AUTO_CALIBRATE', 'TURN_OFF_HEATERS')
    assert touches(p, 'BEACON_AUTO_CALIBRATE')[-1][4] == {'SKIP_MULTIPOINT_PROBING': '1'} and p.saved == 0
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_contact_start_print_true_zero: False\n'], **BEACON)
    p.cmd('BEACON_RAVENOS_CALIBRATE BED_TEMP=60')
    assert 'M190 S60.0' in p.log and not touches(p, 'BEACON_POKE') and p.saved == 1, p.log


def test_saved_z_offset_on_every_print():
    p = printer(**BEACON)
    p.extra['raven_probe'] = {'z_offset': -0.03}
    p.cmd('SET_GCODE_OFFSET Z=0.01')  # this session's own adjustment
    for end in ('END_PRINT', 'CANCEL_PRINT'):
        start(p)
        assert abs(p.origin['z'] - (0.042 - 0.03 + 0.01)) < 1e-9, p.origin
        p.cmd(end)
        assert abs(p.origin['z'] - 0.01) < 1e-9, p.origin
    start(p)
    start(p)  # the first one died: not added twice
    assert abs(p.origin['z'] - 0.022) < 1e-9, p.origin
    # no nozzle touch at print start: Beacon's own model has the offset
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_contact_start_print_true_zero: False\n'], **BEACON)
    p.extra['raven_probe'] = {'z_offset': -0.03}
    start(p)
    assert p.origin['z'] == 0


def test_beacon_without_a_model_asks_after_homing_q617():
    none = dict(BEACON, beacon__model__default=None)
    box = lambda p: [m for m in p.messages if m.startswith('action:prompt_begin')]
    p = printer(**none)
    p.cmd('G28')  # Q621: only the box, no error
    assert p.homed == 'xy' and 'G28 Z' not in p.log and len(box(p)) == 1 and p.messages[-1] == 'action:prompt_show', (p.homed, p.messages)
    p.cmd('G28 Z')
    assert len(box(p)) == 2
    # a command that goes on after homing stops, with the box on the screen
    for c in ('MAYBE_HOME', 'MAYBE_HOME Z=1', '_RAVEN_HOME_IF_NEEDED'):
        q = printer(**none)
        raises(lambda: q.cmd(c), 'the Beacon has no model')
        assert q.homed == 'xy' and len(box(q)) == 1, c
    q = printer(**none)
    q.cmd('MAYBE_HOME X=1')
    assert q.homed == 'x' and not box(q)
    # X and Y alone never ask
    p = printer(**none)
    p.cmd('G28 X Y')
    assert p.homed == 'xy' and not box(p)
    # No closes it and moves nothing; Yes makes the model and saves
    n = len(p.log)
    p.cmd('_RAVEN_BEACON_MODEL_NO')
    assert p.messages[-2] == 'action:prompt_end' and p.messages[-1].startswith("Z isn't homed yet") and not touches(p) and not any(l.startswith(('G', 'SAVE')) for l in p.log[n:])
    p.cmd('_RAVEN_BEACON_MODEL_YES')
    assert len(touches(p)) == 1 and p.log[-1] == 'SAVE_CONFIG' and not box(p), p.log[-5:]
    assert not any(l.startswith(('M104', 'M109', 'M140', 'SET_HEATER')) for l in p.log), p.log
    # with a model, saved or just made: nothing to ask
    p = printer(**BEACON)
    p.cmd('G28')
    assert p.homed == 'xyz' and not box(p)
    p = printer(**none)
    p.extra.setdefault('beacon', {})['model'] = 'default'
    p.cmd('G28')
    assert p.homed == 'xyz' and not box(p)
    # Z by nozzle touch: the same box
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_contact_z_homing: True\n'], **none)
    p.cmd('G28')
    assert p.homed == 'xy' and len(box(p)) == 1 and not touches(p)
    # checked until a model is found, then not again before Klipper restarts
    found = lambda q: q.macros['_RAVEN_BEACON_MODEL_ASK']['vars']['model_found']
    p = printer(**none)
    p.cmd('G28')
    assert not found(p)
    p.extra.setdefault('beacon', {})['model'] = 'default'
    p.cmd('G28')
    assert found(p) and p.homed == 'xyz' and len(box(p)) == 1
    p.extra['beacon']['model'] = None
    p.cmd('G28')
    assert len(box(p)) == 1


def test_beacon_touch_homing_and_mesh():
    on = '[gcode_macro RavenOS]\nvariable_beacon_contact_z_homing: True\nvariable_beacon_contact_bed_mesh: True\n'
    p = printer(extra_cfg=[on], **dict(BEACON, bed_mesh={'mesh_min': (20.0, 20.0), 'mesh_max': (380.0, 380.0), 'probe_count': (30, 30)}))
    p.cmd('G28')
    assert 'G28 Z' not in p.log and touches(p)[0][0] == 'BEACON_AUTO_CALIBRATE' and p.homed == 'xyz' and p.pos['z'] == 15, p.log
    # the whole bed: the Beacon sits 22.5 mm behind the nozzle and must stay over the bed too
    p.cmd('CALIBRATE_ADAPTIVE_MESH')
    assert p.log[-1] == 'BED_MESH_CALIBRATE PROBE_METHOD=contact SAMPLES=2 MESH_MIN=20.0,20.0 MESH_MAX=380.0,357.5 PROBE_COUNT=30,30', p.log[-1]
    # a print: its area, with as many points as it needs
    start(p)
    assert any(l.startswith('BED_MESH_CALIBRATE PROBE_METHOD=contact SAMPLES=2 MESH_MIN=') for l in p.log), p.log
    p.cmd('CALIBRATE_ADAPTIVE_MESH X0=100 Y0=100 X1=110 Y1=300 PROFILE=a')
    assert p.log[-1].endswith('MESH_MIN=100.0,100.0 MESH_MAX=110.0,300.0 PROBE_COUNT=4,18 PROFILE="a"'), p.log[-1]
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_scan_method_automatic: True\n'], **BEACON)
    start(p)
    assert any(l.startswith('BED_MESH_CALIBRATE') and 'METHOD=automatic' in l for l in p.log), p.log


def test_adaptive_heat_soak_q267_q271():
    # on by default with a Beacon (Q268), the switch starts on; bed hot, nozzle 2 mm over the bed, before levelling
    p = printer(**BEACON)
    start(p)
    assert p.soaked == [] and len(p.adaptive) == 1, (p.soaked, p.adaptive)
    a = p.adaptive[0]
    assert (a['LAYER_QUALITY'], a['MAXIMUM_FIRST_LAYER_DURATION'], a['MINIMUM_WAIT'], a['MAXIMUM_WAIT']) == ('3', '1800', '0', '5400'), a
    assert 'RATE' not in a
    order(p.log, 'G0 Z2', 'M190 S60', 'BEACON_WAIT_FOR_PRINTER_HEAT_SOAK', 'Z_TILT_ADJUST', 'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE')
    # one switch (Q269): off = no soak at all
    p.cmd('END_PRINT')
    p.cmd('SET_PIN PIN=heat_soak VALUE=0')
    start(p)
    assert len(p.adaptive) == 1 and p.soaked == []
    # RatOS's command, counts until Klipper restarts
    p.cmd('END_PRINT')
    p.cmd('USE_ADAPTIVE_HEATSOAK QUALITY=5 FIRST_LAYER_DURATION=10')
    assert 'quality 5 (maximum), first layer up to 10.0 min' in p.messages[-1], p.messages[-1]
    start(p)
    assert (p.adaptive[-1]['LAYER_QUALITY'], p.adaptive[-1]['MAXIMUM_FIRST_LAYER_DURATION']) == ('5', '600'), p.adaptive
    # a fixed time instead, then back to printer.cfg
    p.cmd('END_PRINT')
    p.cmd('USE_FIXED_HEATSOAK DURATION=5')
    start(p)
    assert p.soaked == [300.0] and len(p.adaptive) == 2
    p.cmd('END_PRINT')
    p.cmd('RESET_HEATSOAK_SETTINGS')
    assert 'adaptive: quality 3 (normal), first layer up to 30.0 min' in p.messages[-1], p.messages[-1]
    raises(lambda: p.cmd('USE_ADAPTIVE_HEATSOAK QUALITY=0'), 'QUALITY is 1')
    # off in printer.cfg and no time: no soak, the switch starts off
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_beacon_adaptive_heat_soak: False\n'], **BEACON)
    start(p)
    assert p.adaptive == [] and p.soaked == []
    # no Beacon: a fixed time only
    raises(lambda: printer().cmd('USE_ADAPTIVE_HEATSOAK'), 'needs a Beacon')
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_bed_heat_soak_time: 600\n'])
    start(p)
    assert p.adaptive == [] and p.soaked == [600.0]


def test_adaptive_heat_soak_calibrations_q270():
    # calibrations only need a steady bed: 100 nm/s, with RatOS's longer maximum waits
    p = printer(**HOT)
    p.touch_growth = 0.07
    p.cmd('BEACON_RAVENOS_CALIBRATE')
    assert p.adaptive and all(a.get('RATE') == '100' for a in p.adaptive), p.adaptive
    assert p.adaptive[-1]['MAXIMUM_WAIT'] == '9000', p.adaptive
    order(p.log, 'M190 S85.0', 'BEACON_WAIT_FOR_PRINTER_HEAT_SOAK RATE=100', 'Z_TILT_ADJUST', '_RAVEN_SCAN_COMP_MEASURE')


def test_beacon_true_zero_correction_which_touches():
    # Q265 (as RatOS): with the touch at print start that one gets the correction and homing doesn't; without it homing does
    homing = '[gcode_macro RavenOS]\nvariable_beacon_contact_z_homing: True\n'
    p = printer(extra_cfg=[homing], **BEACON)
    p.cmd('G28')
    assert touches(p, 'BEACON_AUTO_CALIBRATE')[-1][4].get('SKIP_MULTIPOINT_PROBING') == '1', touches(p)
    start(p)
    assert 'SKIP_MULTIPOINT_PROBING' not in touches(p, 'BEACON_AUTO_CALIBRATE')[-1][4], touches(p)
    p = printer(extra_cfg=[homing + 'variable_beacon_contact_start_print_true_zero: False\n'], **BEACON)
    p.cmd('G28')
    assert 'SKIP_MULTIPOINT_PROBING' not in touches(p, 'BEACON_AUTO_CALIBRATE')[-1][4], touches(p)


# ---- slicer profiles made for RatOS (macros/slicer.cfg)
def run_lines(p, text):
    p.print_state = 'printing'
    p.run(text)


def test_every_ratos_slicer_start_gcode():
    for name, text in slicers.SINGLE.items():
        p = printer()
        p.abs_e = False  # left over from before: must not decide how the file extrudes
        run_lines(p, slicers.fill(text))
        assert p.extruder['target'] == slicers.T0 and p.bed['target'] == slicers.BED, name
        assert 'BED_MESH_CALIBRATE MESH_MIN=105.0,105.0 MESH_MAX=195.0,195.0 PROFILE="ravenos"' in p.log, (name, p.log)
        assert p.abs_e == (name != 'SuperSlicer'), name
        if 'TOTAL_LAYER_COUNT' in text:
            assert p.stats_info == {'TOTAL_LAYER': 40, 'CURRENT_LAYER': 1}, (name, p.stats_info)
        for layer in (2, 3):
            run_lines(p, slicers.fill('\n'.join((slicers.LAYER, slicers.BETWEEN, slicers.FILAMENT)), layer=layer))
            assert p.stats_info['CURRENT_LAYER'] == layer, name
        run_lines(p, 'M601')
        assert p.paused, name
        run_lines(p, 'RESUME\nEND_PRINT')
        assert p.extruder['target'] == 0, name


def test_superslicer_relative_extrusion_counts_for_one_print():
    p = printer()
    run_lines(p, slicers.fill(slicers.SINGLE['SuperSlicer']))
    assert not p.abs_e
    run_lines(p, 'END_PRINT\n' + slicers.fill(slicers.SINGLE['Cura']))
    assert p.abs_e
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_relative_extrusion: True\n'])
    run_lines(p, slicers.fill(slicers.SINGLE['Simplify3D']))
    assert not p.abs_e
    # our own line (MACRO=START_PRINT, macros/README.md) works the same, one print only
    p = printer()
    run_lines(p, slicers.fill(slicers.SINGLE['SuperSlicer'].replace('MACRO="RatOS"', 'MACRO="START_PRINT"')))
    assert not p.abs_e
    run_lines(p, 'END_PRINT\n' + slicers.fill(slicers.SINGLE['Cura']))
    assert p.abs_e


def test_calibrate_bed_mesh_whole_bed_q518():
    p = printer()
    p.cmd('CALIBRATE_BED_MESH')
    order(p.log, 'G28', 'Z_TILT_ADJUST', 'BED_MESH_CALIBRATE PROFILE="ravenos"')
    assert not any(l.startswith(('M190', 'M140', 'SET_HEATER_TEMPERATURE')) for l in p.log), p.log  # no heating
    assert any("Bed mesh 'ravenos' done" in m for m in p.messages), p.messages
    p = printer(extra_cfg=['[gcode_macro RavenOS]\nvariable_bed_mesh_profile: "mine"\n'])
    p.cmd('CALIBRATE_BED_MESH')
    assert 'BED_MESH_CALIBRATE PROFILE="mine"' in p.log, p.log
    p = printer()
    start(p)
    raises(lambda: p.cmd('CALIBRATE_BED_MESH'), 'not during a print')


def test_cura_without_its_script_uses_the_whole_bed():
    p = printer()
    run_lines(p, 'START_PRINT EXTRUDER_TEMP=230 BED_TEMP=60 X0=%MINX% Y0=%MINY% X1=%MAXX% Y1=%MAXY%')
    assert 'BED_MESH_CALIBRATE PROFILE="ravenos"' in p.log and any('Mesh Print Size' in m for m in p.messages), p.messages


def test_no_bed_temp_keeps_the_bed_target():
    p = printer()
    run_lines(p, 'M140 S70\nSTART_PRINT EXTRUDER_TEMP=230')
    assert p.bed['target'] == 70


def test_chamber_temperature_runs_the_users_own_step():
    own = '[gcode_macro _USER_START_PRINT_HEAT_CHAMBER]\ngcode:\n  RESPOND MSG="chamber {params.START_CHAMBER_TEMP} {params.CHAMBER_TEMP}"\n'
    for chamber, runs in ((45, True), (0, False), ('45,50', True)):
        p = printer(extra_cfg=[own])
        run_lines(p, slicers.fill(slicers.SINGLE['PrusaSlicer'], chamber=chamber))
        assert ('chamber %s %s' % (chamber, chamber) in p.messages) == runs, (chamber, p.messages)


def test_features_restore_the_speed_limits():
    own = ("[gcode_macro _USER_START_FEATURE]\ngcode:\n  M118 Printing {params.FEATURE}..\n"
           "  {% if params.FEATURE|lower == 'internal infill' %}\n  SET_VELOCITY_LIMIT SQUARE_CORNER_VELOCITY=20\n  {% endif %}\n")
    p = printer(extra_cfg=[own])
    p.cmd('END_FEATURE FEATURE="Skirt"')  # without a start: nothing to restore
    assert (p.scv, p.max_accel, p.cruise) == (5.0, 3000.0, 0.5)
    p.cmd('START_FEATURE FEATURE="Internal infill"')
    assert p.scv == 20
    p.cmd('END_FEATURE FEATURE="Internal infill"')
    assert (p.scv, p.max_accel, p.cruise) == (5.0, 3000.0, 0.5)


def test_settings_under_ratos_name_are_reported():
    assert not any('gcode_macro RatOS' in m for m in printer().messages)
    p = printer(extra_cfg=['[gcode_macro RatOS]\nvariable_nozzle_priming: "primeline"\n'])
    assert any('nozzle_priming' in m and '[gcode_macro RavenOS]' in m for m in p.messages), p.messages


# ---- the user's own steps (macros/user-steps.cfg)
STEPS = ['START_PRINT', 'START_PRINT_BEFORE_HOMING', 'START_PRINT_HEAT_CHAMBER', 'START_PRINT_AFTER_HEATING_BED', 'START_PRINT_BED_MESH',
         'START_PRINT_PARK', 'START_PRINT_AFTER_HEATING_EXTRUDER', 'END_START_PRINT', 'END_PRINT_BEFORE_HEATERS_OFF',
         'END_PRINT_AFTER_HEATERS_OFF', 'END_PRINT_PARK', 'END_PRINT_FINISHED']


def own_steps(gcode='', only=STEPS):
    """Every step of the user's own logs itself (M118) with the bed temperature it got, then runs gcode."""
    return ['[gcode_macro _USER_%s]\ngcode:\n  M118 %s {params.BED_TEMP|default("-")}\n%s\n' % (n, n, gcode) for n in only]


def test_own_steps_run_at_ratos_moments():
    p = printer(extra_cfg=own_steps())
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=60 CHAMBER_TEMP=45 X0=150 Y0=150 X1=250 Y1=250')
    order(p.log, 'M118 START_PRINT 60', 'M118 START_PRINT_BEFORE_HOMING 60', 'G28 X', 'G28 Z', 'M118 START_PRINT_HEAT_CHAMBER 60',
          'M190 S60', 'M118 START_PRINT_AFTER_HEATING_BED 60', 'Z_TILT_ADJUST', 'M118 START_PRINT_BED_MESH 60', 'BED_MESH_CALIBRATE',
          'M104 S240', 'M118 START_PRINT_PARK 60', 'G0 X200.0 Y200.0', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240',
          'M118 START_PRINT_AFTER_HEATING_EXTRUDER 60', 'G1 E28.0 F300', 'M118 END_START_PRINT 60', 'M82')
    p.log.clear()
    p.cmd('END_PRINT')
    order(p.log, 'M118 END_PRINT_BEFORE_HEATERS_OFF', 'G1 E-10', 'TURN_OFF_HEATERS', 'M118 END_PRINT_AFTER_HEATERS_OFF', 'G0 Z22',
          'M118 END_PRINT_PARK', 'G0 X200.0 Y405.0', 'M84', 'M118 END_PRINT_FINISHED')
    for wanted in STEPS[8:]:
        assert sum(l.startswith('M118 %s ' % wanted) for l in p.log) == 1, (wanted, p.log)


def test_own_steps_also_run_on_cancel():
    p = printer(extra_cfg=own_steps())
    start(p)
    p.log.clear()
    p.cmd('CANCEL_PRINT')
    assert [l.split()[1] for l in p.log if l.startswith('M118')] == STEPS[8:], p.log


def test_own_steps_may_change_modes_home_or_switch_motors_off():
    plain = printer()
    start(plain)
    plain.cmd('END_PRINT')
    p = printer(extra_cfg=own_steps('  G91\n  M83'))  # relative moves left on by every step
    start(p)
    assert p.abs_xyz and p.abs_e
    p.cmd('END_PRINT')
    assert p.pos['x'] == plain.pos['x'] and p.pos['y'] == plain.pos['y'] and p.pos['z'] == plain.pos['z'], (p.pos, plain.pos)
    p = printer(extra_cfg=own_steps('  G28', ['START_PRINT']))  # homed by the step: not again
    start(p)
    assert p.log.count('G28 X') == 1, p.log
    p = printer(extra_cfg=own_steps('  M84', ['START_PRINT']))  # homed before, motors off in the step: homes
    p.cmd('G28')
    start(p)
    p = printer(extra_cfg=own_steps('  M84', ['END_PRINT_AFTER_HEATERS_OFF']))  # no lift and no park without a position
    start(p)
    p.cmd('END_PRINT')
    assert p.extruder['target'] == 0


def test_end_print_near_the_top():
    p = printer()
    start(p)
    p.cmd('G90')
    p.cmd('G1 Z375 F600')
    p.cmd('END_PRINT')
    assert p.pos['z'] == 380, p.pos


# ---- RatOS's smaller settings and commands, LEDs (design-ratos-parity.md §5)
def own(**v):
    return '[gcode_macro RavenOS]\n' + ''.join('variable_%s: %s\n' % kv for kv in v.items())


def test_home_y_first_q251():
    p = printer()
    p.cmd('G28')
    order(p.log, 'G28 X', 'RAVEN_HOMING_MOVE X=200.0', 'G28 Y', 'RAVEN_HOMING_MOVE Y=200.0', 'G28 Z')  # each axis leaves its end before the next one homes
    p = printer(extra_cfg=[own(home_y_first=True)])
    p.cmd('G28')
    order(p.log, 'G28 Y', 'RAVEN_HOMING_MOVE Y=200.0', 'G28 X', 'RAVEN_HOMING_MOVE X=200.0', 'G28 Z')


def test_homing_with_mesh_and_skew_still_on():
    for y_first in (False, True):
        p = printer(extra_cfg=[own(home_y_first=y_first)], skew_correction={}, skew_correction__pla={})
        p.cmd('G28')
        p.cmd('BED_MESH_CALIBRATE')
        p.cmd('SKEW_PROFILE LOAD=pla')
        p.cmd('M84')
        p.cmd('G28')
        assert p.mesh and p.skew and p.homed == 'xyz'  # both stay loaded


def test_safe_home_position():
    p = printer(extra_cfg=[own(safe_home_x=120, safe_home_y=9999)])
    p.cmd('G28')
    assert p.pos['x'] == 120 and p.pos['y'] == 410, p.pos  # never past the axis
    p = printer(extra_cfg=[own(safe_home_x=120, safe_home_y=90, beacon_contact_start_print_true_zero_fuzzy_position=False)], **BEACON)
    start(p)
    (cal,) = touches(p, 'BEACON_AUTO_CALIBRATE')
    assert (cal[1], cal[2]) == (120.0, 90.0), cal


def test_mesh_profile():
    p = printer(extra_cfg=[own(bed_mesh_profile='"mine"')])
    start(p)
    assert p.mesh == 'mine' and 'mine' in p.mesh_profiles
    p = printer(extra_cfg=[own(bed_mesh_profile='"mine"', calibrate_bed_mesh=False)])
    p.mesh_profiles['mine'] = {}
    start(p)
    assert p.mesh == 'mine'


def test_skew_profile():
    p = printer(extra_cfg=[own(skew_profile='"pla"')], skew_correction={}, skew_correction__pla={})
    start(p)
    order(p.log, 'SET_SKEW CLEAR=1', 'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=240.0', 'SKEW_PROFILE LOAD="pla"', 'G1 E28.0')
    assert p.skew == 'pla'
    p.cmd('END_PRINT')
    assert p.skew is None
    p = printer(extra_cfg=[own(skew_profile='"gone"')], skew_correction={})
    start(p)
    assert any('no saved skew profile called gone' in m for m in p.messages)
    p = printer(skew_correction={})
    p.skew = 'by hand'
    start(p)
    assert p.skew == 'by hand'  # without skew_profile nothing is touched


def prompts(p):
    return [m for m in p.messages if m.startswith('action:prompt_')]


def test_skew_correction_button_test_print_and_form():
    # Q651–Q658: the button clears + arms; the armed print loads no profile even with one set; its end switches the
    # flag for our own measurement window (pages/skew-form.js) on; Cancel switches it off; a refusal sets the reason
    p = printer(extra_cfg=[own(skew_profile='"pla"')], skew_correction={}, skew_correction__pla={})
    cal = lambda: p.macros['_RAVEN_SKEW_CAL']['vars']
    p.skew = 'pla'
    p.cmd('SKEW_CORRECTION')
    order(p.log, 'SET_SKEW CLEAR=1', 'GET_CURRENT_SKEW')
    assert p.skew is None and any('Start the skew square print now' in m for m in p.messages)
    assert cal()['form'] is False
    p.messages.clear()
    start(p)
    assert p.skew is None and 'SKEW_PROFILE LOAD="pla"' not in p.log, p.log
    assert any('no skew correction loaded' in m for m in p.messages)
    p.messages.clear()
    p.cmd('END_PRINT')
    assert cal()['form'] is True and cal()['error'] == '', cal()
    assert not prompts(p) and any('enter AC, BD and AD in the window' in m for m in p.messages)
    p.cmd('_RAVEN_SKEW_FORM_CLOSE')
    p.messages.clear()
    p.cmd('_RAVEN_SKEW_SQUARE')                       # "I have a printed square": Mainsail's box closes, ours opens
    assert 'action:prompt_end' in prompts(p) and cal()['form'] is True
    p.cmd('_RAVEN_SKEW_FORM_CLOSE')
    assert cal()['form'] is False
    # "I have a printed square"; a refusal from RAVEN_SKEW_SAVE comes back as the reason (quotes made safe)
    p.cmd('_RAVEN_SKEW_FORM ERROR="Skew correction: these three numbers don\'t make a square"')
    assert cal()['form'] is True and cal()['error'] == 'Skew correction: these three numbers don’t make a square', cal()
    p.print_state = 'complete'
    p.cmd('RAVEN_SKEW_SAVE AC=138.9 BD=138.2 AD=104')
    assert p.skew_saved == (138.9, 138.2, 104.0)
    # the next print is a normal one again: profile loaded
    start(p)
    assert p.skew == 'pla'


def test_skew_correction_cancelled_and_refused():
    p = printer(skew_correction={})
    p.cmd('SKEW_CORRECTION')
    start(p)
    p.messages.clear()
    p.cmd('CANCEL_PRINT')
    assert any('test print was cancelled' in m for m in p.messages) and not prompts(p)
    p.messages.clear()
    start(p)
    p.cmd('END_PRINT')
    assert not prompts(p)                              # disarmed: no form after a normal print
    p.print_state = 'printing'
    raises(lambda: p.cmd('SKEW_CORRECTION'), 'not during a print')
    raises(lambda: printer().cmd('SKEW_CORRECTION'), 'no [skew_correction] section')


def test_park_x():
    p = printer(extra_cfg=[own(start_print_park_x=30, pause_print_park_x=350, runout_park_x=60, end_print_park_x=399)])
    start(p)
    order(p.log, 'G0 X30.0 Y200.0')
    p.cmd('PAUSE')
    assert p.pos['x'] == 350, p.pos
    p.cmd('RESUME')
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert p.pos['x'] == 60, p.pos
    p.cmd('RESUME')
    p.cmd('END_PRINT')
    assert p.pos['x'] == 200 and any("can't park at X 399" in m for m in p.messages), p.messages


def test_temperature_offset_is_never_added_twice():
    p = printer(extra_cfg=[own(temperature_offset=8)])
    start(p)
    assert p.extruder['target'] == 248 and p.extruder['temperature'] == 248
    for _ in range(3):
        p.cmd('PAUSE')
        p.cmd('RESUME')
    assert p.extruder['target'] == 248, p.extruder
    p.cmd('PAUSE')
    p.cmd('UNLOAD_FILAMENT')
    p.cmd('LOAD_FILAMENT')
    p.cmd('LOAD_FILAMENT')
    assert p.extruder['target'] == 248, p.extruder
    p.cmd('RESUME')
    p.cmd('M104 S0')
    assert p.extruder['target'] == 0
    p.cmd('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=0')
    assert p.extruder['target'] == 0
    p.cmd('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60')
    assert p.bed['target'] == 60
    # nozzle growth: the touch had the offset too
    p = printer(extra_cfg=[own(temperature_offset=8)], **BEACON)
    start(p)
    assert abs(p.origin['z'] - 0.042) < 1e-9, p.origin


def test_filament_detection_switches():
    p = printer(extra_cfg=[own(enable_runout_detection=False, enable_clog_detection=False)])
    start(p)
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0 TANGLE=1')
    assert not p.paused
    # sensor switched off in Mainsail: no tangle either, unless told otherwise
    p = printer(sensor_on=False)
    start(p)
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0 TANGLE=1')
    assert not p.paused
    p = printer(extra_cfg=[own(toolhead_detect_clog_only_when_sensor_enabled=False)], sensor_on=False)
    start(p)
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0 TANGLE=1')
    assert p.paused
    p = printer(extra_cfg=[own(toolhead_sensor_button_only_when_sensor_enabled=True)], sensor_on=False)
    p.cmd('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0')
    assert p.log == [], p.log


def test_resume_after_insert_q252():
    p = printer(extra_cfg=[own(resume_after_insert=True)])
    start(p)
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')
    assert not p.paused and p.print_state == 'printing'
    p.cmd('END_PRINT')
    p.print_state = 'complete'
    p.cmd('_RAVEN_INSERT TOOLHEAD=0')  # no print: just loads


def test_unload_tip_forming():
    p = printer(extra_cfg=[own(enable_unload_tip_forming=True, purge_before_unload=12)])
    p.cmd('UNLOAD_FILAMENT')
    e = [float(l.split()[1][1:]) for l in p.log if l.startswith('G1 E')]
    assert e[0] == 12 and e[1] == -15 and e[5:13] == [10, -10] * 4, e
    assert abs(sum(e[1:5]) + 23) < 1e-6 and e[-1] == -95, e  # 18 + half a cooling move; 30 + 15 + 50 out
    p = printer(extra_cfg=['[gcode_macro _UNLOAD_WITHOUT_TIP_FORMING]\ngcode:\n  G1 E-7 F300\n'])
    p.cmd('UNLOAD_FILAMENT')
    assert [l for l in p.log if l.startswith('G1 E')] == ['G1 E-7 F300'], p.log
    p = printer(extra_cfg=[own(enable_unload_tip_forming=True)], extruder={'min_extrude_temp': 170.0, 'max_extrude_only_distance': 90.0, 'nozzle_diameter': 0.4, 'filament_diameter': 1.75})
    raises(lambda: p.cmd('UNLOAD_FILAMENT'), '95')


def test_small_commands():
    p = printer()
    p.cmd('MAYBE_HOME X=1')
    assert p.homed == 'x'
    p.cmd('MAYBE_HOME ABL=1')
    assert p.homed == 'xyz' and 'Z_TILT_ADJUST' in p.log and p.log.count('G28 X') == 1, p.log
    p.log.clear()
    p.cmd('MAYBE_HOME')
    assert p.log == []
    p.cmd('PID_CALIBRATE_HOTEND')
    assert any(m.startswith('T0 at the bed centre') for m in p.messages), p.messages  # never tuned on a pad (user 2026-12-14)
    p.cmd('PID_CALIBRATE_BED TEMP=90')
    assert 'PID_CALIBRATE HEATER=extruder TARGET=220' in p.log and 'PID_CALIBRATE HEATER=heater_bed TARGET=90' in p.log
    for c in ('GENERATE_SHAPER_GRAPHS', 'MEASURE_COREXY_BELT_TENSION', 'SAVE_Z_OFFSET', 'CACHE_IS_GRAPH_FILES'):
        raises(lambda: p.cmd(c), 'Unknown command')  # Q521: the old signposts are gone
    p.cmd('INITIALIZE_PA_TUNING')
    assert 'only works while a print' in p.messages[-1]
    p.cmd('CALIBRATE_ADAPTIVE_MESH X0=100 Y0=110 X1=200 Y1=900')
    assert p.mesh_area == ((100.0, 110.0), (200.0, 380.0)), p.mesh_area
    p.cmd('CALIBRATE_ADAPTIVE_MESH X0=100 Y0=110 X1=90 Y1=900 PROFILE=a')
    assert p.mesh_area == ((20.0, 20.0), (380.0, 380.0)) and p.mesh == 'a'
    start(p)
    p.cmd('INITIALIZE_PA_TUNING START=0.02 FACTOR=0.002')
    order(p.log, 'TUNING_TOWER COMMAND=SET_PRESSURE_ADVANCE PARAMETER=ADVANCE START=0.02 FACTOR=0.002')
    raises(lambda: p.cmd('PID_CALIBRATE_BED'), 'not during a print')
    raises(lambda: p.cmd('SET_CENTER_KINEMATIC_POSITION'), 'not during a print')


def test_debug_switch_and_q342_commands():
    # Q342/Q349: debug lines only while ENABLE_DEBUG is on, FILTER keeps one area
    p = printer(**BEACON)
    start(p)
    assert not any(m.startswith('DEBUG ') for m in p.messages), p.messages
    p = printer(**BEACON)
    p.cmd('ENABLE_DEBUG')
    start(p)
    dbg = [m for m in p.messages if m.startswith('DEBUG ')]
    assert any(m.startswith('DEBUG start_print: nozzle') for m in dbg), dbg
    assert any(m.startswith('DEBUG beacon: true zero spot') for m in dbg), dbg
    assert any(m.startswith('DEBUG mesh:') for m in dbg), dbg
    p = printer(**BEACON)
    p.cmd('ENABLE_DEBUG FILTER=Mesh')
    start(p)
    dbg = [m for m in p.messages if m.startswith('DEBUG ')]
    assert dbg and all(m.startswith('DEBUG mesh') for m in dbg), dbg
    p.cmd('DISABLE_DEBUG')
    n = len(p.messages)
    p.cmd('RAVEN_DEBUG PREFIX=mesh MSG=x')
    assert len(p.messages) == n
    # BEACON_PROBE_CLEAN: RatOS's parameters, never during a print, only with a Beacon
    p = printer(**BEACON)
    p.cmd('G28')
    p.log.clear()
    p.cmd('BEACON_PROBE_CLEAN X=60 Y=20 COUNT=3 SPACING=2 STAMP_SKIP=1 STAMP_DEPTH=0.05 STAMP_WAIT=100')
    probes = [t for t in touches(p, 'PROBE')]
    assert [round(t[1], 3) for t in probes] == [60.0, 60.0, 62.0, 64.0] and all(t[2] == 20.0 for t in probes), probes
    assert p.log.count('G4 P100') == 2, p.log
    raises(lambda: p.cmd('BEACON_PROBE_CLEAN X=60 Y=20 STAMP_DEPTH=0.3'), 'STAMP_DEPTH 0 to 0.2')
    raises(lambda: p.cmd('BEACON_PROBE_CLEAN'), 'give the spot')
    raises(lambda: printer().cmd('BEACON_PROBE_CLEAN X=1 Y=1'), 'no Beacon')
    start(p)
    raises(lambda: p.cmd('BEACON_PROBE_CLEAN X=60 Y=20'), 'not during a print')
    # VERIFY_HYBRID_INVERTED: an error line, never an emergency stop (Q353)
    p = printer()
    p.cmd('VERIFY_HYBRID_INVERTED')
    assert 'Inverted hybrid: no' in p.messages[-1], p.messages


def test_made_up_position_never_counts_as_homed():
    for cmd in ('G28', 'MAYBE_HOME', 'START'):
        p = printer()
        p.cmd('SET_CENTER_KINEMATIC_POSITION')
        assert p.homed == 'xyz'
        p.log.clear()
        start(p) if cmd == 'START' else p.cmd(cmd)
        # nothing is homed: the lift comes first, as after power on
        order(p.log, 'SET_KINEMATIC_POSITION SET_HOMED= CLEAR_HOMED=XYZ', 'SET_KINEMATIC_POSITION Z=0 SET_HOMED=Z', 'RAVEN_HOMING_MOVE Z=15', 'G28 X', 'G28 Y', 'G28 Z')
        assert not p.macros['MAYBE_HOME']['vars']['is_kinematic_position_overriden']
    p = printer()
    p.cmd('SET_CENTER_KINEMATIC_POSITION')
    p.log.clear()
    p.cmd('G28 Z')
    order(p.log, 'G28 X', 'G28 Y', 'G28 Z')
    assert p.homed == 'xyz' and not p.macros['MAYBE_HOME']['vars']['is_kinematic_position_overriden']


def test_prime_by_hand():
    p = printer()
    raises(lambda: p.cmd('PRIME_BLOB'), 'heat the nozzle')
    # not homed: it homes first, then measures
    p.bed_at = lambda x, y: 0.2
    p.cmd('PROBE_FOR_PRIMING')
    assert p.homed == 'xyz' and len(p.measured) == 2
    p.cmd('M109 S240')
    p.log.clear()
    p.cmd('PRIME_BLOB')
    order(p.log, 'G0 Z0.7 ', 'G1 E28.0 F300')
    # a print's measured heights end with its mesh
    p = printer()
    p.bed_at = lambda x, y: x / 1000
    start(p)
    assert p.macros['_RAVEN_PRIME_PROBE']['vars']['start'][0] != 0
    p.cmd('_ON_LAYER_CHANGE LAYER=2')
    raises(lambda: p.cmd('PRIME_BLOB'), 'not in the middle of a print')
    p.cmd('END_PRINT')
    assert p.macros['_RAVEN_PRIME_PROBE']['vars']['start'] == [0.0, 0.0]


def test_led_colours():
    mine = '[gcode_macro _USER_LED_SET]\ngcode:\n  M118 led {params.TOOLHEAD} {params.R} {params.G} {params.B}\n'
    p = printer(extra_cfg=[mine, own(led_status_error='1.0,0.5,0.0')], neopixel__nozzle_led_t0={})
    led = lambda: p.leds['nozzle_led_t0']
    assert led() == (1, 0.5, 0)  # startup
    p.cmd('G28')
    assert led() == (1, 1, 1)
    start(p)
    order(p.log, 'SET_LED LED=nozzle_led_t0 RED=0.0 GREEN=1.0 BLUE=1.0 SYNC=0', 'BED_MESH_CALIBRATE')
    assert led() == (1, 1, 1)
    p.cmd('PAUSE')
    assert led() == (0, 1, 1)
    p.cmd('RESUME')
    assert led() == (1, 1, 1)
    p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
    assert led() == (1, 0.5, 0) and 'M118 led 0 1.0 0.5 0.0' in p.log  # still visible after the unload
    p.cmd('LOAD_FILAMENT')
    assert led() == (0, 1, 0)
    p.cmd('RESUME')
    p.cmd('END_PRINT')
    assert led() == (1, 0.5, 0)



def test_printer_led_q460():
    # one strip for the whole printer: [neopixel PRINTER_LED] in printer.cfg gets the same status colours
    p = printer(neopixel__printer_led={})  # lower case, as Klipper's configfile.settings
    assert p.leds['PRINTER_LED'] == (1, 0.5, 0)  # startup = standby, orange (Q459)
    p.cmd('G28')
    start(p)
    assert p.leds['PRINTER_LED'] == (1, 1, 1)
    p.cmd('PAUSE')
    assert p.leds['PRINTER_LED'] == (0, 1, 1)
    p.cmd('RESUME')
    p.cmd('END_PRINT')
    assert p.leds['PRINTER_LED'] == (1, 0.5, 0)

def test_plain_on_off_led_q274():
    # one pin, no colours: on while the printer works (also on an error), off when idle/standby or motors off
    for kind, over, now in (('output_pin', {'output_pin nozzle_led_t0': {'pin': 'PA1'}}, lambda p: p.pins['nozzle_led_t0']),
                            ('white led', {'led nozzle_led_t0': {'white_pin': 'PA1'}}, lambda p: p.whites['nozzle_led_t0'])):
        p = printer(**{k.replace(' ', '__'): v for k, v in over.items()})
        assert now(p) == 0, kind  # startup = standby
        p.cmd('G28')
        assert now(p) == 1, kind
        start(p)
        assert now(p) == 1, kind
        p.cmd('PAUSE')
        assert now(p) == 1, kind
        p.cmd('RESUME')
        p.cmd('_RAVEN_RUNOUT TOOLHEAD=0')
        assert now(p) == 1, kind  # error colour = on
        p.cmd('LOAD_FILAMENT')
        p.cmd('RESUME')
        p.cmd('END_PRINT')
        assert now(p) == 0, kind
        p.cmd('G28')
        p.cmd('M84')
        assert now(p) == 0, kind
        assert not getattr(p, 'leds', {}), kind  # never sent as colours
    # an [led] with colour pins keeps the colours
    p = printer(led__nozzle_led_t0={'red_pin': 'PA1', 'green_pin': 'PA2', 'blue_pin': 'PA3'})
    p.cmd('G28')
    assert p.leds['nozzle_led_t0'] == (1, 1, 1) and not getattr(p, 'whites', {})


# ------------------------------------------------------------------------------------- nozzle brush (Q405–Q410)
def brush(pattern='"x"', **v):
    """The user's brush block (as the Configurator writes it); single-tool: front left, off the bed."""
    vals = dict(scrub_pattern=pattern, t0_x_start=5, t0_x_end=35, t0_y_start=-8, t0_y_end=-8, z_safe_height=20,
                z_scrub_height=5, scrub_speed=6000)
    vals.update(v)
    return '[gcode_macro _RAVEN_WIPE_CONFIG]\n' + ''.join('variable_%s: %s\n' % kv for kv in vals.items())


def wipes(p):
    return [l for l in p.log if l.startswith('G0 ') and l.endswith('F6000')]


def test_brush_off_by_default():
    p = printer(extra_cfg=[brush()])
    start(p)
    assert not wipes(p) and not any('Nozzle brush' in m for m in p.messages), p.messages


def test_brush_on_with_empty_values_stops_before_anything_moves_q405():
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True)])
    raises(lambda: start(p), 't0_x_start is empty, enter your value')
    assert not any(l.startswith('G28') or l.startswith('M140') for l in p.log), p.log
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True)])
    raises(lambda: start(p), 'scrub_pattern is empty')
    # scrub_temp / scrub_count have defaults: never named as empty
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True)])
    try:
        start(p)
    except KlipperError as e:
        assert 'scrub_temp' not in str(e) and 'scrub_count' not in str(e), str(e)


def test_brush_question_mark_left_in_stops_like_empty():
    # the user un-commented the Configurator's block but left a "?" placeholder (user 2026-12-14)
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True), brush(z_scrub_height='"?"')])
    raises(lambda: start(p), 'z_scrub_height is empty, enter your value')
    assert not any(l.startswith('G28') or l.startswith('M140') for l in p.log), p.log
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True), brush(pattern='"?"')])
    raises(lambda: start(p), 'scrub_pattern is empty')


def test_brush_wipes_before_printing_at_scrub_temp_q407():
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True), brush()])
    start(p)
    # no Beacon: no Z touch, so only the wipe before printing; heated at the bed centre to 150, then the brush, then print temp
    order(p.log, 'BED_MESH_CALIBRATE', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150.0',
          'TEMPERATURE_WAIT SENSOR=extruder MINIMUM=150.0 MAXIMUM=155.0', 'G0 Z20', 'G0 X5.0 Y-8.0', 'G0 Z5',
          'G0 X35.0 F6000', 'G0 X5.0 F6000', 'G0 Z20', 'M104 S240', 'G1 E28.0 F300')
    assert len(wipes(p)) == 10, wipes(p)
    i = p.log.index('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=150.0')
    assert any(l.startswith('RAVEN_HOMING_MOVE X=200.0 Y=200.0') for l in p.log[i - 3:i]), p.log[i - 5:i + 1]
    assert p.extruder['target'] == 240


def test_brush_wipes_before_the_beacon_touch_q406():
    p = printer(extra_cfg=[own(nozzle_wipe_enable=True), brush(scrub_temp=140, scrub_count=4)], **BEACON)
    start(p)
    order(p.log, 'Z_TILT_ADJUST', 'G28 Z', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=140.0', 'G0 X35.0 F6000',
          'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=170.0', 'BEACON_AUTO_CALIBRATE', 'BED_MESH_CALIBRATE',
          'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=140.0', 'G0 X35.0 F6000', 'M104 S240')
    assert len(wipes(p)) == 8, wipes(p)


def test_brush_patterns_q409():
    def run(pattern, **v):
        p = printer(extra_cfg=[brush(pattern, **v)])
        p.cmd('G28')
        p.cmd('NOZZLE_WIPE')
        return [l.rsplit(' F', 1)[0] for l in wipes(p)]
    assert run('"x"', scrub_count=3) == ['G0 X35.0', 'G0 X5.0', 'G0 X35.0']
    assert run('"y"', scrub_count=3, t0_y_end=-2) == ['G0 Y-2.0', 'G0 Y-8.0', 'G0 Y-2.0']
    assert run('"zigzag"', scrub_count=4, t0_y_end=-2) == ['G0 X35.0', 'G0 Y-6.0', 'G0 X5.0', 'G0 Y-4.0', 'G0 X35.0',
                                                          'G0 Y-2.0', 'G0 X5.0']
    assert run('"zigzag"', scrub_count=1, t0_y_end=-2) == ['G0 X35.0']


def test_brush_speed_as_entered_q410():
    p = printer(extra_cfg=[brush(scrub_speed=60000, scrub_count=2)])
    p.cmd('G28')
    p.cmd('NOZZLE_WIPE')
    assert [l for l in p.log if l.endswith('F60000')] == ['G0 X35.0 F60000', 'G0 X5.0 F60000'], p.log


def test_brush_checks_name_the_setting():
    def err(text, *cfg):
        p = printer(extra_cfg=list(cfg))
        p.cmd('G28')
        raises(lambda: p.cmd('NOZZLE_WIPE'), text)
        assert not wipes(p)
    err('scrub_pattern must be x, y or zigzag', brush('"circle"'))
    err("t0_x_end must be a number, not 'abc'", brush(t0_x_end='"abc"'))
    err("t0_x_end 450 is outside T0's X travel (0.0 to 400.0)", brush(t0_x_end=450))
    err('t0_y_start -20 is outside the Y travel', brush(t0_y_start=-20))
    err('z_safe_height 400 is outside the Z travel', brush(z_safe_height=400))
    err('scrub_count must be above 0', brush(scrub_count=0))
    p = printer(extra_cfg=[brush()])
    p.cmd('G28')
    raises(lambda: p.cmd('NOZZLE_WIPE TOOL=1'), 'this printer has no T1')
    # not homed: it homes first, then wipes
    p = printer(extra_cfg=[brush(scrub_count=1)])
    p.cmd('NOZZLE_WIPE')
    assert p.homed == 'xyz' and wipes(p), p.log
    assert p.log.index('G28 Z') < p.log.index(wipes(p)[0])


def test_brush_positions_ignore_the_gcode_offset():
    # the brush is fixed to the frame: a Z offset / babystep doesn't move where the nozzle wipes
    p = printer(extra_cfg=[brush(scrub_count=1)])
    p.cmd('G28')
    p.cmd('SET_GCODE_OFFSET X=2 Z=0.5')
    p.cmd('NOZZLE_WIPE')
    order(p.log, 'G0 Z19.5', 'G0 X3.0 Y-8.0', 'G0 Z4.5', 'G0 X33.0 F6000', 'G0 Z19.5')
    assert p.pos['x'] == 200 and p.pos['y'] == 200, p.pos  # back at the centre

# ---------------------------------------------------------------------------------------------- chamber heater (Q411–Q416)
CH_ON = '[gcode_macro RavenOS]\nvariable_chamber_heater_enable: True\n'
CH_ARGS = 'EXTRUDER_TEMP=240 BED_TEMP=100 CHAMBER_TEMP=45'
SENSOR = 'temperature_sensor chamber'


def g28s(p):
    return sum(1 for l in p.log if l.startswith('G28'))


def plain_g28s():
    p = printer()
    start(p, CH_ARGS)
    return g28s(p)


def test_chamber_heater_off_by_default():
    p = printer(heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    start(p, CH_ARGS)
    assert not any(m.startswith('Chamber') for m in p.messages), p.messages
    assert p.generic['chamber_heater']['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0
    assert g28s(p) == plain_g28s()  # no extra Z home


def test_chamber_bed_only_without_sensor_waits_on_the_nozzle():
    p = printer([CH_ON])
    start(p, CH_ARGS)
    assert g28s(p) == plain_g28s() + 1  # Z again after heating
    order(p.log, 'G28 Z', 'G0 Z100.0', 'G0 Y0.0', 'M106 S89', 'M140 S115', 'TEMPERATURE_WAIT SENSOR="extruder" MINIMUM=45.0',
          'M106 S0', 'G28 Z', 'M190 S100')
    assert any('no chamber sensor' in m for m in p.messages), p.messages
    assert p.timers['_RAVEN_CHAMBER_HOLD'] == 0  # nothing to hold by


def test_chamber_internal_heater_preheats_holds_and_stops():
    p = printer([CH_ON], heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    start(p, 'EXTRUDER_TEMP=240 BED_TEMP=100 START_CHAMBER_TEMP=40 CHAMBER_TEMP=45')
    order(p.log, 'M140 S115', 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=150',
          'TEMPERATURE_WAIT SENSOR="temperature_sensor chamber" MINIMUM=40.0', 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=70.0', 'G28 Z')
    assert p.timers['_RAVEN_CHAMBER_HOLD'] == 5 and p.macros['_RAVEN_CHAMBER']['vars']['target'] == 45
    # the hold timer: warm enough = off, cold = target + offset
    p.sensors[SENSOR]['temperature'] = 47
    p.fire('_RAVEN_CHAMBER_HOLD')
    assert p.generic['chamber_heater']['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 5
    p.sensors[SENSOR]['temperature'] = 43
    p.fire('_RAVEN_CHAMBER_HOLD')
    assert p.generic['chamber_heater']['target'] == 70
    p.cmd('END_PRINT')
    assert p.generic['chamber_heater']['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0


def test_chamber_hold_stops_when_the_print_stopped_without_end_print():
    p = printer([CH_ON], heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    start(p, CH_ARGS)
    p.print_state = 'error'
    p.sensors[SENSOR]['temperature'] = 30
    p.fire('_RAVEN_CHAMBER_HOLD')
    assert p.generic['chamber_heater']['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0


def test_chamber_cancel_turns_it_off():
    p = printer([CH_ON], heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    start(p, CH_ARGS)
    p.cmd('CANCEL_PRINT')
    assert p.generic['chamber_heater']['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0


def test_chamber_external_relay():
    p = printer([CH_ON], output_pin__chamber_heater_pin={}, temperature_sensor__chamber={}, fan_generic__chamber_heater_extra_fan={})
    start(p, CH_ARGS)
    order(p.log, 'M140 S115', 'SET_PIN PIN=chamber_heater_pin VALUE=1', 'SET_FAN_SPEED FAN=chamber_heater_extra_fan SPEED=1.0',
          'TEMPERATURE_WAIT SENSOR="temperature_sensor chamber"')
    assert p.pins['chamber_heater_pin'] == 1 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0  # control_external_heater off
    p.cmd('END_PRINT')
    assert p.pins['chamber_heater_pin'] == 0 and p.fans['chamber_heater_extra_fan'] == 0
    q = printer([CH_ON + 'variable_chamber_heater_control_external_heater: True\n'], output_pin__chamber_heater_pin={}, temperature_sensor__chamber={})
    start(q, CH_ARGS)
    q.sensors[SENSOR]['temperature'] = 50
    q.fire('_RAVEN_CHAMBER_HOLD')
    assert q.pins['chamber_heater_pin'] == 0 and q.timers['_RAVEN_CHAMBER_HOLD'] == 5


def test_chamber_already_warm_skips_the_preheat():
    p = printer([CH_ON], heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    p.sensors[SENSOR]['temperature'] = 50
    start(p, CH_ARGS)
    assert any('already at 50' in m for m in p.messages), p.messages
    assert 'G0 Z100.0' not in p.log and g28s(p) == plain_g28s()
    assert p.generic['chamber_heater']['target'] == 70


def test_chamber_filter_runs_while_preheating_then_follows_its_settings():
    p = printer([CH_ON], fan_generic__filter={})
    start(p, CH_ARGS)
    order(p.log, 'G28 Z', 'SET_FAN_SPEED FAN=filter SPEED=1.0', 'TEMPERATURE_WAIT', 'SET_FAN_SPEED FAN=filter SPEED=0', 'M190 S100',
          'SET_FAN_SPEED FAN=filter SPEED=0.5')


def test_chamber_buttons():
    p = printer(heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    raises(lambda: p.cmd('CHAMBER_HEATER_ON CHAMBER_TEMP=45'), 'switched off')
    p = printer([CH_ON], heater_generic__chamber_heater={}, temperature_sensor__chamber={})
    raises(lambda: p.cmd('CHAMBER_HEATER_ON'), 'needs CHAMBER_TEMP')
    p.cmd('CHAMBER_HEATER_ON CHAMBER_TEMP=45')
    order(p.log, 'G28 X', 'G28 Z', 'M140 S115', 'TEMPERATURE_WAIT', 'G28 Z')
    assert p.timers['_RAVEN_CHAMBER_HOLD'] == 5
    p.sensors[SENSOR]['temperature'] = 40
    p.fire('_RAVEN_CHAMBER_HOLD')  # no print, but started by the button: keeps holding
    assert p.generic['chamber_heater']['target'] == 70 and p.timers['_RAVEN_CHAMBER_HOLD'] == 5
    p.cmd('CHAMBER_HEATER_OFF')
    assert p.generic['chamber_heater']['target'] == 0 and p.bed['target'] == 0 and p.timers['_RAVEN_CHAMBER_HOLD'] == 0


def test_chamber_pid_tune():
    raises(lambda: printer().cmd('PID_CALIBRATE_CHAMBER_HEATER'), 'No chamber heater')
    p = printer(heater_generic__chamber_heater={})
    p.cmd('PID_CALIBRATE_CHAMBER_HEATER')
    order(p.log, 'PID_CALIBRATE HEATER=chamber_heater TARGET=150.0', 'SAVE_CONFIG')


def test_chamber_beacon_calibration_heats_first_without_hold():
    raises(lambda: printer(**HOT).cmd('BEACON_FINAL_CALIBRATION FORCE=True CHAMBER_TEMP=45'), 'needs the chamber heater')
    p = printer([CH_ON], **dict(HOT, heater_generic__chamber_heater={}, temperature_sensor__chamber={}))
    p.cmd('BEACON_FINAL_CALIBRATION FORCE=True BED_TEMP=70 CHAMBER_TEMP=45')
    order(p.log, 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=150', 'TEMPERATURE_WAIT SENSOR="temperature_sensor chamber"',
          'M190 S70', 'BEACON_AUTO_CALIBRATE', 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=0', 'TURN_OFF_HEATERS')
    assert p.timers['_RAVEN_CHAMBER_HOLD'] == 0 and p.generic['chamber_heater']['target'] == 0
    q = printer([CH_ON], **dict(HOT, heater_generic__chamber_heater={}, temperature_sensor__chamber={}))
    q.cmd('BEACON_CREATE_SCAN_COMPENSATION_MESH BED_TEMP=100 CHAMBER_TEMP=45')
    order(q.log, 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=150', '_RAVEN_SCAN_COMP_MEASURE', 'SET_HEATER_TEMPERATURE HEATER=chamber_heater TARGET=0', 'SAVE_CONFIG')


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
