# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
# Stand-in for the Beacon's own Klipper module, only for run.py (copied to extras/beacon.py; batch mode, no hardware).
# Our own code: the commands and status our macros use, on top of Klipper's normal probe. Touches and latency are made up.
#   SIM_TOUCH [GROWTH=<mm per 100 °C>] [LATENCY=<n>]
#   SIM_USED LOG=<A|B>    what probed since the last SIM_USED, e.g. Z_TILT_ADJUST:contact:2 or BED_MESH_CALIBRATE:proximity:25
#   SIM_ORIGIN Z=<mm>     the G-code Z offset has to be this
#   SIM_SAVED TEXT=<part> SAVE_CONFIG wrote this into printer.cfg (Klipper isn't restarted here)
#   SIM_SCV V=<mm/s>      the corner speed has to be this
#   SIM_SURFACE [TILT_X=] [TILT_Y=] [ERR=<mm>] [DIRTY_EVERY=<n>] [ROUGH=<mm>]   a made-up bed for PROBE and
#                         BEACON_OFFSET_COMPARE: touch = tilt (+ a textured sheet: peaks up to ROUGH, about 1 mm apart);
#                         scan = tilt - ERR x a pattern every 60 mm (what the Beacon sees wrong); every n-th single touch
#                         lands 0.2 mm high (dirt). Both read from the Z 0 the last BEACON_AUTO_CALIBRATE set, as a Beacon
#   SIM_TZC [MIN=] [MAX=] [TOUCHES=] [THROWN=] [REST=<mm>]   raven_true_zero's last correction is within MIN..MAX, with
#                         that many touches / thrown away; REST = the G-code Z offset without the correction
#   SIM_COMP KIND=<raven_mesh_kind of the loaded mesh> [USED=<compensation mesh>] [MADE=<name>] [COUNT=<n>]
#            [MATCH=<mm>]: every point of the mesh just made is within this of SIM_SURFACE's scan error (touch - scan)
#   SIM_SOAK [UM=<µm>] [TAU=<s>] [DRIFT=<nm/s>] [NOISE=<mm>] [BAD=1] [SPEED=<x>]   the bed while it heats, for the streamed
#                         distances (adaptive heat soak): settles by UM with settling time TAU, plus a DRIFT that never stops;
#                         BAD=1 = no readable distance. The stream runs SPEED times faster than real time (default 1200)
#   SIM_SOAKED [MIN=<s>] [MAX=<s>] [COUNT=<n>]   the last adaptive soak took MIN..MAX s (its own measure, stream time);
#                         COUNT streams since the last SIM_SOAKED
import math
import random
from . import probe

TICK = .05
HZ = 20.


class Stream:
    """streaming_session(): made-up distances, faster than real time, until stopped."""
    def __init__(self, sim, cb):
        self.sim, self.cb = sim, cb
        sim.streams += 1
        self.reactor = sim.printer.get_reactor()
        self.timer = self.reactor.register_timer(self._tick, self.reactor.NOW)

    def _tick(self, eventtime):
        sim = self.sim
        for i in range(int(HZ * sim.soak['speed'] * TICK)):
            sim.vt += 1. / HZ
            self.cb({'time': sim.vt, 'dist': sim._dist()})
        return eventtime + TICK

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.stop()

    def stop(self):
        if self.timer is not None:
            self.reactor.unregister_timer(self.timer)
            self.timer = None


