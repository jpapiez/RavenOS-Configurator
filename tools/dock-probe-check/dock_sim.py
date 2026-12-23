# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
# Stand-in for a dock and its probe, only for run.py (Klipper's batch mode, no hardware). Follows the toolhead: leaving the
# dock towards "exit" puts the probe on, leaving it towards "side" takes it off. Stops when the probe would drag.
#   SIM_RUN CMD="…" [ERROR="part of the expected error"]   run a command; a wrong or missing error fails the check
#       [MIN=<s> MAX=<s>] how long it has to take
#   SIM_LATER AFTER=<s> CMD="…"   comes in after that time the way a screen sends it, also while another command runs
#   SIM_SET [ATTACHED=0|1] [FAULT=none|nopickup|nostow|lost]
#   SIM_BED X=<mm per mm> Y=<mm per mm>   the bed leans, 0 at X 150 Y 150
#   SIM_PRIMED AT=<x>,<y> PUSH=<mm>   since the last one: one push there with the nozzle 0.5 mm over the bed, and the line's end 0.2 mm over it
#   SIM_EXPECT [ATTACHED=0|1] [TRIPS=<fetch+put back trips since the last SIM_EXPECT>] [LOG=<A,B,C in this order>]
SPOT = {'preflight': (30., 60.), 'side': (13., 60.), 'dock': (13., 6.5), 'exit': (60., 6.5)}
CLEAR = 10.  # mm: lowest nozzle Z for X/Y travel with this probe on


