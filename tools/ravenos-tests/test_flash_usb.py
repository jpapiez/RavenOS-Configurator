# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-flash.sh flash-usb with a board whose bootloader is Katapult/CanBoot (the 300, 2026-12-19): Klipper's
flash tool looked too early and wrote nothing, and the next try didn't recognise the waiting board."""
from ravenos_folder import RAVENOS
import os
import shutil
import subprocess
import tempfile
import unittest

NAME = 'btt-octopus-pro-429'
CHIP = 'stm32f429xx'


def put(path, text):
    with open(path, 'w') as f:
        f.write(text)


def get(path):
    with open(path) as f:
        return f.read()


class FlashUsb(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.mkdtemp()
        self.work = subprocess.check_output(['mktemp', '-d', '/tmp/ravenos-flash.XXXXXXXX'], text=True).strip()
        self.addCleanup(shutil.rmtree, self.t)
        self.addCleanup(shutil.rmtree, self.work)
        for d in ('bin', 'env/bin', 'RavenOS/scripts', 'klipper', 'katapult/scripts', 'by-id', 'sys/bus/usb/devices', 'sys/class/tty', 'dev'):
            os.makedirs(os.path.join(self.t, d))
        script = get(os.path.join(RAVENOS, 'scripts/ravenos-flash.sh'))
        root = '[ "$EUID" -eq 0 ] || die "Please run as root"'
        self.assertIn(root, script)
        self.write('RavenOS/scripts/ravenos-flash.sh', script.replace(root, ''))
        self.write('katapult/scripts/flashtool.py', '')
        os.makedirs(self.work + '/out')
        put(self.work + '/.config', 'CONFIG_MCU="%s"\nCONFIG_FLASH_APPLICATION_ADDRESS=0x8008000\n' % CHIP)
        put(self.work + '/out/klipper.bin', 'x')
        # the board's states: <t>/board klipper|katapult
        self.write('board.sh', '''T=%s
rm -rf $T/by-id/* $T/sys/bus/usb/devices/1-1.4 $T/sys/class/tty/ttyACM0
p=$T/sys/bus/usb/devices/1-1.4; mkdir -p $p/1-1.4:1.0/tty/ttyACM0 $T/sys/class/tty/ttyACM0; touch $T/dev/ttyACM0
ln -s $p/1-1.4:1.0 $T/sys/class/tty/ttyACM0/device
echo %s > $p/product; echo 1d50 > $p/idVendor
if [ "$1" = klipper ]; then echo 614e > $p/idProduct; ln -s $T/dev/ttyACM0 $T/by-id/usb-Klipper_%s_%s-if00
else echo 6177 > $p/idProduct; ln -s $T/dev/ttyACM0 $T/by-id/usb-CanBoot_%s_330019-if00; fi
''' % (self.t, CHIP, CHIP, NAME, CHIP))
        for n in ('sleep', 'systemctl', 'chown', 'curl', 'lsusb'):
            self.tool(n, 'exit 0')
        self.tool('make', 'echo make >> %s/calls; sh %s/board.sh ${AFTER_MAKE:-katapult}; exit ${MAKE_RC:-2}' % (self.t, self.t))
        self.write('env/bin/python', '''#!/bin/sh
echo "$@" | sed "s#.*flashtool.py ##" >> %s/calls
case "$*" in *" -s") echo "Application Start: ${START:-0x8008000}";; *" -f "*) sh %s/board.sh klipper;; esac
''' % (self.t, self.t), 0o755)

    def write(self, name, text, mode=0o644):
        p = os.path.join(self.t, name)
        put(p, text)
        os.chmod(p, mode)

    def tool(self, name, body):
        self.write('bin/' + name, '#!/bin/sh\n%s\n' % body, 0o755)

    def board(self, state):
        subprocess.run(['sh', self.t + '/board.sh', state], check=True)

    def flash(self, **env):
        r = subprocess.run(['bash', self.t + '/RavenOS/scripts/ravenos-flash.sh', 'flash-usb', self.work, NAME, 'mcu'], capture_output=True, text=True,
                           env=dict(os.environ, PATH=self.t + '/bin:' + os.environ['PATH'], KLIPPER_DIR=self.t + '/klipper', KATAPULT_DIR=self.t + '/katapult',
                                    KLIPPER_ENV=self.t + '/env', BY_ID=self.t + '/by-id', SYS=self.t + '/sys', **env))
        calls = get(self.t + '/calls').splitlines() if os.path.exists(self.t + '/calls') else []
        return r, calls

    def test_flash_tool_missed_the_bootloader(self):
        self.board('klipper')
        r, calls = self.flash()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(calls, ['make', '-d /dev/ttyACM0 -s', '-d /dev/ttyACM0 -f %s/out/klipper.bin' % self.work])
        self.assertIn('Flashing successful', r.stdout)

    def test_board_already_waiting(self):
        self.board('katapult')
        r, calls = self.flash()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn('make', calls)
        self.assertTrue(os.path.exists(self.t + '/RavenOS/firmware/mcu.config'))

    def test_normal_flash_stays_as_it_was(self):
        self.board('klipper')
        r, calls = self.flash(AFTER_MAKE='klipper', MAKE_RC='0')
        self.assertEqual((r.returncode, calls), (0, ['make']), r.stderr)

    def test_other_start_address_writes_nothing(self):
        self.board('katapult')
        r, calls = self.flash(START='0x8002000')
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(calls, ['-d /dev/ttyACM0 -s'])
        self.assertIn('Nothing was written', r.stderr)

    def test_another_chip_or_two_boards_waiting_is_refused(self):
        self.board('katapult')
        dev = self.t + '/sys/bus/usb/devices/'
        shutil.copytree(dev + '1-1.4', dev + '1-1.2')
        r, calls = self.flash()
        self.assertEqual((r.returncode != 0, calls), (True, []))
        shutil.rmtree(dev + '1-1.2')
        put(dev + '1-1.4/product', 'stm32f072xb\n')
        r, calls = self.flash()
        self.assertEqual((r.returncode != 0, calls), (True, []))
        self.assertIn("isn't on the Pi's USB", r.stderr)


if __name__ == '__main__':
    unittest.main()