class BeaconSim:
    def __init__(self, config):
        self.printer = config.get_printer()
        self.gcode = g = self.printer.lookup_object('gcode')
        self.name = config.get_name()
        config.getfloat('contact_max_hotend_temperature', 180.)
        self.probe = probe.PrinterProbe(config)
        self.printer.add_object('probe', self.probe)
        self.growth, self.latency, self.log = 0., 3, []
        self.surface, self.touches, self.zero = None, 0, 0.
        self.offset = (config.getfloat('x_offset', 0.), config.getfloat('y_offset', 0.))
        self.status = {'last_z_result': 0., 'last_poke_result': None, 'model': None, 'last_offset_result': None}
        self.soak = {'um': 0., 'tau': 600., 'drift': 0., 'noise': .0002, 'bad': 0, 'speed': 1200., 't0': 0.}
        self.vt, self.streams = 1000., 0
        self.rnd = random.Random(1)
        self.saved_model = config.has_section('beacon model default')
        g.register_command('PROBE', None)
        g.register_command('PROBE', self.cmd_PROBE)
        for n in ('AUTO_CALIBRATE', 'POKE', 'OFFSET_COMPARE'):
            g.register_command('BEACON_' + n, getattr(self, 'cmd_' + n))
        for n in ('TOUCH', 'USED', 'ORIGIN', 'SAVED', 'SCV', 'SURFACE', 'COMP', 'TZC', 'SOAK', 'SOAKED'):
            g.register_command('SIM_' + n, getattr(self, 'cmd_' + n))
        for section, cmd in (('z_tilt', 'Z_TILT_ADJUST'), ('bed_mesh', 'BED_MESH_CALIBRATE')):
            if config.has_section(section):
                self.printer.load_object(config.getsection(section), section)
                self._watch(cmd)
        self.printer.register_event_handler('klippy:ready', self._ready)

    @property
    def model(self):
        return self.status['model'] or ('default' if self.saved_model else None)

    def streaming_session(self, callback, completion_callback=None, latency=None):
        return Stream(self, callback)

    def _dist(self):
        k = self.soak
        if k['bad']:
            return None
        t = self.vt - k['t0']
        return (2. - k['um'] / 1000. * (1. - math.exp(-t / k['tau'])) - k['drift'] * 1e-6 * t
                + self.rnd.gauss(0., k['noise']))

    def cmd_SOAK(self, gcmd):
        k = self.soak
        k.update(um=gcmd.get_float('UM', 0.), tau=gcmd.get_float('TAU', 600.), drift=gcmd.get_float('DRIFT', 0.),
                 noise=gcmd.get_float('NOISE', .0002), bad=gcmd.get_int('BAD', 0), speed=gcmd.get_float('SPEED', 1200.),
                 t0=self.vt)

    def cmd_SOAKED(self, gcmd):
        n, self.streams = self.streams, 0
        if gcmd.get('COUNT', None) is not None:
            self._same('streams', n, gcmd.get_int('COUNT'))
        took = self.printer.lookup_object('raven_heat_soak').get_status(0.)['last_soak_time'] if n else 0.
        if not gcmd.get_float('MIN', took) <= took <= gcmd.get_float('MAX', took):
            raise Exception("SIM: the soak streamed %.0f s, expected %s..%s" % (took, gcmd.get('MIN', '-'), gcmd.get('MAX', '-')))
        self.gcode.respond_info("SIM: the soak streamed %.0f s" % took)

    def _ready(self):
        self.toolhead = self.printer.lookup_object('toolhead')
        restart = self.gcode.request_restart
        self.gcode.request_restart = lambda result: None if result == 'restart' else restart(result)

    def _scv(self):
        return self.toolhead.get_status(self.printer.get_reactor().monotonic())['square_corner_velocity']

    def _right_tool(self, what):
        dc = self.printer.lookup_object('dual_carriage', None)
        if dc is not None and (dc.get_status()['carriage_0'] != 'PRIMARY' or self.toolhead.get_extruder().get_name() != 'extruder'):
            raise Exception("SIM: %s with the wrong tool" % what)

    def _watch(self, cmd):
        orig = self.gcode.register_command(cmd, None)

        def run(gcmd):
            self._right_tool(cmd)
            how = gcmd.get('PROBE_METHOD', 'proximity')
            self.log.append('%s:%s:%s' % (cmd, how, gcmd.get('SAMPLES', '-') if how == 'contact' else '%g' % self._scv()))
            orig(gcmd)
        self.gcode.register_command(cmd, run)

    def _touched(self):
        return self.growth * (self.toolhead.get_extruder().get_heater().target_temp - 150.) / 100.

    def _bed(self, x, y):
        tx, ty = self.surface[:2]
        return tx * x + ty * y

    def _rough(self, x, y):
        r = self.surface[4]
        return r * .5 * (1 + math.sin(x * 7.3 + math.cos(y * 5.1) * 3)) * (1 if math.sin(x * 2.1 + y * 3.7) > 0 else .2)

    def _scan(self, x, y):
        err = self.surface[2]
        return self._bed(x, y) - err * math.cos(2 * math.pi * x / 60) * math.cos(2 * math.pi * y / 60)

    def cmd_SURFACE(self, gcmd):
        self.surface = (gcmd.get_float('TILT_X', 0.), gcmd.get_float('TILT_Y', 0.), gcmd.get_float('ERR', 0.),
                        gcmd.get_int('DIRTY_EVERY', 0), gcmd.get_float('ROUGH', 0.))
        self.touches, self.zero = 0, 0.

    def cmd_PROBE(self, gcmd):
        self._right_tool('PROBE')
        if self.surface is not None:
            x, y, z = self.toolhead.get_position()[:3]
            if gcmd.get('PROBE_METHOD', 'proximity') == 'contact':
                v = self._bed(x, y) + self._rough(x, y) - self.zero + self._touched()
                self.touches += 1
                dirty = self.surface[3]
                if dirty and gcmd.get_int('SAMPLES', 1) == 1 and self.touches % dirty == 0:
                    v += 0.2
            else:
                v = self._scan(x + self.offset[0], y + self.offset[1]) - self.zero
            self.status['last_z_result'] = v
            self.toolhead.manual_move([None, None, max(z, v + 2.)], 5.)
            return
        if gcmd.get('PROBE_METHOD', 'proximity') != 'contact':
            self.probe.cmd_helper.cmd_PROBE(gcmd)
            self.status['last_z_result'] = self.probe.cmd_helper.last_probe_position[2]
            return
        self.status['last_z_result'] = z = self._touched()
        self.toolhead.manual_move([None, None, z + 2.], 5.)

    def cmd_AUTO_CALIBRATE(self, gcmd):
        self._right_tool('BEACON_AUTO_CALIBRATE')
        pos = self.toolhead.get_position()
        if self.surface is not None:
            self.zero = self._bed(pos[0], pos[1]) + self._rough(pos[0], pos[1])
        pos[2] = 2.
        self.toolhead.set_position(pos, homing_axes='z')
        self.log.append('touch')
        if not gcmd.get_int('SKIP_MODEL_CREATION', 0):
            off = self.probe.get_offsets()
            self.toolhead.manual_move([pos[0] - off[0], pos[1] - off[1], 5.], 50.)
            self.status['model'] = 'default'
            self.printer.lookup_object('configfile').set('beacon model default', 'model_offset', '0.00000')

    def cmd_POKE(self, gcmd):
        self._right_tool('BEACON_POKE')
        self.toolhead.manual_move([None, None, gcmd.get_float('TOP', 5.)], 50.)
        self.status['last_poke_result'] = {'latency': self.latency, 'error': 0}

    def cmd_OFFSET_COMPARE(self, gcmd):
        self._right_tool('BEACON_OFFSET_COMPARE')
        x, y = self.toolhead.get_position()[:2]
        d = self._bed(x, y) - self._scan(x, y) if self.surface is not None else 0.
        self.status['last_offset_result'] = {'position': (x, y, 0.), 'delta': d}

    def cmd_COMP(self, gcmd):
        st = self.printer.lookup_object('raven_scan_comp').get_status(0.)
        mesh = self.printer.lookup_object('bed_mesh').get_mesh()
        p = mesh.get_mesh_params() if mesh is not None else {}
        self._same('mesh kind', p.get('raven_mesh_kind'), gcmd.get('KIND', None))
        if gcmd.get('USED', None) is not None:
            self._same('compensation used', p.get('raven_compensation'), gcmd.get('USED'))
        if gcmd.get('MADE', None) is not None:
            self._same('made', st['last_made'], gcmd.get('MADE'))
        if gcmd.get('COUNT', None) is not None:
            self._same('compensation meshes', len(st['profiles']), gcmd.get_int('COUNT'))
        if gcmd.get('MATCH', None) is not None:
            prof = self.printer.lookup_object('bed_mesh').pmgr.get_profiles()[st['last_made']]
            mp, pts = prof['mesh_params'], prof['points']
            nx, ny = len(pts[0]), len(pts)
            worst = 0.
            for j in range(ny):
                for i in range(nx):
                    x = mp['min_x'] + i * (mp['max_x'] - mp['min_x']) / (nx - 1)
                    y = mp['min_y'] + j * (mp['max_y'] - mp['min_y']) / (ny - 1)
                    worst = max(worst, abs(pts[j][i] - (self._bed(x, y) - self._scan(x, y))))
            if worst > gcmd.get_float('MATCH'):
                raise Exception("SIM: compensation mesh off by %.4f mm (%d x %d)" % (worst, nx, ny))

    def cmd_TZC(self, gcmd):
        st = self.printer.lookup_object('raven_true_zero').get_status(0.)
        c = st['correction']
        if not gcmd.get_float('MIN', c) <= c <= gcmd.get_float('MAX', c):
            raise Exception("SIM: true zero correction %.4f, expected %s..%s" % (c, gcmd.get('MIN', '-'), gcmd.get('MAX', '-')))
        if gcmd.get('TOUCHES', None) is not None:
            self._same('touches', st['touches'], gcmd.get_int('TOUCHES'))
        if gcmd.get('THROWN', None) is not None:
            self._same('thrown away', st['thrown_away'], gcmd.get_int('THROWN'))
        if gcmd.get('REST', None) is not None:
            z = self.printer.lookup_object('gcode_move').get_status()['homing_origin'].z
            if abs(z - c - gcmd.get_float('REST')) > .00005:
                raise Exception("SIM: Z offset without the correction is %.5f, expected %s" % (z - c, gcmd.get('REST')))

    def cmd_TOUCH(self, gcmd):
        self.growth = gcmd.get_float('GROWTH', self.growth)
        self.latency = gcmd.get_int('LATENCY', self.latency)

    def _same(self, what, now, want):
        if now != want:
            raise Exception("SIM: %s is %s, expected %s" % (what, now, want))

    def cmd_USED(self, gcmd):
        log, self.log = self.log, []
        self._same('probing', '|'.join(log), gcmd.get('LOG'))

    def cmd_ORIGIN(self, gcmd):
        z = self.printer.lookup_object('gcode_move').get_status()['homing_origin'].z
        self._same('Z offset', '%.4f' % z, '%.4f' % gcmd.get_float('Z'))

    def cmd_SCV(self, gcmd):
        self._same('corner speed', self._scv(), gcmd.get_float('V'))

    def cmd_SAVED(self, gcmd):
        text = open(self.printer.get_start_args()['config_file']).read()
        if gcmd.get('TEXT') not in text.split('SAVE_CONFIG ------', 1)[-1]:
            raise Exception("SIM: not saved: %s\n%s" % (gcmd.get('TEXT'), text[-600:]))

    def get_status(self, eventtime):
        return dict(self.status)


def load_config(config):
    return BeaconSim(config)


def load_config_prefix(config):
    config.getfloat('model_offset', 0.)
    return object()
