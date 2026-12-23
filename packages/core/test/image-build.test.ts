// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  driveKind,
  driveHint,
  DEFAULT_COMMS,
  bootFiles,
  HOST_KEY_BEGIN,
  HOST_KEY_END,
  bootOptions,
  builderErrors,
  canOverlay,
  commsBlocker,
  defaultSettings,
  driveRows,
  formatGB,
  fromLsblk,
  fromPcLocale,
  fromWindowsDisks,
  hostnameOk,
  layoutOptions,
  patchCmdline,
  patchConfigTxt,
  timeLeft,
  type BuildSettings,
} from '../src/image-build.js';

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKq7exampleexampleexampleexample you@pc';
const base = (): BuildSettings => ({ ...defaultSettings({ timezone: 'Australia/Sydney', locale: 'en-AU', sshKey: KEY }), hostname: 'kitchen-v4', wifiSsid: 'Workshop-2G', wifiPassword: 'secret-pass' });

describe('step 2 · comms', () => {
  it('needs a HAT model when the Pi reaches CAN through a HAT', () => {
    expect(commsBlocker(DEFAULT_COMMS)).toBeNull();
    expect(commsBlocker({ ...DEFAULT_COMMS, mode: 'can', reach: 'hat' })).toMatch(/Pick your CAN HAT/);
    expect(commsBlocker({ ...DEFAULT_COMMS, mode: 'can', reach: 'hat', hatId: 'waveshare-rs485-can-12' })).toBeNull();
    expect(commsBlocker({ ...DEFAULT_COMMS, mode: 'mix', reach: 'hat', hatId: 'other' })).toMatch(/crystal/);
  });
  it('writes the overlay for each chip', () => {
    expect(canOverlay({ chip: 'mcp2515', oscillator: 12000000, interrupt: 25 })).toBe('dtoverlay=mcp2515-can0,oscillator=12000000,interrupt=25');
    expect(canOverlay({ chip: 'mcp251xfd', oscillator: 40000000, interrupt: 25 })).toBe('dtoverlay=mcp251xfd,spi0-0,oscillator=40000000,interrupt=25');
  });
});

describe('step 3 · builder', () => {
  it('checks the hostname', () => {
    expect(hostnameOk('kitchen-v4')).toBe(true);
    for (const bad of ['Kitchen', '-a', 'a-', 'a', 'a_b', 'a.b']) expect(hostnameOk(bad)).toBe(false);
  });
  it('accepts good settings and explains bad ones', () => {
    expect(builderErrors(base())).toEqual({});
    const e = builderErrors({ ...base(), hostname: 'My Printer', wifiSsid: '', wifiPassword: 'short', sshKey: '', passwordLogin: false, username: 'bob' });
    expect(Object.keys(e).sort()).toEqual(['hostname', 'sshKey', 'username', 'wifiPassword', 'wifiSsid']);
    expect(builderErrors({ ...base(), ethernetOnly: true, wifiSsid: '' })).toEqual({});
    expect(builderErrors({ ...base(), staticIp: { address: '192.168.0.500', gateway: '192.168.0.1', dns: '1.1.1.1' } })).toHaveProperty(['staticIp.address']);
    expect(builderErrors({ ...base(), passwordLogin: true, password: '123' })).toHaveProperty('password');
  });
  it('greys boot targets the Pi can’t use', () => {
    const pi3 = Object.fromEntries(bootOptions('pi3').map((o) => [o.id, o]));
    expect(pi3.nvme!.available).toBe(false);
    expect(pi3.emmc!.reason).toMatch(/Compute Modules/);
    expect(bootOptions('pi5').find((o) => o.id === 'nvme')!.available).toBe(true);
    expect(bootOptions('cm5').find((o) => o.id === 'emmc')!).toMatchObject({ available: true, reason: undefined });
    expect(bootOptions('cm4').find((o) => o.id === 'emmc')!.tip).toMatch(/Lite/);
    expect(bootOptions('pi5').find((o) => o.id === 'emmc')!.available).toBe(false);
  });
  it('A/B needs tryboot and an image built for it', () => {
    expect(layoutOptions('pi3', ['ab'])[1]!.reason).toMatch(/tryboot/);
    expect(layoutOptions('pi5', [])[1]!).toMatchObject({ available: false, reason: expect.stringMatching(/no A\/B layout/) });
    expect(layoutOptions('pi5', ['ab'])[1]!).toMatchObject({ available: true, reason: undefined }); // switched on 2026-12-11
    expect(layoutOptions('pi4', ['ab'])[1]!.available).toBe(true);
  });
  it('takes locale and country from the PC', () => {
    expect(fromPcLocale('en-AU')).toEqual({ locale: 'en_AU.UTF-8', country: 'AU' });
    expect(fromPcLocale('de-DE')).toEqual({ locale: 'de_DE.UTF-8', country: 'DE' });
    expect(fromPcLocale('en')).toEqual({ locale: 'en_AU.UTF-8', country: 'AU' });
  });
});

