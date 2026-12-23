# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_performance.py (the performance mode switch) with a small stand-in for Klipper. Run on
# the PC:   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import os
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_performance", os.path.join(RAVENOS, "klippy", "extras", "raven_performance.py"))
rp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rp)


class Err(Exception):
    pass


class Section:
    def __init__(self, cfg, name):
        self.cfg, self.name, self.o = cfg, name, cfg.data.get(name, {})

    def get_printer(self):
        return self.cfg.printer

    def error(self, msg):
        return Err(msg)

    def has_section(self, n):
        return n in self.cfg.data

    def getsection(self, n):
        return Section(self.cfg, n)

    def get(self, k, default=None):
        return self.o.get(k, default)

    def getfloat(self, k, default=None, minval=None, above=None, note_valid=True):
        return float(self.o[k]) if k in self.o else default

    def getint(self, k, default=None, note_valid=True):
        return int(self.o[k]) if k in self.o else default

    def getboolean(self, k, default=None):
        return default

    def getchoice(self, k, choices):
        return choices[self.o[k]]

    def get_prefix_options(self, pre):
        return [k for k in self.o if k.startswith(pre)]


class Cfg:
    def __init__(self, data):
        self.data, self.printer = data, Printer()


class Kin:
    max_z_velocity = 50.
    max_z_accel = 600.


class Toolhead:
    def __init__(self):
        self.kin, self.set = Kin(), None

    def get_last_move_time(self):
        return 1.

    def get_kinematics(self):
        return self.kin

    def set_max_velocities(self, v, a, scv, mcr):
        self.set = (v, a, scv, mcr)


class Gcode:
    def __init__(self):
        self.ran, self.said, self.cmds = [], [], {}

    def register_mux_command(self, cmd, key, value, fn, desc=None):
        self.cmds['%s %s=%s' % (cmd, key, value)] = fn

    def register_command(self, cmd, fn, desc=None):
        self.cmds[cmd] = fn

    def run_script(self, s):
        self.ran.append(s)

    run_script_from_command = run_script

    def respond_info(self, s):
        self.said.append(s)

    def respond_raw(self, s):
        self.said.append(s)


class Reactor:
    NEVER = 9e99

    def __init__(self):
        self.timers = {}

    def register_callback(self, fn):
        fn(0)

    def monotonic(self):
        return 0.

    def register_timer(self, fn):
        self.timers[fn] = self.NEVER
        return fn

    def update_timer(self, t, when):
        self.timers[t] = when


# Klipper's TMC driver: get_status belongs to its TMCCommandHelper, which holds the current helper and the registers
FIELD_REG = {'tbl': 'CHOPCONF', 'toff': 'CHOPCONF', 'hend': 'CHOPCONF', 'hstrt': 'CHOPCONF'}


class CurrentHelper:
    def __init__(self, run):
        self.run, self.hold = run, 0.8

    def get_current(self):
        return (self.run, self.hold, self.hold, 2.0)

    def set_current(self, run, hold, print_time):
        self.run, self.hold = run, hold


class Fields:
    def __init__(self):
        self.v = {}

    def lookup_register(self, f, default=None):
        return FIELD_REG.get(f, default)

    def set_field(self, f, v):
        self.v[f] = v
        return v


class McuTmc:
    def __init__(self):
        self.writes = []

    def set_register(self, reg, val, print_time=None):
        self.writes.append((reg, val))


class CmdHelper:
    def __init__(self, run):
        self.current_helper, self.fields, self.mcu_tmc = CurrentHelper(run), Fields(), McuTmc()

    def get_status(self, t):
        return {}


class Driver:
    def __init__(self, run):
        self.helper = CmdHelper(run)
        self.get_status = self.helper.get_status


class Stats:
    state = 'standby'

    def get_status(self, t):
        return {'state': self.state}


class SaveVars:
    def __init__(self):
        self.v = {}

    def get_status(self, t):
        return {'variables': self.v}


class Printer:
    command_error = Err

    def __init__(self):
        self.objs = {'gcode': Gcode(), 'toolhead': Toolhead(), 'print_stats': Stats(), 'save_variables': SaveVars()}
        self.handlers = {}
        self.reactor = Reactor()

    def get_reactor(self):
        return self.reactor

    def lookup_object(self, n, default=None):
        return self.objs.get(n, default)

    def add_object(self, n, o):
        self.objs[n] = o

    def register_event_handler(self, ev, fn):
        self.handlers[ev] = fn


