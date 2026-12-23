# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""
Offline check for the RavenOS macros (T6 step 4): runs them the way Klipper does, without a printer.

- Config files are read with the same parser settings as Klipper (configparser, strict=False, ';' '#' inline comments).
- Templates render with Klipper's Jinja environment ('{%' '%}' '{' '}', no extensions), the macro's own variables at
  the top level, `printer`, `params`, `rawparams` and the action_* functions.
- Extended commands are split shell-style like Klipper (shlex, '#;' comments).
- A small printer model applies the commands and raises Klipper's errors: unknown command, move before homing, move
  out of range, extrude below min temp, extrude-only move too long, too much extrusion for the move, recursive macro.

IDEX (T8): with [dual_carriage] in the settings the model has two X carriages (PRIMARY / COPY / MIRROR / INACTIVE
as mainline's idex_modes), each with its own range, a collision check (safe_distance), extruder + extruder1,
ACTIVATE_EXTRUDER, G-code offsets (SET_GCODE_OFFSET, saved and restored with the G-code state like Klipper) and
save_variables.

This is a model, not Klipper: the real parse check is Klipper's batch mode on the Pi (T6 step 6).
"""
import ast
import configparser
import copy
import math
import re
import shlex

import jinja2


class KlipperError(Exception):
    pass


def read_cfg(texts):
    """Sections from Klipper config texts, in order; a repeated section merges (later options win), like Klipper."""
    out = {}
    for text in texts:
        p = configparser.RawConfigParser(strict=False, inline_comment_prefixes=(';', '#'))
        p.optionxform = str
        # Klipper (configfile.append_fileconfig) cuts every line at its first '#', even inside quotes or a macro
        p.read_string('\n'.join(line.split('#', 1)[0] for line in text.split('\n')))
        for sec in p.sections():
            out.setdefault(sec, {}).update({k.lower(): v for k, v in p.items(sec)})
    return out


CLASSIC = re.compile(r'^[A-Z][0-9]+(\.[0-9]+)?$')


def parse_line(line):
    line = line.strip()
    if not line or line.startswith(('#', ';')):
        return None
    cmd, _, raw = line.partition(' ')
    cmd = cmd.upper()
    if CLASSIC.match(cmd):
        params = {}
        for tok in raw.split():
            if tok.startswith((';', '#')):
                break
            if re.search(r'\d[eE][-+]?\d', tok[1:]):
                # Klipper splits classic G-code at every letter: "Z-1.7e-18" is Z-1.7 plus E-18 (a cold retract
                # error on the 500, 2026-12-08). Computed coordinates must be rounded.
                raise KlipperError('scientific notation in %s %s: Klipper reads its "e" as an E move' % (cmd, tok))
            params[tok[0].upper()] = tok[1:]
        return cmd, params, raw
    s = shlex.shlex(raw, posix=True)
    s.whitespace_split = True
    s.commenters = '#;'
    params = {}
    for tok in s:
        if '=' not in tok:
            raise KlipperError("Malformed command '%s'" % line)
        k, v = tok.split('=', 1)
        params[k.upper()] = v
    return cmd, params, raw


class Printer:
    def __init__(self, macro_texts, settings, limits, extra_status=None):
        """
        settings: what Klipper reports as configfile.settings (section → parsed options).
        limits: {'min': (x, y, z), 'max': (x, y, z)}.
        """
        self.settings = settings
        self.env = jinja2.Environment('{%', '%}', '{', '}')
        self.macros = {}
        self.homing_override = None
        self.delayed = []
        self.timers = {}  # [delayed_gcode] id → seconds until it runs (0 = not pending)
        self.timer_tpl = {}
        self.renamed = {}
        for name, opts in read_cfg(macro_texts).items():
            if name.startswith('gcode_macro '):
                mname = name.split(' ', 1)[1].upper()
                # Klipper splits a command at a digit (RAVEN_VAOC_T1_X runs as "RAVEN_VAOC_T1" → Unknown command):
                # digits only at the very end (T1, M600, Z_PROBE_TEST_T0: Klipper joins the letters and the last number;
                # found on the 500, 2026-12-08)
                if re.search(r'\d', mname) and not re.fullmatch(r'[A-Z_]*[A-Z]\d+', mname):
                    raise KlipperError('macro name %s has a digit inside: Klipper can\'t call it' % mname)
                variables = {k[len('variable_'):]: ast.literal_eval(v) for k, v in opts.items() if k.startswith('variable_')}
                self.macros[mname] = {'tpl': self.env.from_string(opts['gcode']), 'vars': variables,
                                      'name': name.split(' ', 1)[1]}
                if mname == 'RAVENOS':
                    settings['gcode_macro ravenos'] = {k: v for k, v in opts.items() if k.startswith('variable_')}
                if 'rename_existing' in opts:
                    self.renamed[opts['rename_existing'].upper()] = mname
            elif name == 'homing_override':
                self.homing_override = self.env.from_string(opts['gcode'])
            elif name.startswith('delayed_gcode '):
                self.timers[name.split(' ', 1)[1].upper()] = 0.0
                self.timer_tpl[name.split(' ', 1)[1].upper()] = self.env.from_string(opts['gcode'])
                if float(opts.get('initial_duration', 0)) > 0:
                    self.delayed.append(self.env.from_string(opts['gcode']))
            else:
                raise KlipperError('macro files may only hold gcode_macro / homing_override here, found [%s]' % name)
        self.lo = dict(zip('xyz', limits['min']))
        self.hi = dict(zip('xyz', limits['max']))
        self.pos = {'x': 0.0, 'y': 0.0, 'z': 0.0, 'e': 0.0}
        self.homed = ''
        self.abs_xyz = True
        self.abs_e = True
        self.max_accel = 3000.0
        self.scv = 5.0
        self.cruise = 0.5
        self.stats_info = {}
        self.idle_timeout = settings.get('idle_timeout', {}).get('timeout', 600)
        self.heaters = {'extruder': {'target': 0.0, 'temperature': 25.0}, 'heater_bed': {'target': 0.0, 'temperature': 25.0}}
        if 'extruder1' in settings:
            self.heaters['extruder1'] = {'target': 0.0, 'temperature': 25.0}
        # chamber heater (heater_generic, by its short name) and temperature sensors (by their full name)
        self.generic = {n.split(' ', 1)[1]: {'target': 0.0, 'temperature': 25.0} for n in settings if n.startswith('heater_generic ')}
        self.sensors = {n: {'temperature': 25.0} for n in settings if n.startswith('temperature_sensor ')}
        self.extruder = self.heaters['extruder']
        self.bed = self.heaters['heater_bed']
        self.active_ex = 'extruder'
        self.pa = {n: {'pressure_advance': 0.0, 'smooth_time': 0.04} for n in self.heaters if n != 'heater_bed'}
        self.origin = {'x': 0.0, 'y': 0.0, 'z': 0.0}
        self.speed_factor = 100
        self.shaper = None
        self.skew = None
        self.synced = {}
        self.print_duration = 0.0
        self.idex = 'dual_carriage' in settings
        if self.idex:
            sx, dc = settings['stepper_x'], settings['dual_carriage']
            self.carr = [{'mode': 'PRIMARY', 'x': 0.0, 'lo': sx['position_min'], 'hi': sx['position_max'],
                          'home': sx.get('position_endstop', sx['position_min'])},
                         {'mode': 'INACTIVE', 'x': 0.0, 'lo': dc['position_min'], 'hi': dc['position_max'],
                          'home': dc.get('position_endstop', dc['position_max'])}]
            self.lo['x'], self.hi['x'] = self.carr[0]['lo'], self.carr[0]['hi']
            self.safe = dc.get('safe_distance', 50.0)
            self.crashes = []
        self.print_state = 'standby'
        self.paused = False
        self.states = {}
        self.mesh = None
        self.mesh_area = None
        self.mesh_height = 0.0
        self.bed_at = None  # f(x, y) = the bed's height; a test sets it, else flat
        self.measured = []  # (x, y) of the probe or nozzle for every PROBE
        self.mesh_profiles = {}
        self.fans = {}
        self.extra = extra_status or {}
        self.extra.setdefault('raven_probe', {'z_offset': 0.0})
        # raven_scan_comp.py: saved scan compensation meshes {name: bed °C}; a calibrated printer has one (Q260)
        self.comp_profiles = {'compensation_bed_60C': 60.0}
        self.comp = []  # what it did: ('made', name) / ('applied', mesh, used)
        self.saved = 0  # SAVE_CONFIG runs
        self.soak_on = self._soak_default()
        self.soaked = []  # seconds of each heat soak that ran
        self.adaptive = []  # parameters of each adaptive heat soak that ran
        self.log = []
        self.messages = []
        self.active = set()
        self.in_homing = False
        self.levelled = set()
        if 'raven_nozzle_probe' in settings:
            np = settings['raven_nozzle_probe']
            self.extra.setdefault('raven_nozzle_probe', {
                'last_z_result': 0.0, 'last_error': '', 'last_query': False, 'x_offset': np.get('x_offset', 0.0),
                'y_offset': np.get('y_offset', 0.0), 'z_offset': np.get('z_offset', -7.0), 'max_extra_depth': 3.0})

    # ---- status as Klipper's `printer` object shows it
    def status(self):
        ex = self.settings.get('extruder', {})
        st = {
            # config = every section in the files, saved Beacon models included
            # as Klipper: a section without any option of its own ([skew_correction]) is in config, not in settings
            'configfile': {'settings': {k: v for k, v in self.settings.items() if k != 'skew_correction'}, 'config': self.settings},
            'toolhead': {
                'homed_axes': self.homed,
                'axis_minimum': dict(self.lo),
                'axis_maximum': dict(self.hi),
                'position': dict(self.pos),
                'max_accel': self.max_accel,
                'square_corner_velocity': self.scv,
                'minimum_cruise_ratio': self.cruise,
                'extruder': self.active_ex,
            },
            # as Klipper: printer.gcode holds only the command list (user macros may read keys it hasn't)
            'gcode': {'commands': {}},
            'gcode_move': {
                'gcode_position': {a: self.pos[a] - self.origin.get(a, 0.0) for a in 'xyze'},
                'homing_origin': dict(self.origin, e=0.0),
                'absolute_coordinates': self.abs_xyz,
                'absolute_extrude': self.abs_e,
            },
            'heater_bed': dict(self.bed),
            'print_stats': {'state': self.print_state, 'print_duration': self.print_duration, 'info': {'current_layer': None}},
            'pause_resume': {'is_paused': self.paused},
            'output_pin heat_soak': {'value': 1.0 if self.soak_on else 0.0},
        }
        for n in self.heaters:
            if n != 'heater_bed':
                st[n] = dict(self.heaters[n], **self.pa[n])
                st[n]['can_extrude'] = self.heaters[n]['temperature'] >= self.settings[n].get('min_extrude_temp', 170)
        for n, g in self.generic.items():
            st['heater_generic ' + n] = dict(g)
        for n, v in self.sensors.items():
            st[n] = dict(v)
        if self.idex:
            st['dual_carriage'] = {'carriage_0': self.carr[0]['mode'], 'carriage_1': self.carr[1]['mode']}
        for name in self.settings:
            if name.startswith('fan_generic '):
                st[name] = {'speed': self.fans.get(name.split(' ', 1)[1], 0.0)}
        if 'save_variables' in self.settings:
            st['save_variables'] = {'variables': dict(self.extra.get('svv', {}))}
        if 'bed_mesh' in self.settings:
            area = self.mesh_area if self.mesh else ((0.0, 0.0), (0.0, 0.0))
            st['bed_mesh'] = {'profiles': self.mesh_profiles, 'profile_name': self.mesh or '', 'mesh_min': area[0], 'mesh_max': area[1]}
            st['raven_mesh'] = {'height': self.mesh_height}
        beacon_area = ((40.0, 40.0), (270.0, 270.0)) if 'beacon' in self.settings and 'bed_mesh' in self.settings else None
        st['raven_scan_comp'] = {'area': beacon_area, 'profiles': dict(self.comp_profiles), 'offset': {},
                                 'last_made': next((c[1] for c in reversed(self.comp) if c[0] == 'made'), '')}
        for name, m in self.macros.items():
            st['gcode_macro ' + m['name']] = m['vars']
        for sec in ('z_tilt', 'quad_gantry_level'):
            if sec in self.settings:
                st[sec] = {'applied': sec in self.levelled}
        # LED objects are looked up by their exact (case-sensitive) name, as in Klipper: printer["neopixel VAOC_LED"]
        for sec in self.settings:
            if sec.split(' ')[0] in ('neopixel', 'dotstar', 'led') and ' ' in sec:
                st.setdefault(sec, {'color_data': [list(getattr(self, 'leds', {}).get(sec.split(' ', 1)[1], (0, 0, 0))) + [0]]})
        st.update({k: v for k, v in self.extra.items() if k != 'svv'})
        return st

    def fire(self, tid):
        """A pending [delayed_gcode] runs now (its time is up)."""
        tid = tid.upper()
        assert self.timers.get(tid, 0) > 0, '%s is not pending' % tid
        self.timers[tid] = 0.0
        self.run(self.render(self.timer_tpl[tid], {}, {}, ''))

    def startup(self):
        """Klipper is ready: [delayed_gcode] sections with an initial_duration run (timers without one only run when started)."""
        for tpl in self.delayed:
            self.run(self.render(tpl, {}, {}, ''))
        self.log.clear()

    # ---- running G-code
    def run(self, script):
        for line in script.split('\n'):
            self.cmd(line)

    def render(self, tpl, own_vars, params, raw):
        def raise_error(msg):
            raise KlipperError(msg)

        def respond(msg):
            self.messages.append(msg)
            return ''

        ctx = dict(own_vars)
        ctx.update({
            'printer': self.status(),
            'action_raise_error': raise_error,
            'action_respond_info': respond,
            'action_emergency_stop': lambda msg: raise_error('SHUTDOWN: ' + msg),
            'action_call_remote_method': lambda *a, **k: '',
            'params': params,
            'rawparams': raw,
        })
        return tpl.render(ctx)

    def cmd(self, line):
        p = parse_line(line)
        if p is None:
            return
        cmd, params, raw = p
        if cmd in self.macros:
            if cmd in self.active:
                raise KlipperError('Macro %s called recursively' % cmd)
            self.active.add(cmd)
            try:
                self.run(self.render(self.macros[cmd]['tpl'], self.macros[cmd]['vars'], params, raw))
            finally:
                self.active.discard(cmd)
            return
        if cmd == 'G28' and self.homing_override and not self.in_homing:
            self.in_homing = True
            try:
                self.run(self.render(self.homing_override, {}, params, raw))
            finally:
                self.in_homing = False
            return
        # Klipper's own command under its renamed name (rename_existing) is logged under its real name
        self.log.append(self.renamed[cmd] + line.strip()[len(cmd):] if cmd in self.renamed else line.strip())
        fn = getattr(self, 'do_' + cmd, None)
        if fn is None:
            raise KlipperError("Unknown command:\"%s\"" % cmd)
        fn(params)

    # ---- primitive commands
    def do_G90(self, p): self.abs_xyz = True
    def do_G91(self, p): self.abs_xyz = False
    def do_M82(self, p): self.abs_e = True
    def do_M83(self, p): self.abs_e = False
    def do_G21(self, p): pass
    def do_M118(self, p): pass
    def do_G4(self, p): pass
    def do_M400(self, p): pass
    def do_RESPOND(self, p): self.messages.append(p.get('MSG', ''))
    # raven_respond.py: one console entry, '|' = new line inside it
    def do_RAVEN_RESPOND(self, p): self.messages.append('\n'.join(l.strip() for l in p.get('MSG', '').split('|') if l.strip()))
    # raven_heat_soak.py: the switch and the wait (the real module runs in tools/dock-probe-check)
    def do_RAVEN_HEAT_SOAK(self, p):
        if self.soak_on:
            self.soaked.append(float(p['TIME']))

    def do_RAVEN_HEAT_SOAK_RESET(self, p):
        self.soak_on = self._soak_default()

    def _soak_default(self):
        v = self.macros.get('RAVENOS', {'vars': {}})['vars']
        adaptive = 'beacon' in self.settings and str(v.get('beacon_adaptive_heat_soak', False)).lower() == 'true'
        return float(v.get('bed_heat_soak_time', 0)) > 0 or adaptive

    def do_BEACON_WAIT_FOR_PRINTER_HEAT_SOAK(self, p):
        if 'beacon' not in self.settings:
            raise KlipperError("The adaptive heat soak needs a Beacon")
        if self.soak_on:
            self.adaptive.append(dict(p))

    def do_SET_PIN(self, p):
        if p['PIN'] == 'heat_soak':
            self.soak_on = float(p['VALUE']) >= 0.5
        elif 'output_pin ' + p['PIN'] in self.settings:  # e.g. a plain on/off toolhead LED (Q274)
            self.pins = dict(getattr(self, 'pins', {}), **{p['PIN']: float(p['VALUE'])})
        else:
            raise KlipperError("The value '%s' is not valid for PIN" % p['PIN'])

    def do_SET_PRINT_STATS_INFO(self, p): self.stats_info.update({k: int(v) for k, v in p.items()})
    def do_CLEAR_PAUSE(self, p): self.paused = False
    def do_BED_MESH_CLEAR(self, p): self.mesh = None
    def do_SET_IDLE_TIMEOUT(self, p): self.idle_timeout = float(p['TIMEOUT'])
    def base_m84(self, p): self.homed = ''

    def do_FORCE_MOVE(self, p):
        if not self.settings.get('force_move', {}).get('enable_force_move'):
            raise KlipperError('Unknown command:"FORCE_MOVE"')
        if p['STEPPER'] not in self.settings:
            raise KlipperError('Unknown stepper %s' % p['STEPPER'])
    def do_TURN_OFF_HEATERS(self, p):
        for h in self.heaters.values():
            h['target'] = 0.0
        for h in self.generic.values():
            h['target'] = 0.0

    def do_SET_VELOCITY_LIMIT(self, p):
        if 'ACCEL' in p:
            self.max_accel = float(p['ACCEL'])
        self.scv = float(p.get('SQUARE_CORNER_VELOCITY', self.scv))
        self.cruise = float(p.get('MINIMUM_CRUISE_RATIO', self.cruise))

    def need_homed(self, axes='xyz'):
        for a in axes:
            if a not in self.homed:
                raise KlipperError('Must home axis first')

    def do_G28(self, p):
        axes = [a.lower() for a in 'XYZ' if a in p] or ['x', 'y', 'z']
        for a in axes:
            if a == 'z' and not ('x' in self.homed and 'y' in self.homed):
                # A probe as Z endstop needs X/Y known to be over the bed; Klipper itself doesn't check this,
                # but a Z home anywhere else is a crash on a real printer.
                raise KlipperError('model: G28 Z before X/Y are homed')
            if a == 'z':
                self.need_probe_tool('G28 Z')
            self.pos[a] = 0.0 if a == 'z' else self.lo[a]
            if a == 'x' and self.idex:
                for c in self.carr:
                    c['x'] = c['home']
                self.carr[0]['mode'], self.carr[1]['mode'] = 'PRIMARY', 'INACTIVE'
                self.lo['x'], self.hi['x'] = self.carr[0]['lo'], self.carr[0]['hi']
                self.pos['x'] = self.carr[0]['x']
            if a not in self.homed:
                self.homed = ''.join(c for c in 'xyz' if c in self.homed + a)

    # raven_sensorless.py (the real module runs in tools/dock-probe-check)
    def do_RAVEN_SENSORLESS_HOME(self, p):
        float(p['CURRENT']), float(p['ACCEL'])
        self.do_G28({p['AXIS']: ''})

    # raven_sensorless.py: machine coordinates, past mesh, skew and offsets
    def do_RAVEN_HOMING_MOVE(self, p):
        origin, absolute = self.origin, self.abs_xyz
        self.origin, self.abs_xyz = {'x': 0.0, 'y': 0.0, 'z': 0.0}, True
        try:
            self.do_G1({a: p[a] for a in 'XYZ' if a in p}, raw=True)
        finally:
            self.origin, self.abs_xyz = origin, absolute

    def do_SET_KINEMATIC_POSITION(self, p):
        for a in 'xyz':
            if a.upper() in p:
                self.pos[a] = float(p[a.upper()])
                if a == 'x' and self.idex:
                    self.carr[self.primary()]['x'] = self.pos['x']
        set_h = p.get('SET_HOMED', 'xyz').lower()
        clear = p.get('CLEAR_HOMED', p.get('CLEAR', '')).lower()
        h = set(self.homed) | {a for a in 'xyz' if a in set_h}
        h -= {a for a in 'xyz' if a in clear}
        self.homed = ''.join(a for a in 'xyz' if a in h)

    def do_G1(self, p, raw=False):
        new = dict(self.pos)
        for a in 'xyz':
            if a.upper() in p:
                v = float(p[a.upper()])
                new[a] = v + self.origin[a] if self.abs_xyz else self.pos[a] + v
        de = 0.0
        if 'E' in p:
            v = float(p['E'])
            de = v - self.pos['e'] if self.abs_e else v
            new['e'] = self.pos['e'] + de
        moved = [a for a in 'xyz' if abs(new[a] - self.pos[a]) > 1e-9]
        # a bed mesh moves Z with every X/Y move, skew correction X with Y and Z: those must be homed too
        if not raw and self.homed != 'xyz' and moved:
            if self.mesh and 'z' not in self.homed or self.skew and 'x' not in self.homed:
                raise KlipperError('Must home axis first (through the mesh or skew correction)')
        for a in moved:
            if a not in self.homed:
                raise KlipperError('Must home axis first: %s' % a)
            if new[a] < self.lo[a] - 1e-6 or new[a] > self.hi[a] + 1e-6:
                raise KlipperError('Move out of range: %s=%.3f' % (a, new[a]))
        if de:
            ex = self.settings[self.active_ex]
            if self.heaters[self.active_ex]['temperature'] < ex.get('min_extrude_temp', 170):
                raise KlipperError('Extrude below minimum temp')
            xy = math.hypot(new['x'] - self.pos['x'], new['y'] - self.pos['y'])
            dist = math.sqrt(xy ** 2 + (new['z'] - self.pos['z']) ** 2)
            if xy == 0 or de < 0:
                if abs(de) > ex.get('max_extrude_only_distance', 50.0):
                    raise KlipperError('Extrude only move too long (%.3fmm)' % de)
            else:
                nozzle = ex['nozzle_diameter']
                area = math.pi * (ex['filament_diameter'] / 2) ** 2
                ratio = de / dist
                max_ratio = ex.get('max_extrude_cross_section', 4 * nozzle ** 2) / area
                if ratio > max_ratio and de > nozzle * max_ratio:
                    raise KlipperError('Move exceeds maximum extrusion (%.3fmm^2)' % (ratio * area))
        if self.idex and 'x' in moved:
            self.move_carriages(new['x'] - self.pos['x'])
        self.pos = new

    # ---- IDEX
    def primary(self):
        return next(i for i, c in enumerate(self.carr) if c['mode'] == 'PRIMARY')

    def move_carriages(self, dx):
        moves = {}
        for i, c in enumerate(self.carr):
            if c['mode'] in ('PRIMARY', 'COPY'):
                moves[i] = c['x'] + dx
            elif c['mode'] == 'MIRROR':
                moves[i] = c['x'] - dx
        for i, x in moves.items():
            c = self.carr[i]
            if x < c['lo'] - 1e-6 or x > c['hi'] + 1e-6:
                raise KlipperError('Move out of range: carriage %d x=%.3f' % (i, x))
        for i, x in moves.items():
            self.carr[i]['x'] = x
        gap = self.carr[1]['x'] - self.carr[0]['x']
        if gap < self.safe - 1e-6:
            self.crashes.append(gap)
            raise KlipperError('model: carriages %.3f mm apart, closer than safe_distance %s' % (gap, self.safe))

    def do_SET_DUAL_CARRIAGE(self, p):
        if not self.idex:
            raise KlipperError('Unknown command:"SET_DUAL_CARRIAGE"')
        n = int(p['CARRIAGE'])
        mode = p.get('MODE', 'PRIMARY').upper()
        prim = self.primary()
        self.carr[prim]['x'] = self.pos['x']
        if mode == 'PRIMARY':
            for i, c in enumerate(self.carr):
                if i != n and c['mode'] != 'INACTIVE':
                    c['mode'] = 'INACTIVE'
            self.carr[n]['mode'] = 'PRIMARY'
            self.pos['x'] = self.carr[n]['x']
            self.lo['x'], self.hi['x'] = self.carr[n]['lo'], self.carr[n]['hi']
        elif mode in ('COPY', 'MIRROR'):
            if prim == n:
                raise KlipperError('Must activate another carriage as PRIMARY first')
            if 'x' not in self.homed:
                raise KlipperError('Axis X must be homed prior to enabling mode=%s' % mode)
            self.carr[n]['mode'] = mode
        elif mode == 'INACTIVE':
            if prim == n:
                raise KlipperError('Cannot deactivate the only active carriage for axis X')
            self.carr[n]['mode'] = 'INACTIVE'
        else:
            raise KlipperError('Invalid mode=%s specified' % mode)

    def do_ACTIVATE_EXTRUDER(self, p):
        if p['EXTRUDER'] not in self.heaters:
            raise KlipperError("'%s' is not a valid extruder." % p['EXTRUDER'])
        self.active_ex = p['EXTRUDER']

    def do_SYNC_EXTRUDER_MOTION(self, p):
        for k in ('EXTRUDER', 'MOTION_QUEUE'):
            if p[k] not in self.heaters:
                raise KlipperError("'%s' is not a valid extruder." % p[k])
        self.synced[p['EXTRUDER']] = p['MOTION_QUEUE']

    def do_SET_GCODE_OFFSET(self, p):
        delta = {}
        for a in 'xyz':
            A = a.upper()
            if A in p:
                delta[a] = float(p[A]) - self.origin[a]
            elif A + '_ADJUST' in p:
                delta[a] = float(p[A + '_ADJUST'])
        for a, d in delta.items():
            self.origin[a] += d
        if int(p.get('MOVE', 0)):
            self.need_homed()
            moved = {a.upper(): self.pos[a] - self.origin[a] + d for a, d in delta.items()}
            abs_xyz = self.abs_xyz
            self.abs_xyz = True
            self.do_G1({k: str(v) for k, v in moved.items()})
            self.abs_xyz = abs_xyz

    def do_SET_INPUT_SHAPER(self, p): self.shaper = dict(p)
    def do_M220(self, p): self.speed_factor = int(float(p.get('S', 100)))

    def do_G92(self, p):
        if 'E' in p:
            self.pos['e'] = float(p['E'])

    def base_set_pressure_advance(self, p):
        ex = p.get('EXTRUDER', self.active_ex)
        if ex not in self.pa:
            raise KlipperError("Unknown extruder %s" % ex)
        if 'ADVANCE' in p:
            self.pa[ex]['pressure_advance'] = float(p['ADVANCE'])
        if 'SMOOTH_TIME' in p:
            self.pa[ex]['smooth_time'] = float(p['SMOOTH_TIME'])

    do_G0 = do_G1

    def heat(self, h, p, wait):
        h['target'] = float(p.get('S', 0))
        if wait:
            h['temperature'] = h['target']

    def base_m104(self, p):
        ex = self.active_ex if 'T' not in p else ('extruder' if p['T'] == '0' else 'extruder%s' % p['T'])
        self.heat(self.heaters[ex], p, False)

    def base_m109(self, p):
        ex = self.active_ex if 'T' not in p else ('extruder' if p['T'] == '0' else 'extruder%s' % p['T'])
        self.heat(self.heaters[ex], p, True)

    def base_set_heater(self, p):
        h = self.heaters.get(p['HEATER']) or self.generic.get(p['HEATER'])
        if h is None:
            raise KlipperError('Unknown heater %s' % p['HEATER'])
        h['target'] = float(p.get('TARGET', 0))

    def heat_source_on(self):
        """Something warms the chamber: the bed, a chamber heater or its relay."""
        return (self.bed['target'] > 0 or any(g['target'] > 0 for g in self.generic.values())
                or getattr(self, 'pins', {}).get('chamber_heater_pin', 0) > 0)

    def base_temperature_wait(self, p):
        name = p['SENSOR']
        h = (self.heaters.get(name) or self.sensors.get(name)
             or (self.generic.get(name.split(' ', 1)[1]) if name.startswith('heater_generic ') else None))
        # waiting for a warm chamber (minimum only): the chamber sensor or a cold nozzle warms with the chamber
        if h is not None and 'MAXIMUM' not in p and h.get('target', 0) <= 0:
            lo = float(p.get('MINIMUM', '-inf'))
            if h['temperature'] < lo:
                if not self.heat_source_on():
                    raise KlipperError('model: TEMPERATURE_WAIT %s >= %s never ends (nothing heats the chamber)' % (name, lo))
                h['temperature'] = lo
            return
        h = self.heaters.get(p['SENSOR'])
        if h is None:
            raise KlipperError('Unknown sensor %s' % p['SENSOR'])
        lo = float(p.get('MINIMUM', '-inf'))
        hi = float(p.get('MAXIMUM', 'inf'))
        # The heater settles at its target; Klipper waits until the reading is inside the window.
        if lo <= h['target'] <= hi:
            h['temperature'] = h['target']
        elif not lo <= h['temperature'] <= hi:
            raise KlipperError('model: TEMPERATURE_WAIT %s %s..%s never ends (target %s)' % (p['SENSOR'], lo, hi, h['target']))

    def do_M140(self, p): self.heat(self.bed, p, False)
    def do_M190(self, p): self.heat(self.bed, p, True)

    def do_M106(self, p):
        if 'fan' not in self.settings:
            raise KlipperError('Unknown command:"M106"')
        self.fans['fan'] = float(p.get('S', 255)) / 255

    def do_M107(self, p):
        if 'fan' not in self.settings:
            raise KlipperError('Unknown command:"M107"')
        self.fans['fan'] = 0.0

    def do_SET_FAN_SPEED(self, p):
        if 'fan_generic ' + p['FAN'] not in self.settings:
            raise KlipperError('Unknown fan %s' % p['FAN'])
        self.fans[p['FAN']] = float(p['SPEED'])

    def do_SAVE_VARIABLE(self, p):
        if 'save_variables' not in self.settings:
            raise KlipperError('Unknown command:"SAVE_VARIABLE"')
        svv = dict(self.extra.get('svv', {}))
        svv[p['VARIABLE'].lower()] = ast.literal_eval(p['VALUE'])
        self.extra['svv'] = svv

    def do_SET_LED(self, p):
        # configfile.settings has the section names in lower case (Klipper's access tracking), SET_LED the real name
        if not any((k + ' ' + p['LED']).lower() in (n.lower() for n in self.settings) for k in ('neopixel', 'dotstar', 'led')):
            raise KlipperError('Unknown LED %s' % p['LED'])
        if 'WHITE' in p:  # a white-only [led] (Q274)
            self.whites = dict(getattr(self, 'whites', {}), **{p['LED']: float(p['WHITE'])})
        else:
            self.leds = dict(getattr(self, 'leds', {}), **{p['LED']: tuple(float(p.get(c, 0)) for c in ('RED', 'GREEN', 'BLUE'))})

    def do_UPDATE_DELAYED_GCODE(self, p):
        tid = p['ID'].upper()
        if tid not in self.timers:
            raise KlipperError('Unknown delayed_gcode %s' % p['ID'])
        self.timers[tid] = float(p['DURATION'])

    def do_SET_GCODE_VARIABLE(self, p):
        m = self.macros.get(p['MACRO'].upper())
        if m is None or m['name'] != p['MACRO']:  # Klipper compares the name exactly, capitals included
            raise KlipperError("The value '%s' is not valid for MACRO" % p['MACRO'])
        if p['VARIABLE'] not in m['vars']:
            raise KlipperError("Unknown gcode_macro variable '%s'" % p['VARIABLE'])
        v = dict(m['vars'])
        v[p['VARIABLE']] = ast.literal_eval(p['VALUE'])
        m['vars'] = v

    def do_SAVE_GCODE_STATE(self, p):
        self.states[p.get('NAME', 'default')] = (self.abs_xyz, self.abs_e, dict(self.pos), dict(self.origin))

    def do_RESTORE_GCODE_STATE(self, p):
        name = p.get('NAME', 'default')
        if name not in self.states:
            raise KlipperError('Unknown g-code state: %s' % name)
        self.abs_xyz, self.abs_e, pos, origin = self.states[name]
        self.origin = dict(origin)
        if int(p.get('MOVE', 0)):
            self.need_homed()
            if self.idex and abs(pos['x'] - self.pos['x']) > 1e-9:
                self.move_carriages(pos['x'] - self.pos['x'])
            self.pos.update({a: pos[a] for a in 'xyz'})

    def do_BED_MESH_CALIBRATE(self, p):
        self.need_homed()
        self.with_probe_tool(lambda: None)
        self.mesh = p.get('PROFILE', 'default')
        bm = self.settings['bed_mesh']
        self.mesh_area = tuple(tuple(float(v) for v in p[k].split(',')) if k in p else tuple(bm[k.lower()]) for k in ('MESH_MIN', 'MESH_MAX'))
        self.mesh_profiles[self.mesh] = {}

    def do_SET_SKEW(self, p):
        if 'skew_correction' not in self.settings:
            raise KlipperError('Unknown command:"SET_SKEW"')
        self.skew = None

    def do_GET_CURRENT_SKEW(self, p):
        if 'skew_correction' not in self.settings:
            raise KlipperError('Unknown command:"GET_CURRENT_SKEW"')

    # raven_skew.py (its checks and printer.cfg change are tested in tools/ravenos-tests): the values it was given
    def do_RAVEN_SKEW_SAVE(self, p):
        self.skew_saved = tuple(float(p[k]) for k in ('AC', 'BD', 'AD'))

    def do_SKEW_PROFILE(self, p):
        if 'skew_correction ' + p['LOAD'] not in self.settings:
            raise KlipperError('skew_correction:  Load failed, unknown profile [%s]' % p['LOAD'])
        self.skew = p['LOAD']

    def do_PID_CALIBRATE(self, p):
        if p['HEATER'] not in self.heaters and p['HEATER'] not in self.generic:
            raise KlipperError('Unknown heater %s' % p['HEATER'])

    def do_TUNING_TOWER(self, p): float(p['START']), float(p['FACTOR'])

    def do_BED_MESH_PROFILE(self, p):
        if p.get('LOAD') not in self.mesh_profiles:
            raise KlipperError('Unknown profile [%s]' % p.get('LOAD'))
        self.mesh = p['LOAD']
        self.mesh_area = (self.settings['bed_mesh']['mesh_min'], self.settings['bed_mesh']['mesh_max'])

    # IDEX: the probe is on the default tool. Probing with the other one drives its nozzle into the bed.
    def need_probe_tool(self, what):
        if self.idex:
            dt = int(self.macros['RAVENOS']['vars']['default_toolhead'])
            if self.carr[dt]['mode'] != 'PRIMARY' or self.carr[1 - dt]['mode'] != 'INACTIVE' or self.active_ex != ('extruder1' if dt else 'extruder'):
                raise KlipperError('model: %s with the wrong tool, its nozzle goes into the bed' % what)

    # raven_probe.py (the real module runs in tools/dock-probe-check)
    def with_probe_tool(self, fn):
        if self.idex:
            self.cmd('_RAVEN_PROBE_TOOL')
        self.need_probe_tool('levelling / mesh')
        fn()
        if self.idex:
            self.cmd('_RAVEN_PROBE_TOOL BACK=1')

    def do_RAVEN_HEAT_SAFE(self, p):
        try:
            self.cmd(('%s %s' % (p['MACRO'], p.get('ARGS', ''))).strip())
        except KlipperError:
            self.cmd('TURN_OFF_HEATERS')
            raise

    def do_SAVE_CONFIG(self, p): self.saved += 1

    def do_Z_TILT_ADJUST(self, p):
        if 'z_tilt' not in self.settings:
            raise KlipperError('Unknown command:"Z_TILT_ADJUST"')
        self.need_homed()
        self.with_probe_tool(lambda: self.levelled.add('z_tilt'))

    def do_QUAD_GANTRY_LEVEL(self, p):
        if 'quad_gantry_level' not in self.settings:
            raise KlipperError('Unknown command:"QUAD_GANTRY_LEVEL"')
        self.need_homed()
        self.with_probe_tool(lambda: self.levelled.add('quad_gantry_level'))

    # ---- VAOC nozzle switch ([raven_nozzle_probe], RavenOS klippy/extras/raven_nozzle_probe.py)
    # A test sets self.nozzle_switch = {'xy': (x, y), 'z': {'extruder': h0, 'extruder1': h1},
    #   'growth': {'extruder': mm per 100 °C, ...}}: the toolhead Z where the active nozzle presses the switch at
    #   25 °C, plus its growth with the nozzle's temperature. Each probe is logged in self.switch_probes.
    def do_RAVEN_NOZZLE_PROBE(self, p):
        if 'raven_nozzle_probe' not in self.settings:
            raise KlipperError('Unknown command:"RAVEN_NOZZLE_PROBE"')
        if 'z' not in self.homed:
            raise KlipperError('Nozzle probe: home Z first')
        sw = self.nozzle_switch
        ex = self.active_ex
        xy = sw['xy'][ex] if isinstance(sw['xy'], dict) else sw['xy']  # per tool: where that nozzle is centred on it
        if abs(self.pos['x'] - xy[0]) > 0.05 or abs(self.pos['y'] - xy[1]) > 0.05:
            raise KlipperError('model: nozzle at X %.3f Y %.3f is not over the switch (%s)' % (self.pos['x'], self.pos['y'], xy))
        h = self.heaters[ex]
        trig = sw['z'][ex] + sw.get('growth', {}).get(ex, 0.0) * (max(h['temperature'], 25.0) - 25.0) / 100.0
        zo = float(self.settings['raven_nozzle_probe'].get('z_offset', -7.0))
        floor = float(p.get('FLOOR', zo))
        if floor < zo - 3.0 - 1e-9:  # the module's minval: at most MAX_EXTRA_DEPTH below z_offset
            raise KlipperError("Error on 'RAVEN_NOZZLE_PROBE': parameter 'FLOOR' must have minimum of %s" % (zo - 3.0))
        self.extra['raven_nozzle_probe']['last_error'] = ''
        err = None
        if self.pos['z'] <= floor:
            err = 'Nozzle probe: the nozzle (Z %.3f) is already at the lowest probing height (Z %.3f)' % (self.pos['z'], floor)
        elif self.pos['z'] <= trig:
            err = 'Nozzle probe: the switch is already pressed before moving'
        elif trig < floor:
            err = 'Nozzle probe: no trigger down to Z %.3f. Is the nozzle over the switch?' % floor
        if err:
            if p.get('KEEP_GOING', '0') != '1':
                raise KlipperError(err)
            # the module: back up to where it started, reason in last_error, the macro goes on
            self.extra['raven_nozzle_probe']['last_error'] = err
            self.messages.append('!! ' + err)
            return
        self.switch_probes = getattr(self, 'switch_probes', []) + [(ex, h['temperature'], dict(p))]
        self.extra['raven_nozzle_probe']['last_z_result'] = trig
        self.pos['z'] = trig + float(p.get('SAMPLE_RETRACT_DIST', 2.0))

    # ---- Beacon (contact): a flat bed at Z = bed_z (default 0). PROBE PROBE_METHOD=contact touches it and leaves the
    # nozzle there; BEACON_AUTO_CALIBRATE touches it and makes that Z 0. Logged in self.touches as
    # (command, x, y, nozzle temperature of the active tool, params).
    def _touch(self, name, p):
        if 'beacon' not in self.settings:
            raise KlipperError('Unknown command:"%s"' % name)
        if name == 'PROBE' and 'z' not in self.homed:
            raise KlipperError('Must home before probe')
        if name == 'BEACON_AUTO_CALIBRATE' and not ('x' in self.homed and 'y' in self.homed):
            raise KlipperError('Must home X and Y axes first')
        self.need_probe_tool(name)
        temp = self.heaters[self.active_ex]['temperature']
        self.touches = getattr(self, 'touches', []) + [(name, self.pos['x'], self.pos['y'], temp, dict(p))]
        # a test may set self.touch_growth: mm per 100 °C the nozzle gets longer, one value or one per touch at 200 °C and up
        g = getattr(self, 'touch_growth', 0.0)
        if isinstance(g, list):
            g = (g.pop(0) if len(g) > 1 else g[0]) if temp >= 200 else 0.0
        return getattr(self, 'bed_z', 0.0) + g * (temp - 150.0) / 100.0 if g else getattr(self, 'bed_z', 0.0)

    # self.latency: the latency of each poke, -1 = an error from the Beacon
    def do_BEACON_POKE(self, p):
        self._touch('BEACON_POKE', p)
        l = getattr(self, 'latency', [3])
        l = l.pop(0) if len(l) > 1 else l[0]
        self.extra.setdefault('beacon', {})['last_poke_result'] = {'latency': max(l, 0), 'error': 1 if l < 0 else 0}
        self.pos['z'] = float(p['TOP'])

    def do_PROBE(self, p):
        sec = next((s for s in ('beacon', 'probe', 'bltouch') if s in self.settings), None)
        contact = p.get('PROBE_METHOD') == 'contact'
        off = self.settings[sec] if sec and not contact else {}
        at = (self.pos['x'] + off.get('x_offset', 0.0), self.pos['y'] + off.get('y_offset', 0.0))
        self.measured.append(at)
        if sec == 'beacon':
            if contact and self.heaters[self.active_ex]['temperature'] >= self.settings['beacon'].get('contact_max_hotend_temperature', 180):
                raise KlipperError('Current hotend temperature exceeds maximum allowed temperature')
            z = self._touch('PROBE', p) if contact else 0.0
            z += self.bed_at(*at) if self.bed_at else 0.0
            self.extra.setdefault('beacon', {})['last_z_result'] = z
            self.pos['z'] = z if contact else 2.0
            return
        self.need_homed()
        z = self.bed_at(*at) if self.bed_at else 0.0
        self.extra['probe'] = {'last_probe_position': (at[0], at[1], z)}
        self.pos['z'] = z + self.settings[sec]['z_offset']

    # the mesh follows the bed inside its area; outside it Klipper keeps the value of the nearest edge
    def do_RAVEN_MESH_AT(self, p):
        x, y = float(p['X']), float(p['Y'])
        self.mesh_height = 0.0
        if self.mesh and self.bed_at:
            lo, hi = self.mesh_area
            self.mesh_height = self.bed_at(min(max(x, lo[0]), hi[0]), min(max(y, lo[1]), hi[1]))

    def do_BEACON_AUTO_CALIBRATE(self, p):
        self._touch('BEACON_AUTO_CALIBRATE', p)
        self.bed_z = 0.0
        self.homed = ''.join(a for a in 'xyz' if a in self.homed + 'z')
        self.pos['z'] = 0.0

    # raven_scan_comp.py (the real module runs in tools/dock-probe-check; its maths in tools/ravenos-tests)
    def do__RAVEN_SCAN_COMP_CHECK(self, p):
        if not self.comp_profiles:
            raise KlipperError('Beacon scan compensation: there is no scan compensation mesh yet. Run BEACON_RAVENOS_CALIBRATE')

    def do_BEACON_APPLY_SCAN_COMPENSATION(self, p):
        if not self.mesh:
            raise KlipperError('Scan compensation: no bed mesh is loaded')
        if not self.comp_profiles:
            raise KlipperError('Scan compensation: there is no scan compensation mesh yet')
        self.comp.append(('applied', self.mesh, p.get('PROFILE', 'auto')))

    def do__RAVEN_SCAN_COMP_MEASURE(self, p):
        self.need_homed()
        self.need_probe_tool('_RAVEN_SCAN_COMP_MEASURE')
        name = p.get('PROFILE', 'auto')
        if name == 'auto':
            name = 'compensation_bed_%dC' % round(self.bed['target'])
        self.comp_profiles[name] = self.bed['target']
        self.comp.append(('made', name, self.extruder_of_probe_temp()))

    def extruder_of_probe_temp(self):
        return self.heaters[self.active_ex]['target']

    def do__RAVEN_BEACON_OFFSET_SPOTS(self, p):
        self.need_homed()
        self.need_probe_tool('_RAVEN_BEACON_OFFSET_SPOTS')
        self.comp.append(('offset',))

    def do_RAVEN_MESH_ZERO(self, p):
        if not self.mesh:
            raise KlipperError('RAVEN_MESH_ZERO: no bed mesh is loaded')
        self.mesh_zero = (float(p['X']), float(p['Y']))

    # Klipper's own PAUSE / RESUME / CANCEL_PRINT (pause_resume), under the names our macros give them.
    def base_pause(self, p):
        if self.paused:
            raise KlipperError('Print already paused')
        self.paused = True
        if self.print_state == 'printing':
            self.print_state = 'paused'
        self.states['PAUSE_STATE'] = (self.abs_xyz, self.abs_e, dict(self.pos), dict(self.origin))

    def base_resume(self, p):
        if not self.paused:
            raise KlipperError('Print is not paused, resume aborted')
        self.do_RESTORE_GCODE_STATE({'NAME': 'PAUSE_STATE', 'MOVE': '1'})
        self.paused = False
        if self.print_state == 'paused':
            self.print_state = 'printing'

    def base_cancel(self, p):
        self.paused = False
        self.print_state = 'cancelled'

    def __getattr__(self, name):
        plain = {'do_M104': 'base_m104', 'do_M109': 'base_m109', 'do_SET_HEATER_TEMPERATURE': 'base_set_heater',
                 'do_SET_PRESSURE_ADVANCE': 'base_set_pressure_advance',
                 'do_M84': 'base_m84', 'do_TEMPERATURE_WAIT': 'base_temperature_wait'}
        if name in plain and name[3:] not in self.macros:
            return getattr(self, plain[name])
        bases = {'PAUSE': self.base_pause, 'RESUME': self.base_resume, 'CANCEL_PRINT': self.base_cancel,
                 'SET_PRESSURE_ADVANCE': self.base_set_pressure_advance,
                 'M104': self.base_m104, 'M109': self.base_m109, 'SET_HEATER_TEMPERATURE': self.base_set_heater,
                 'M84': self.base_m84, 'TEMPERATURE_WAIT': self.base_temperature_wait}
        if name.startswith('do_'):
            for orig, fn in bases.items():
                if self.renamed.get(name[3:]) == orig:
                    return fn
        raise AttributeError(name)
