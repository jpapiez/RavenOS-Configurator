# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_graphs.py (SHAPER_GRAPHS / BELT_GRAPH, Q645): the recording file must be the one the
# Analysis page reads (store.ts encode/decode). Run on the PC:
#   python3 -B -m unittest discover -s .
from ravenos_folder import RAVENOS
import importlib.util
import os
import struct
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_graphs", os.path.join(RAVENOS, "klippy", "extras", "raven_graphs.py"))
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)


class TestRecording(unittest.TestCase):
    def test_name_like_the_page(self):
        # new Date(1766377920123).toISOString() = 2025-12-22T04:32:00.123Z
        self.assertEqual(rg.rec_name(1766377920123), '2025-12-22T04-32-00-123Z.rec')

    def test_round_trip(self):
        meta = {'macroId': 'console', 'macroName': 'Input shaper X/Y', 'created': 1, 'sequences': [
            {'id': 'c0', 'name': 'X axis', 'color': '#38bdf8', 'sensor': 'beacon', 'resonance': True, 'axis': 'x', 'count': 3},
            {'id': 'c1', 'name': 'Y axis', 'color': '#72b41a', 'sensor': 'beacon', 'resonance': True, 'axis': 'y', 'count': 2}]}
        data = [[(10.0, 1, 2, 3), (10.5, 4, 5, 6), (11.0, 7, 8, 9)], [(20.0, -1, -2, -3), (20.25, 0.5, 0, 0)]]
        buf = rg.encode(meta, data)
        self.assertTrue(buf.startswith(b'RVNREC1\n'))
        hl = struct.unpack_from('<I', buf, 8)[0]
        self.assertEqual((12 + hl + (4 - (12 + hl) % 4) % 4 + 5 * 16), len(buf))  # samples start on a 4-byte boundary
        m, d = rg.decode(buf)
        self.assertEqual(m, meta)
        self.assertEqual(d[0], [(0.0, 1, 2, 3), (0.5, 4, 5, 6), (1.0, 7, 8, 9)])  # t from the sequence start
        self.assertEqual(d[1], [(0.0, -1, -2, -3), (0.25, 0.5, 0, 0)])

    def test_t1_sensor(self):
        self.assertEqual(rg.t1_sensor(['beacon', 'adxl345 toolboard_t0', 'adxl345 toolboard_t1']), 'adxl345 toolboard_t1')
        self.assertIsNone(rg.t1_sensor(['beacon', 'adxl345 toolboard_t0']))


class FakeSample:
    def __init__(self, t):
        self.time, self.accel_x, self.accel_y, self.accel_z = t, 1.0, 2.0, 3.0


class FakeClient:
    def __init__(self):
        self.done = False
    def finish_measurements(self):
        self.done = True
    def get_samples(self):
        return [FakeSample(100 + i / 10) for i in range(5)]


class FakeChip:
    def start_internal_client(self):
        return FakeClient()


class FakeStatus:
    def __init__(self, st):
        self.st = st
    def get_status(self, _):
        return self.st


class FakeError(Exception):
    pass


class FakeGcode:
    def __init__(self):
        self.ran, self.said, self.cmds = [], [], {}
    def register_command(self, name, fn, desc=None):
        self.cmds[name] = fn
    def run_script_from_command(self, s):
        self.ran.append(s)
    def respond_info(self, s):
        self.said.append(s)


class FakeReactor:
    def monotonic(self):
        return 0.


class FakePrinter:
    def __init__(self, objs, cfg_dir):
        self.objs, self.cfg_dir = objs, cfg_dir
    def lookup_object(self, n, default=None):
        return self.objs.get(n, default)
    def lookup_objects(self):
        return list(self.objs.items())
    def get_start_args(self):
        return {'config_file': os.path.join(self.cfg_dir, 'printer.cfg')}
    def get_reactor(self):
        return FakeReactor()
    def command_error(self, m):
        return FakeError(m)


class FakeSection:
    def __init__(self, d):
        self.d = d
    def get(self, k, default=None):
        return self.d.get(k, default)


class FakeConfig:
    def __init__(self, printer, rt):
        self.printer, self.rt = printer, rt
    def get_printer(self):
        return self.printer
    def has_section(self, n):
        return n == 'resonance_tester' and self.rt is not None
    def getsection(self, n):
        return FakeSection(self.rt)