class Gcmd:
    def __init__(self, value=None):
        self.value, self.said = value, []

    def get_float(self, k, default=None, minval=None, maxval=None):
        return self.value

    def respond_info(self, s):
        self.said.append(s)

    def error(self, msg):
        return Err(msg)


def v_core_4(mode='performance', **changes):
    """The 300 as the app writes it, started in `mode`. `changes` = sections the user edited by hand."""
    perf = mode == 'performance'
    data = {
        'raven_performance': {
            'mode': mode,
            'normal_max_velocity': '300', 'normal_max_accel': '3000', 'normal_max_z_velocity': '30', 'normal_max_z_accel': '50',
            'normal_travel_speed': '300', 'normal_travel_accel': '3000',
            'performance_max_velocity': '800', 'performance_max_accel': '10000', 'performance_max_z_velocity': '50',
            'performance_max_z_accel': '600', 'performance_travel_speed': '600', 'performance_travel_accel': '8000',
            'normal_stepper_x': '1.1, 1, 3, 0, 0', 'performance_stepper_x': '1.6, 2, 3, 0, 6',
            'normal_stepper_z': '1.1, 1, 3, 0, 0', 'performance_stepper_z': '1.6, 2, 3, 0, 6',
            'normal_stepper_y': '1.1', 'performance_stepper_y': '1.6, 2, 3, 0, 6',
        },
        'output_pin performance_mode': {},
        'printer': {'max_velocity': '800' if perf else '300', 'max_accel': '10000' if perf else '3000',
                    'max_z_velocity': '50' if perf else '30', 'max_z_accel': '600' if perf else '50'},
        'gcode_macro RavenOS': {'variable_macro_travel_speed': '600' if perf else '300',
                                'variable_macro_travel_accel': '8000' if perf else '3000'},
        'tmc2209 stepper_x': dict(run_current='1.6', driver_TBL='2', driver_TOFF='3', driver_HEND='0', driver_HSTRT='6')
        if perf else dict(run_current='1.1', driver_TBL='1', driver_TOFF='3', driver_HEND='0', driver_HSTRT='0'),
        'tmc2209 stepper_z': dict(run_current='1.6', driver_TBL='2', driver_TOFF='3', driver_HEND='0', driver_HSTRT='6')
        if perf else dict(run_current='1.1', driver_TBL='1', driver_TOFF='3', driver_HEND='0', driver_HSTRT='0'),
        'tmc2209 stepper_y': dict(run_current='1.6', driver_TBL='2', driver_TOFF='3', driver_HEND='0', driver_HSTRT='6')
        if perf else dict(run_current='1.1'),
    }
    for k, v in changes.items():
        data[k.replace('__', ' ')].update(v)
    cfg = Cfg(data)
    for sec, o in data.items():
        if sec.startswith('tmc'):
            cfg.printer.objs[sec] = Driver(float(o['run_current']))
    return rp.RavenPerformance(Section(cfg, 'raven_performance')), cfg.printer


def amps(printer, name):
    return printer.objs['tmc2209 ' + name].helper.current_helper.run


def fields(printer, name):
    return printer.objs['tmc2209 ' + name].helper.fields.v


class Parse(unittest.TestCase):
    def test_motor(self):
        self.assertEqual(rp.parse_motor('1.6, 2, 3, 0, 6'), (1.6, (2, 3, 0, 6)))
        self.assertEqual(rp.parse_motor('1.1'), (1.1, None))
        for bad in ('1.1, 2', '0', '1.6, 4, 3, 0, 6', '1.6, 2, 0, 0, 6', '1.6, 2, 3, 0, 8'):
            with self.assertRaises(ValueError):
                rp.parse_motor(bad)

    def test_start_mode(self):
        self.assertEqual(rp.start_mode('normal', None, None), 'normal')
        self.assertEqual(rp.start_mode('normal', 1, 0), 'performance')       # switched in Mainsail, app unchanged
        self.assertEqual(rp.start_mode('performance', 0, 1), 'normal')
        self.assertEqual(rp.start_mode('performance', 0, 0), 'performance')  # the app saved a new choice
        self.assertEqual(rp.start_mode('normal', None, 0), 'normal')          # RAVEN_PERFORMANCE_RESET


