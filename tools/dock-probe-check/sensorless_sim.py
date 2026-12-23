# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
# Watches the motors' currents while X and Y home, only for run.py (Klipper's batch mode, no hardware).
#   SIM_CURRENT X=<A> Y=<A> ACCEL=<mm/s²>   what is set now has to be this
#   SIM_HOMED LOG=x:<X motor A>/<Y motor A>/<accel>,y:…   what was set while each axis homed, since the last SIM_HOMED
#   SIM_FAIL AXIS=x|y|-   that axis doesn't find its end
class SensorlessSim:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.gcode = self.printer.lookup_object('gcode')
        self.asked = {}
        self.log = []
        self.fail = '-'
        for n in ('CURRENT', 'HOMED', 'FAIL'):
            self.gcode.register_command('SIM_' + n, getattr(self, 'cmd_' + n))
        self.printer.register_event_handler('klippy:ready', self._ready)
        self.printer.register_event_handler('homing:home_rails_begin', self._begin)

    def _ready(self):
        # the current as it was asked for; the driver itself rounds it
        for axis, name in (('x', 'tmc2209 stepper_x'), ('y', 'tmc5160 stepper_y')):
            helper = self.printer.lookup_object(name).get_status.__self__.current_helper
            self.asked[axis] = self.printer.lookup_object('configfile').get_status(0)['settings'][name]['run_current']
            orig = helper.set_current

            def set_current(run, hold, print_time, axis=axis, orig=orig):
                self.asked[axis] = run
                orig(run, hold, print_time)
            helper.set_current = set_current

    def _now(self):
        accel = self.printer.lookup_object('toolhead').get_status(self.printer.get_reactor().monotonic())['max_accel']
        return '%g/%g/%g' % (round(self.asked['x'], 3), round(self.asked['y'], 3), accel)

    def _begin(self, homing, rails):
        axis = 'xyz'[homing.get_axes()[0]]
        if axis == 'z':
            return
        self.log.append('%s:%s' % (axis, self._now()))
        if axis == self.fail:
            raise self.gcode.error("No trigger on %s after full movement" % axis)

    def cmd_CURRENT(self, gcmd):
        want = '%s/%s/%s' % (gcmd.get('X'), gcmd.get('Y'), gcmd.get('ACCEL'))
        if self._now() != want:
            raise Exception("SIM: current X/Y/accel is %s, expected %s" % (self._now(), want))

    def cmd_HOMED(self, gcmd):
        if ','.join(self.log) != gcmd.get('LOG'):
            raise Exception("SIM: homed with %s" % ','.join(self.log))
        self.log = []

    def cmd_FAIL(self, gcmd):
        self.fail = gcmd.get('AXIS')


def load_config(config):
    return SensorlessSim(config)