class FakeCmd:
    def __init__(self, **p):
        self.p = p
    def get(self, k, default=None):
        return self.p.get(k, default)
    def get_int(self, k, default=None, minval=None, maxval=None):
        return int(self.p.get(k, default))


class TestCommands(unittest.TestCase):
    def make(self, idex=False, state='standby', homed='xyz', t1=False):
        import tempfile
        self.dir = tempfile.mkdtemp()
        g = FakeGcode()
        objs = {'gcode': g, 'resonance_tester': object(), 'beacon': FakeChip(),
                'print_stats': FakeStatus({'state': state}), 'toolhead': FakeStatus({'homed_axes': homed})}
        if idex:
            objs['dual_carriage'] = FakeStatus({'carriage_1': 'INACTIVE'})
        if t1:
            objs['adxl345 toolboard_t1'] = FakeChip()
        rg.RavenGraphs(FakeConfig(FakePrinter(objs, self.dir), {'accel_chip': 'beacon'}))
        return g

    def saved(self):
        folder = os.path.join(self.dir, 'Analysis', 'console')
        files = os.listdir(folder)
        self.assertEqual(len(files), 1)
        self.assertTrue(files[0].endswith('Z.rec'))
        with open(os.path.join(folder, files[0]), 'rb') as f:
            return rg.decode(f.read())

    def test_shaper_graphs(self):
        g = self.make()
        g.cmds['SHAPER_GRAPHS'](FakeCmd())
        self.assertEqual(g.ran, ['TEST_RESONANCES AXIS=x FREQ_START=5 FREQ_END=133', 'TEST_RESONANCES AXIS=y FREQ_START=5 FREQ_END=133'])
        meta, data = self.saved()
        self.assertEqual(meta['macroId'], 'console')
        self.assertEqual(meta['macroName'], 'Input shaper X/Y')
        self.assertEqual([(q['name'], q['axis'], q['sensor'], q['count']) for q in meta['sequences']], [('X axis', 'x', 'beacon', 5), ('Y axis', 'y', 'beacon', 5)])
        self.assertNotIn('carriage', meta['sequences'][0])
        self.assertAlmostEqual(data[0][4][0], 0.4, places=5)

    def test_belt_graph_homes(self):
        g = self.make(homed='')
        g.cmds['BELT_GRAPH'](FakeCmd())
        self.assertEqual(g.ran[0], 'G28')
        self.assertEqual([q['axis'] for q in self.saved()[0]['sequences']], ['1,1', '1,-1'])

    def test_idex_t0_parks_first(self):
        g = self.make(idex=True)
        g.cmds['SHAPER_GRAPHS'](FakeCmd())
        self.assertEqual(g.ran[:2], ['PARK_TOOLHEAD', 'SET_DUAL_CARRIAGE CARRIAGE=0'])
        self.assertEqual(self.saved()[0]['sequences'][0]['carriage'], 0)

    def test_idex_t1(self):
        g = self.make(idex=True, t1=True)
        g.cmds['SHAPER_GRAPHS'](FakeCmd(TOOLHEAD=1))
        self.assertEqual(g.ran[:2], ['PARK_TOOLHEAD', 'SET_DUAL_CARRIAGE CARRIAGE=1'])
        self.assertEqual(g.ran[-2:], ['PARK_TOOLHEAD', 'SET_DUAL_CARRIAGE CARRIAGE=0'])
        meta = self.saved()[0]
        self.assertEqual(meta['macroName'], 'Input shaper X/Y T1')
        self.assertEqual([(q['name'], q['sensor'], q['carriage']) for q in meta['sequences']], [('T1 X axis', 'adxl345 toolboard_t1', 1), ('T1 Y axis', 'adxl345 toolboard_t1', 1)])

    def test_refusals(self):
        g = self.make(state='printing')
        with self.assertRaises(FakeError):
            g.cmds['SHAPER_GRAPHS'](FakeCmd())
        g = self.make(idex=True)  # no accelerometer on T1: refused before anything moves
        with self.assertRaises(FakeError):
            g.cmds['SHAPER_GRAPHS'](FakeCmd(TOOLHEAD=1))
        self.assertEqual(g.ran, [])
        g = self.make()  # TOOLHEAD=1 on a printer without IDEX
        with self.assertRaises(FakeError):
            g.cmds['SHAPER_GRAPHS'](FakeCmd(TOOLHEAD=1))
        self.assertEqual(g.ran, [])


if __name__ == '__main__':
    unittest.main()