class Switching(unittest.TestCase):
    def test_off_then_on(self):
        p, printer = v_core_4('performance')
        g = printer.objs['gcode']
        self.assertEqual(p.left_out, [])
        g.cmds['PERFORMANCE_MODE_OFF'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)
        self.assertEqual(fields(printer, 'stepper_x'), {'tbl': 1, 'toff': 3, 'hend': 0, 'hstrt': 0})
        # Y has no fixed values at 1.1 A: Klipper's TMC2209 defaults
        self.assertEqual(fields(printer, 'stepper_y'), {'tbl': 2, 'toff': 3, 'hend': 0, 'hstrt': 5})
        self.assertIn('SET_GCODE_VARIABLE MACRO=RavenOS VARIABLE=macro_travel_speed VALUE=300', g.ran)
        th = printer.objs['toolhead']
        self.assertEqual(th.set, (300., 3000., None, None))
        self.assertEqual((th.kin.max_z_velocity, th.kin.max_z_accel), (30., 50.))
        self.assertIn('SAVE_VARIABLE VARIABLE=performance_mode VALUE=0', g.ran)
        self.assertIn('SAVE_VARIABLE VARIABLE=performance_mode_app VALUE=1', g.ran)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        g.cmds['PERFORMANCE_MODE_ON'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_y'), 1.6)
        self.assertEqual(fields(printer, 'stepper_y')['hstrt'], 6)
        self.assertEqual(th.set, (800., 10000., None, None))
        self.assertEqual(th.kin.max_z_velocity, 50.)

    def test_quiet_console(self):
        p, printer = v_core_4('performance')
        g = printer.objs['gcode']
        cmd = Gcmd()
        g.cmds['PERFORMANCE_MODE_OFF'](cmd)
        self.assertFalse(any(s.startswith('SET_TMC') for s in g.ran))
        self.assertEqual(g.said, [])
        self.assertEqual(cmd.said, ['Performance mode off: motors 1.1 A, speed 300 mm/s, accel 3000'])

    def test_box_switch(self):
        p, printer = v_core_4('performance')
        g = printer.objs['gcode']
        g.cmds['SET_PIN PIN=performance_mode'](Gcmd(0.))
        # nothing changed yet; the switch shows the new position, the box is open
        self.assertEqual(amps(printer, 'stepper_x'), 1.6)
        self.assertTrue(p.switch.on)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        self.assertIn('// action:prompt_begin Performance mode', g.said)
        self.assertIn('// action:prompt_text Switch performance mode off?', g.said)
        self.assertIn('// action:prompt_text Motors 1.1 A, speed 300 mm/s, accel 3000.', g.said)
        self.assertIn('// action:prompt_footer_button Switch|_PERFORMANCE_MODE_CONFIRM|primary', g.said)
        self.assertEqual(g.said[-1], '// action:prompt_show')
        g.said.clear()
        cmd = Gcmd()
        g.cmds['_PERFORMANCE_MODE_CONFIRM'](cmd)
        self.assertEqual(g.said, ['// action:prompt_end'])
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)
        self.assertFalse(p.switch.on)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        self.assertEqual(cmd.said, ['Performance mode off: motors 1.1 A, speed 300 mm/s, accel 3000'])

    def test_box_cancel(self):
        p, printer = v_core_4('normal')
        g = printer.objs['gcode']
        g.cmds['SET_PIN PIN=performance_mode'](Gcmd(1.))
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 1.})
        cmd = Gcmd()
        g.cmds['_PERFORMANCE_MODE_CANCEL'](cmd)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)
        self.assertEqual(cmd.said, ['Performance mode stays off'])
        self.assertFalse(any(s.startswith('SAVE_VARIABLE VARIABLE=performance_mode VALUE=1') for s in g.ran))
        # a late Switch press after Cancel does nothing
        g.cmds['_PERFORMANCE_MODE_CONFIRM'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)

    def test_box_closed_with_x_flips_back(self):
        p, printer = v_core_4('normal')
        g = printer.objs['gcode']
        g.cmds['SET_PIN PIN=performance_mode'](Gcmd(1.))
        (timer, when), = printer.reactor.timers.items()
        self.assertEqual(when, rp.CONFIRM_WAIT)
        timer(when)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        # Switch in the still-open box still works
        g.cmds['_PERFORMANCE_MODE_CONFIRM'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_x'), 1.6)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 1.})

    def test_flip_back_while_box_open_cancels(self):
        p, printer = v_core_4('normal')
        g = printer.objs['gcode']
        g.cmds['SET_PIN PIN=performance_mode'](Gcmd(1.))
        g.cmds['SET_PIN PIN=performance_mode'](Gcmd(0.))
        self.assertIn('// action:prompt_end', g.said)
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        self.assertIsNone(p.asked)

    def test_box_refused_while_printing(self):
        p, printer = v_core_4('normal')
        printer.objs['print_stats'].state = 'paused'
        with self.assertRaises(Err):
            printer.objs['gcode'].cmds['SET_PIN PIN=performance_mode'](Gcmd(1.))
        self.assertNotIn('// action:prompt_show', printer.objs['gcode'].said)

    def test_current_above_driver_max_refused(self):
        p, printer = v_core_4('normal')
        printer.objs['tmc2209 stepper_x'].helper.current_helper.get_current = lambda: (1.1, 0.8, 0.8, 1.5)
        with self.assertRaises(Err):
            printer.objs['gcode'].cmds['PERFORMANCE_MODE_ON'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_y'), 1.1)      # nothing half-switched
        self.assertFalse(p.switch.on)

    def test_older_klipper_current_tuple(self):
        p, printer = v_core_4('normal')
        ch = printer.objs['tmc2209 stepper_x'].helper.current_helper
        ch.get_current = lambda: (ch.run, 0.7, 2.0)          # before Klipper kept the asked hold current
        printer.objs['gcode'].cmds['PERFORMANCE_MODE_ON'](Gcmd())
        self.assertEqual((ch.run, ch.hold), (1.6, 0.7))

    def test_not_a_klipper_helper_uses_commands(self):
        p, printer = v_core_4('performance')
        printer.objs['tmc2209 stepper_x'] = object()
        g = printer.objs['gcode']
        g.cmds['PERFORMANCE_MODE_OFF'](Gcmd())
        self.assertIn('SET_TMC_CURRENT STEPPER=stepper_x CURRENT=1.100', g.ran)
        self.assertIn('SET_TMC_FIELD STEPPER=stepper_x FIELD=tbl VALUE=1', g.ran)
        self.assertEqual(amps(printer, 'stepper_z'), 1.1)

    def test_refused_while_printing(self):
        p, printer = v_core_4('normal')
        printer.objs['print_stats'].state = 'printing'
        with self.assertRaises(Err):
            printer.objs['gcode'].cmds['PERFORMANCE_MODE_ON'](Gcmd())
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 0.})
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)

    def test_hand_changes_stay(self):
        p, printer = v_core_4('performance', printer={'max_velocity': '500'}, tmc2209__stepper_z={'driver_HSTRT': '4'})
        self.assertEqual(sorted(p.left_out), ['printer max_velocity', 'stepper_z'])
        g = printer.objs['gcode']
        g.cmds['PERFORMANCE_MODE_OFF'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_z'), 1.6)
        self.assertEqual(fields(printer, 'stepper_z'), {})
        self.assertEqual(printer.objs['toolhead'].set, (None, 3000., None, None))

    def test_autotune_keeps_its_tuning(self):
        p, printer = v_core_4('performance')
        printer.objs['autotune_tmc stepper_x'] = object()
        g = printer.objs['gcode']
        g.cmds['PERFORMANCE_MODE_OFF'](Gcmd())
        self.assertEqual(amps(printer, 'stepper_x'), 1.1)
        self.assertEqual(fields(printer, 'stepper_x'), {})

    def test_start_puts_back_the_saved_position(self):
        p, printer = v_core_4('normal')
        printer.objs['save_variables'].v = {'performance_mode': 1, 'performance_mode_app': 0}
        printer.handlers['klippy:ready']()
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 1.})
        self.assertEqual(amps(printer, 'stepper_x'), 1.6)
        self.assertIn('Performance mode on: motors 1.6 A, speed 800 mm/s, accel 10000 (as last switched)',
                      printer.objs['gcode'].said)

    def test_app_choice_beats_saved_position(self):
        p, printer = v_core_4('performance')
        printer.objs['save_variables'].v = {'performance_mode': 0, 'performance_mode_app': 0}
        printer.handlers['klippy:ready']()
        g = printer.objs['gcode']
        self.assertEqual(printer.objs[rp.SWITCH].get_status(0), {'value': 1.})
        self.assertEqual(amps(printer, 'stepper_x'), 1.6)
        self.assertEqual(fields(printer, 'stepper_x'), {})
        self.assertIn('SAVE_VARIABLE VARIABLE=performance_mode VALUE=1', g.ran)


if __name__ == '__main__':
    unittest.main()