const LSBLK = {
  blockdevices: [
    { name: 'loop0', path: '/dev/loop0', size: 1e9, type: 'loop', tran: null, rm: false },
    {
      name: 'nvme0n1', path: '/dev/nvme0n1', size: 1e12, type: 'disk', tran: 'nvme', rm: false, model: 'CT1000P1SSD8', vendor: null, mountpoints: [null],
      children: [{ name: 'nvme0n1p1', type: 'part', mountpoints: ['/boot/efi'] }, { name: 'nvme0n1p3', type: 'part', mountpoints: [null], children: [{ name: 'root', type: 'crypt', mountpoints: ['/'] }] }],
    },
    {
      name: 'sdd', path: '/dev/sdd', size: 63864569856, type: 'disk', tran: 'usb', rm: true, model: 'Extreme', vendor: 'SanDisk ', mountpoints: [null],
      children: [{ name: 'sdd1', type: 'part', label: 'bootfs', fstype: 'vfat', mountpoints: ['/media/you/bootfs'] }, { name: 'sdd2', type: 'part', label: 'rootfs', fstype: 'ext4', mountpoints: [null] }],
    },
    { name: 'sde', path: '/dev/sde', size: 7948206080, type: 'disk', tran: 'usb', rm: true, model: 'Generic', vendor: null, mountpoints: [null] },
    { name: 'sdf', path: '/dev/sdf', size: 256060514304, type: 'disk', tran: 'usb', rm: false, model: 'RTL9210', vendor: 'Realtek', mountpoints: [null] },
    { name: 'sdg', path: '/dev/sdg', size: 0, type: 'disk', tran: 'usb', rm: true, model: 'SD Reader', vendor: null },
    { name: 'sda', path: '/dev/sda', size: 5e11, type: 'disk', tran: 'sata', rm: false, model: 'Samsung SSD', mountpoints: [null], children: [{ name: 'sda1', type: 'part', label: 'WORKING', mountpoints: ['/media/you/WORKING'] }] },
  ],
};

describe('destination drives', () => {
  const drives = fromLsblk(LSBLK);
  it('reads lsblk and marks the system disk', () => {
    expect(drives.map((d) => d.device)).toEqual(['/dev/nvme0n1', '/dev/sdd', '/dev/sde', '/dev/sdf', '/dev/sdg', '/dev/sda']);
    expect(drives[0]!.system).toBe(true);
    expect(drives[1]).toMatchObject({ name: 'SanDisk Extreme 64 GB', contents: ['bootfs', 'rootfs'], mounts: ['/media/you/bootfs'], removable: true });
  });
  it('SD → card readers only, never system or internal disks, empty readers hidden', () => {
    const rows = driveRows(drives, 'sd', 'standard');
    expect(rows.map((r) => [r.drive.device, r.fits])).toEqual([
      ['/dev/sdd', true],
      ['/dev/sde', false],
    ]);
    expect(rows[1]!.reason).toMatch(/16 GB\+/);
  });
  it('USB SSD / NVMe → USB drives; A/B needs 32 GB+', () => {
    expect(driveRows(drives, 'nvme', 'standard').map((r) => r.drive.device)).toEqual(['/dev/sdd', '/dev/sde', '/dev/sdf']);
    expect(driveRows(drives, 'usb', 'ab').find((r) => r.drive.device === '/dev/sdd')!.fits).toBe(true);
    expect(driveRows([{ ...drives[1]!, size: 15.9e9 }], 'sd', 'ab')[0]!.reason).toMatch(/32 GB/);
    expect(driveRows(drives, 'emmc', 'standard')).toEqual([]);
  });
  it('eMMC → only the module’s RPi-MSD drive, and it never shows for SD / USB', () => {
    const emmc = { device: '/dev/sdh', name: 'RPi-MSD- 0001 16 GB', size: 15.6e9, transport: 'usb', removable: true, system: false, contents: [], mounts: [] };
    const all = [...drives, emmc];
    expect(driveRows(all, 'emmc', 'standard')).toEqual([{ drive: emmc, fits: true }]);
    expect(driveRows(all, 'emmc', 'ab')[0]!).toMatchObject({ fits: false, reason: expect.stringMatching(/32 GB/) });
    for (const b of ['sd', 'usb', 'nvme'] as const) expect(driveRows(all, b, 'standard').some((r) => r.drive.device === '/dev/sdh')).toBe(false);
    expect(driveKind(emmc)).toBe('Compute Module eMMC');
    expect(driveHint('emmc')).toMatch(/eMMC/);
  });
  it('reads Windows disks', () => {
    const w = fromWindowsDisks([
      { Number: 0, FriendlyName: 'Samsung SSD', Size: 5e11, BusType: 'NVMe', IsSystem: true, IsBoot: true, Letters: ['C'] },
      { Number: 2, FriendlyName: 'SDXC Card', Size: 63864569856, BusType: 'SD', IsSystem: false, IsBoot: false, Letters: ['E'], Labels: ['bootfs'] },
    ]);
    expect(w[0]!.system).toBe(true);
    expect(w[1]).toMatchObject({ device: '\\\\.\\PHYSICALDRIVE2', transport: 'mmc', removable: true, mounts: ['E:'] });
    expect(driveRows(w, 'sd', 'standard').map((r) => r.drive.device)).toEqual(['\\\\.\\PHYSICALDRIVE2']);
  });
  it('prints marketing sizes', () => {
    expect(formatGB(63864569856)).toBe('64 GB');
    expect(formatGB(15931539456)).toBe('16 GB');
    expect(formatGB(1000204886016)).toBe('1 TB');
  });
});