class DockSim:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.gcode = self.printer.lookup_object('gcode')
        self.attached = False
        self.fault = 'none'
        self.trips = []
        self.log = []
        self.lean = (0., 0.)
        self.pushes, self.lines = [], []
        for n in ('RUN', 'LATER', 'SET', 'EXPECT', 'BED', 'PRIMED'):
            self.gcode.register_command('SIM_' + n, getattr(self, 'cmd_' + n))
        self.printer.register_event_handler('klippy:ready', self._ready)

    def _ready(self):
        self.probe = self.printer.lookup_object('probe')
        self.probe.cmd_helper.query_endstop = lambda print_time: 0 if self.attached else 1
        self.toolhead = th = self.printer.lookup_object('toolhead')
        orig = th.move

        def move(newpos, speed):
            old = list(th.get_position())
            orig(newpos, speed)
            self._moved(old, list(newpos))
        th.move = move
        homing = self.printer.lookup_object('homing')
        # batch mode "triggers" where a probing move ends: end it at the probe's own height, the bed is flat
        probing = homing.probing_move

        def probing_move(mcu_probe, pos, speed, **kw):
            pos = list(pos)
            switch = self.printer.lookup_object('raven_nozzle_probe', None)
            if switch is not None and mcu_probe is switch.mcu_endstop:
                # IDEX: the VAOC switch; T1's nozzle reaches 0.15 mm further down than T0's
                pos[2] = -2. if self.toolhead.get_extruder().get_name() == 'extruder' else -1.85
                return probing(mcu_probe, pos, speed, **kw)
            off = self.probe.get_offsets()
            pos[2] = off[2] + self._bed(pos[0] + off[0], pos[1] + off[1])
            return probing(mcu_probe, pos, speed, **kw)
        homing.probing_move = probing_move
        if self.printer.lookup_object('raven_dock_probe', None) is None:
            return  # a probe without a dock
        self._watch()
        home = homing.cmd_G28

        def g28(gcmd):
            self.log.append('G28' + ''.join(a for a in 'XYZ' if gcmd.get(a, None) is not None))
            self._need('Z' in self.log[-1], 'G28 Z')
            home(gcmd)
        override = self.printer.lookup_object('homing_override', None)
        override.prev_G28 = g28

    def _watch(self):
        # what runs once the module has fetched the probe
        mod = self.printer.lookup_object('raven_dock_probe')
        guard = mod._guard

        def watched(orig, gcmd):
            self.log.append(gcmd.get_command())
            self._need(True, gcmd.get_command())
            if self.fault == 'lost':
                self.attached = False
                raise self.gcode.error("Probe triggered prior to movement")
            guard(orig, gcmd)
        mod._guard = watched

    def _need(self, needed, what):
        if needed and not self.attached:
            raise Exception("SIM: %s without the probe on the toolhead" % what)

    def _at(self, pos, name):
        return abs(pos[0] - SPOT[name][0]) < .01 and abs(pos[1] - SPOT[name][1]) < .01

    def _moved(self, old, new):
        xy = abs(old[0] - new[0]) + abs(old[1] - new[1]) > .001
        now = self.printer.get_reactor().monotonic()
        if xy and self.attached and 'z' in self.toolhead.get_status(now)['homed_axes'] and min(old[2], new[2]) < CLEAR:
            raise Exception("SIM: the probe drags over the bed: %s -> %s" % (old[:3], new[:3]))
        if len(new) > 3 and new[3] - old[3] > 0:
            over = new[2] - self._bed(*new[:2])
            if not xy and abs(new[2] - old[2]) < .001:
                self.pushes.append((new[0], new[1], over, new[3] - old[3]))
            elif xy:
                self.lines.append(over)
        if self._at(old, 'dock') and xy:
            if self._at(new, 'exit') and not self.attached:
                self.trips.append('fetch')
                self.attached = self.fault != 'nopickup'
            elif self._at(new, 'side') and self.attached:
                self.trips.append('back')
                self.attached = self.fault == 'nostow'
            else:
                raise Exception("SIM: left the dock the wrong way: %s" % (new[:2],))
        elif self._at(new, 'dock') and xy and not self._at(old, 'exit' if self.attached else 'side'):
            raise Exception("SIM: into the dock from the wrong side: %s" % (old[:2],))

    def _bed(self, x, y):
        return (x - 150.) * self.lean[0] + (y - 150.) * self.lean[1]

    def cmd_BED(self, gcmd):
        self.lean = (gcmd.get_float('X', 0.), gcmd.get_float('Y', 0.))

    def cmd_PRIMED(self, gcmd):
        x, y = [float(v) for v in gcmd.get('AT').split(',')]
        ok = len(self.pushes) == 1 and all(abs(a - b) < .01 for a, b in zip(self.pushes[0], (x, y, .5, gcmd.get_float('PUSH'))))
        if not ok or not self.lines or abs(self.lines[-1] - .2) > .02:
            raise Exception("SIM: primed %s, line %s over the bed" % (self.pushes, self.lines[-1:]))
        self.pushes, self.lines = [], []

    def cmd_LATER(self, gcmd):
        cmd, r = gcmd.get('CMD'), self.printer.get_reactor()
        r.register_callback(lambda e: self.gcode.run_script(cmd), r.monotonic() + gcmd.get_float('AFTER'))

    def cmd_RUN(self, gcmd):
        r = self.printer.get_reactor()
        began = r.monotonic()
        self._run(gcmd)
        took = r.monotonic() - began
        if not gcmd.get_float('MIN', 0.) <= took <= gcmd.get_float('MAX', 9999.):
            raise Exception("SIM: %s took %.1f s" % (gcmd.get('CMD'), took))

    def _run(self, gcmd):
        want = gcmd.get('ERROR', None)
        fileinput, self.gcode.is_fileinput = self.gcode.is_fileinput, False  # batch mode exits on any error
        try:
            self.gcode.run_script_from_command(gcmd.get('CMD'))
        except self.gcode.error as e:
            if want is None or want not in str(e):
                raise Exception("SIM: %s gave: %s" % (gcmd.get('CMD'), e))
            return
        finally:
            self.gcode.is_fileinput = fileinput
        if want is not None:
            raise Exception("SIM: %s gave no error, expected: %s" % (gcmd.get('CMD'), want))

    def cmd_SET(self, gcmd):
        self.attached = bool(gcmd.get_int('ATTACHED', self.attached))
        self.fault = gcmd.get('FAULT', self.fault)

    def cmd_EXPECT(self, gcmd):
        a = gcmd.get_int('ATTACHED', int(self.attached))
        t = gcmd.get('TRIPS', None)
        if a != int(self.attached):
            raise Exception("SIM: probe attached = %s, expected %s" % (self.attached, a))
        if t is not None and t != (','.join(self.trips) or 'none'):
            raise Exception("SIM: trips %s, expected %s" % (self.trips, t))
        order = gcmd.get('LOG', None)
        if order is not None and order != ','.join(self.log):
            raise Exception("SIM: ran %s, expected %s" % (','.join(self.log), order))
        self.trips, self.log = [], []


def load_config(config):
    return DockSim(config)