describe('step 4 · boot files', () => {
  it('USB, key only, Wi-Fi: matches the bench layout', () => {
    const f = bootFiles(base(), DEFAULT_COMMS);
    const ud = f['user-data'];
    expect(ud.startsWith('#cloud-config\n')).toBe(true);
    expect(ud).toContain('hostname: "kitchen-v4"');
    expect(ud).toContain('bootcmd:\n- [sync]\n'); // Q313
    expect(ud).toContain('ssh_pwauth: false');
    expect(ud).toContain('  lock_passwd: true');
    expect(ud).toContain('  sudo: ALL=(ALL) NOPASSWD:ALL');
    expect(ud).toContain(`  - ${JSON.stringify(KEY)}`);
    expect(ud).not.toContain('printer_data/ratos');
    expect(ud).not.toContain('chpasswd');
    expect(ud).not.toContain('KlipperScreen');
    // CAN software always built in: the network file is there in USB mode too
    expect(ud).toContain('25-can.network');
    expect(ud).toContain('BitRate=1000000');
    expect(ud).not.toContain('RestartSec'); // a Klipper USB-to-CAN bridge refuses it, can0 stays down
    // option B: the Pi installs the pieces itself
    expect(ud).toContain('- [bash, /boot/firmware/r3dtech/r3dtech-install.sh, setup]');
    const ch = JSON.parse(f.choices);
    expect(ch).toMatchObject({ user: 'pi', hostname: 'kitchen-v4', webUi: 'mainsail', screen: 'klipperscreen', screenRotation: 0, camera: true, timelapse: true, comms: { mode: 'usb', bitrate: 1000000, hat: null } });
    expect(ch.klipper).toEqual({ origin: 'https://github.com/Klipper3d/klipper.git', branch: 'master' });
    expect(ch.sources.klipper).toBeUndefined();
    expect(f.choices).not.toContain('secret-pass');
    expect(f['network-config']).toContain('regulatory-domain: "AU"');
    expect(f['network-config']).toContain('        "Workshop-2G":\n          password: "secret-pass"');
    expect(f.configTxt).toEqual(['[pi5]', 'dtparam=fan_temp0=30000', 'dtparam=fan_temp0_hyst=5000', 'dtparam=fan_temp0_speed=125', '[all]']); // Q19: Pi 5 fan from 30 °C, other Pis skip [pi5]
    expect(f.pairing).toBeNull();
  });
  it('screen rotation goes to the Pi only with KlipperScreen (Q297)', () => {
    const files = (o: Partial<ReturnType<typeof base>>) => JSON.parse(bootFiles({ ...base(), ...o }, DEFAULT_COMMS).choices);
    expect(files({ rotation: 270 }).screenRotation).toBe(270);
    expect(files({ rotation: 90, screen: 'none' }).screenRotation).toBe(0);
  });
  it('CAN HAT at 500 kbit/s on an NVMe boot, password login, no screen, no camera, pairing', () => {
    const f = bootFiles(
      { ...base(), boot: 'nvme', passwordLogin: true, password: 'p"ss: word', screen: 'none', camera: false, sshKey: '' },
      { mode: 'can', reach: 'hat', bitrate: 500000, hatId: 'waveshare-rs485-can-12' },
      { pairing: { app: 'http://192.168.0.20:7800', token: 'abc' }, picks: { webUi: 'mainsail', piModel: 'pi5' } },
    );
    const ud = f['user-data'];
    expect(ud).toContain('ssh_pwauth: true');
    expect(ud).toContain('    password: "p\\"ss: word"');
    expect(ud).not.toContain('NOPASSWD');
    expect(ud).toContain('BitRate=500000');
    expect(ud).not.toContain('disable, --now');
    expect(JSON.parse(f.choices)).toMatchObject({ webUi: 'mainsail', piModel: 'pi5', screen: 'none', screenRotation: 0, camera: false, timelapse: false, comms: { mode: 'can', reach: 'hat', bitrate: 500000, hat: 'waveshare-rs485-can-12' } });
    expect(f.choices).not.toContain('p\\"ss');
    expect(ud).not.toContain('printer_data/ratos');
    expect(f.configTxt).toEqual(['dtparam=pciex1', 'dtparam=spi=on', 'dtoverlay=mcp2515-can0,oscillator=12000000,interrupt=25', '[pi5]', 'dtparam=fan_temp0=30000', 'dtparam=fan_temp0_hyst=5000', 'dtparam=fan_temp0_speed=125', '[all]']);
    expect(JSON.parse(f.pairing!)).toEqual({ app: 'http://192.168.0.20:7800', token: 'abc', hostname: 'kitchen-v4' });
  });
  it('static IP on Ethernet only', () => {
    const f = bootFiles({ ...base(), ethernetOnly: true, staticIp: { address: '192.168.0.50/24', gateway: '192.168.0.1', dns: '192.168.0.1, 1.1.1.1' } }, DEFAULT_COMMS);
    expect(f['network-config']).not.toContain('wifis');
    expect(f['network-config']).toContain('      addresses: ["192.168.0.50/24"]');
    expect(f['network-config']).toContain('        addresses: ["192.168.0.1", "1.1.1.1"]');
  });
  it('static IP without a network size gets /24 added; a typed size stays', () => {
    const plain = bootFiles({ ...base(), ethernetOnly: true, staticIp: { address: '192.168.0.50', gateway: '192.168.0.1', dns: '192.168.0.1' } }, DEFAULT_COMMS);
    expect(plain['network-config']).toContain('      addresses: ["192.168.0.50/24"]');
    const sized = bootFiles({ ...base(), ethernetOnly: true, staticIp: { address: '10.0.0.50/16', gateway: '10.0.0.1', dns: '10.0.0.1' } }, DEFAULT_COMMS);
    expect(sized['network-config']).toContain('      addresses: ["10.0.0.50/16"]');
    const ok = (address: string) => !builderErrors({ ...base(), ethernetOnly: true, staticIp: { address, gateway: '192.168.0.1', dns: '192.168.0.1' } })['staticIp.address'];
    expect([ok('192.168.0.50'), ok('192.168.0.50/24'), ok('192.168.0.50/33'), ok('192.168.0')]).toEqual([true, true, false, false]);
  });
  it('patches config.txt once, even when written again', () => {
    const orig = '[all]\ndtparam=audio=on\n';
    const once = patchConfigTxt(orig, ['dtparam=pciex1']);
    expect(once).toBe('[all]\ndtparam=audio=on\n\n# --- Raven 3D Tech Tools (step 3) ---\n[all]\ndtparam=pciex1\n# --- end Raven 3D Tech Tools ---\n');
    expect(patchConfigTxt(once, ['dtparam=pciex1'])).toBe(once);
    expect(patchConfigTxt(once, [])).toBe(orig);
  });
  it('cmdline.txt stays one line and gets the USB adapter setting once', () => {
    const once = patchCmdline('console=tty1 root=PARTUUID=ab-02 rootwait\n', '174c:55aa');
    expect(once).toBe('usb-storage.quirks=174c:55aa:u console=tty1 root=PARTUUID=ab-02 rootwait\n');
    expect(patchCmdline(once, '174c:55aa')).toBe(once);
  });
  it('time left', () => {
    expect(timeLeft(0, 120e6, 1e6)).toBe('2:00 left');
    expect(timeLeft(10, 10, 1)).toBe('');
  });
});

describe('driveKind', () => {
  it('names SSD enclosures by their bridge chip, even when they say removable', () => {
    expect(driveKind({ transport: 'usb', removable: true, name: 'JMicron Tech 128 GB' })).toBe('USB SSD / NVMe enclosure');
    expect(driveKind({ transport: 'usb', removable: false, name: 'Realtek RTL9210 NVME 512 GB' })).toBe('USB SSD / NVMe enclosure');
    expect(driveKind({ transport: 'usb', removable: true, name: 'Generic STORAGE DEVICE 32 GB' })).toBe('USB SD reader / stick');
    expect(driveKind({ transport: 'mmc', removable: true, name: 'SD 64 GB' })).toBe('SD card slot');
  });

  it('never offers an SSD enclosure for "SD card", even when it says removable', () => {
    const jm = { device: '/dev/sdd', name: 'JMicron Tech 128 GB', size: 128e9, transport: 'usb', removable: true, system: false, contents: [], mounts: [] };
    expect(driveRows([jm], 'sd', 'standard')).toEqual([]);
    expect(driveRows([jm], 'nvme', 'standard')).toHaveLength(1);
  });
});

describe('Q675: the install script removes the passwords from the boot files after the first boot', () => {
  it('its two sed patterns hit exactly the pi and Wi-Fi password lines, nothing else', () => {
    const f = bootFiles({ ...base(), passwordLogin: true, password: 'pi-secret-1' }, DEFAULT_COMMS, { hostKey: { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n', publicKey: 'ssh-ed25519 AAAA t' } });
    const ud = f['user-data'].split('\n');
    const nc = f['network-config'].split('\n');
    expect(ud.filter((l) => /^    password: /.test(l))).toEqual(['    password: "pi-secret-1"']);
    expect(nc.filter((l) => /^          password: /.test(l))).toEqual(['          password: "secret-pass"']);
    expect(ud.filter((l) => !/^    password: /.test(l)).join('\n')).not.toContain('pi-secret-1');
    expect(nc.filter((l) => !/^          password: /.test(l)).join('\n')).not.toContain('secret-pass');
    const script = readFileSync(new URL('../../../apps/desktop/pi/r3dtech-install.sh', import.meta.url), 'utf8');
    expect(script).toContain("sed -i '/^    password: /d' /boot/firmware/user-data");
    expect(script).toContain("sed -i '/^          password: /d' /boot/firmware/network-config");
    expect(script.indexOf('touch /etc/cloud/cloud-init.disabled')).toBeLessThan(script.indexOf("sed -i '/^    password: /d'"));
  });
});

describe('Q324: host key made by the app', () => {
  const key = { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\nBBBB\n-----END OPENSSH PRIVATE KEY-----\n', publicKey: 'ssh-ed25519 AAAAC3Nz test' };
  const base = () => ({ ...defaultSettings({ timezone: 'Australia/Sydney', locale: 'en_AU' }), hostname: 'p', sshKey: 'ssh-ed25519 AAAA me' });
  it('puts only our ed25519 key in and removes it at first start', () => {
    const ud = bootFiles(base(), DEFAULT_COMMS, { hostKey: key })['user-data'];
    expect(ud).toContain('ssh_genkeytypes: []');
    expect(ud).toContain('    -----BEGIN OPENSSH PRIVATE KEY-----\n    AAAA\n');
    expect(ud).toContain('  ed25519_public: "ssh-ed25519 AAAAC3Nz test"');
    // the sed in runcmd: the first command, and it removes exactly the block
    const run = ud.slice(ud.indexOf('runcmd:'));
    expect(run.split('\n')[1]).toContain('[sed, -i, "/^# ravenos-hostkey-begin$/,/^# ravenos-hostkey-end$/d", /boot/firmware/user-data]');
    const lines = ud.split('\n');
    const cut = lines.slice(0, lines.indexOf(HOST_KEY_BEGIN)).concat(lines.slice(lines.indexOf(HOST_KEY_END) + 1)).join('\n');
    expect(cut).not.toContain('PRIVATE KEY');
    expect(cut).toContain('bootcmd:');
  });
  it('without a key nothing changes', () => {
    const ud = bootFiles(base(), DEFAULT_COMMS)['user-data'];
    expect(ud).not.toContain('ssh_keys');
    expect(ud).not.toContain('sed');
  });
});
