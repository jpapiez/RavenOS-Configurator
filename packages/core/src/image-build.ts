// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Steps 2–4 (DESIGN §2.2–§2.4): what goes into the image's boot partition, which drives it may go to, and the
 * cloud-init files that carry the settings. Pure functions: the desktop shell does the file and drive work.
 * The cloud-init layout is the one proven on the bench Pi 5 (RavenOS/BENCH-PI5.md, 2026-12-04).
 */
import type { CommsMode } from './comms.js';
import type { FeatureId } from './manifest.js';
import { AB_BUILT, AB_NOT_BUILT, getPiModel, type PiModelId } from './pi-models.js';
import type { WebUiId } from './web-ui.js';
import { EMMC_LITE_NOTE, isEmmcDrive } from './emmc.js';

// ---- Step 2 · Communications ---------------------------------------------------------

/** How the Pi reaches the CAN bus (DESIGN §2.2). */
export type CanReach = 'adapter' | 'bridge' | 'hat';
export type CanBitrate = 1000000 | 500000;
export type CanChip = 'mcp2515' | 'mcp251xfd';

export interface CanHatSpec {
  chip: CanChip;
  /** Crystal in Hz. */
  oscillator: number;
  /** GPIO of the interrupt line. */
  interrupt: number;
}

export interface CanHatModel extends CanHatSpec {
  id: string;
  label: string;
}

/** CAN HATs from their makers' wikis. "Other HAT" asks for the three values instead. */
export const CAN_HATS: readonly CanHatModel[] = [
  { id: 'waveshare-rs485-can-12', label: 'Waveshare RS485 CAN HAT (12 MHz crystal)', chip: 'mcp2515', oscillator: 12000000, interrupt: 25 },
  { id: 'waveshare-rs485-can-8', label: 'Waveshare RS485 CAN HAT (8 MHz crystal, older boards)', chip: 'mcp2515', oscillator: 8000000, interrupt: 25 },
  { id: 'waveshare-2ch-can-fd', label: 'Waveshare 2-CH CAN FD HAT (MCP2518FD, can0)', chip: 'mcp251xfd', oscillator: 40000000, interrupt: 25 },
];

export interface CommsSetup {
  mode: CommsMode;
  reach: CanReach;
  bitrate: CanBitrate;
  /** Only with reach = hat: a CAN_HATS id or "other". */
  hatId?: string;
  /** Only with hatId = other. */
  hat?: CanHatSpec;
}

export const DEFAULT_COMMS: CommsSetup = { mode: 'usb', reach: 'adapter', bitrate: 1000000 };

/** The HAT's chip, crystal and interrupt, or null (no HAT, or "Other" not filled in). */
export function hatSpec(c: CommsSetup): CanHatSpec | null {
  if (c.mode === 'usb' || c.reach !== 'hat') return null;
  if (c.hatId === 'other') return c.hat && c.hat.oscillator > 0 && c.hat.interrupt >= 0 ? c.hat : null;
  return CAN_HATS.find((h) => h.id === c.hatId) ?? null;
}

/** What still blocks Next on step 2, or null. */
export function commsBlocker(c: CommsSetup): string | null {
  if (c.mode !== 'usb' && c.reach === 'hat' && !hatSpec(c)) return c.hatId === 'other' ? "Fill in the HAT's crystal and interrupt pin." : 'Pick your CAN HAT.';
  return null;
}

/** The config.txt line for a CAN HAT (DESIGN §2.12). */
export function canOverlay(h: CanHatSpec): string {
  return h.chip === 'mcp2515'
    ? `dtoverlay=mcp2515-can0,oscillator=${h.oscillator},interrupt=${h.interrupt}`
    : `dtoverlay=mcp251xfd,spi0-0,oscillator=${h.oscillator},interrupt=${h.interrupt}`;
}

// ---- Step 3 · Builder ----------------------------------------------------------------

export type BootFrom = 'sd' | 'usb' | 'nvme' | 'emmc';
export type DiskLayout = 'standard' | 'ab';
/** Q321 (2026-12-12): HelixScreen removed; KlipperScreen is the only touch screen we install. */
export type PrinterScreen = 'none' | 'klipperscreen';
/** Q297 = 3: degrees clockwise; the Pi's ravenos-screen turns the picture (X) and the touch input (udev) together. */
export type ScreenRotation = 0 | 90 | 180 | 270;

export interface StaticIp {
  /** CIDR, e.g. 192.168.0.50/24 */
  address: string;
  gateway: string;
  dns: string;
}

export interface BuildSettings {
  hostname: string;
  /** RavenOS is set up for the user "pi" (every path assumes /home/pi). */
  username: string;
  timezone: string;
  /** e.g. en_AU.UTF-8 */
  locale: string;
  ethernetOnly: boolean;
  wifiSsid: string;
  wifiPassword: string;
  /** Two-letter Wi-Fi country, e.g. AU. */
  wifiCountry: string;
  staticIp: StaticIp | null;
  /** One public key line (ssh-ed25519 … / ssh-rsa …), or "" for none. */
  sshKey: string;
  passwordLogin: boolean;
  password: string;
  layout: DiskLayout;
  pairing: boolean;
  screen: PrinterScreen;
  /** Q297: KlipperScreen rotation, degrees clockwise (0 = normal). */
  rotation: ScreenRotation;
  camera: boolean;
  /** Q296: moonraker-timelapse; only installed with the camera on. */
  timelapse: boolean;
  boot: BootFrom;
  /** Q401: the Compute Module carrier board (library/carriers id) whose eMMC steps step 6 shows; unset = general steps. */
  carrier?: string;
}

export const HOSTNAME_RULE = 'Lowercase letters, digits and - only, 2–63 characters, not starting or ending with -.';
export const hostnameOk = (s: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(s);
export const sshKeyOk = (s: string) => /^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{20,}( [^\r\n]*)?$/.test(s.trim());
const ipv4 = (s: string) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(s);
/** A plain address (the usual home network, /24 = 255.255.255.0, added for you) or one with its network size, e.g. /16. */
const cidrOk = (s: string) => {
  const [ip, bits, extra] = s.trim().split('/');
  if (extra !== undefined || !ip || !ipv4(ip)) return false;
  return bits === undefined || (/^\d+$/.test(bits) && +bits >= 8 && +bits <= 30);
};
/** The address as the Pi wants it: "192.168.0.50" → "192.168.0.50/24"; one with a size stays as typed. */
export const withPrefix = (s: string) => (s.includes('/') ? s.trim() : `${s.trim()}/24`);

/** Field problems, keyed by field name. Empty = OK. */
export function builderErrors(s: BuildSettings): Partial<Record<keyof BuildSettings | 'staticIp.address' | 'staticIp.gateway' | 'staticIp.dns', string>> {
  const e: ReturnType<typeof builderErrors> = {};
  if (!hostnameOk(s.hostname)) e.hostname = HOSTNAME_RULE;
  if (s.username !== 'pi') e.username = 'RavenOS is set up for the user pi.';
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(s.timezone)) e.timezone = 'A time zone like Australia/Sydney.';
  if (!s.ethernetOnly) {
    if (!s.wifiSsid.trim()) e.wifiSsid = 'Your Wi-Fi name.';
    else if (new TextEncoder().encode(s.wifiSsid).length > 32) e.wifiSsid = 'A Wi-Fi name is at most 32 bytes.';
    if (s.wifiPassword.length > 0 && (s.wifiPassword.length < 8 || s.wifiPassword.length > 63)) e.wifiPassword = 'A Wi-Fi password has 8 to 63 characters.';
    if (!/^[A-Z]{2}$/.test(s.wifiCountry)) e.wifiCountry = 'Two letters, e.g. AU.';
  }
  if (s.staticIp) {
    if (!cidrOk(s.staticIp.address)) e['staticIp.address'] = 'An address like 192.168.0.50.';
    if (!ipv4(s.staticIp.gateway)) e['staticIp.gateway'] = 'Your router, e.g. 192.168.0.1.';
    if (!s.staticIp.dns.split(/[ ,]+/).filter(Boolean).every(ipv4) || !s.staticIp.dns.trim()) e['staticIp.dns'] = 'One or more addresses, e.g. 192.168.0.1.';
  }
  if (s.sshKey.trim() && !sshKeyOk(s.sshKey)) e.sshKey = 'One public key line, e.g. "ssh-ed25519 AAAA… you@pc".';
  if (!s.sshKey.trim() && !s.passwordLogin) e.sshKey = 'Without an SSH key, switch password login on, or you can’t log in to the Pi.';
  if (s.passwordLogin && s.password.length < 8) e.password = 'At least 8 characters.';
  return e;
}

export interface BootOption {
  id: BootFrom;
  label: string;
  desc: string;
  available: boolean;
  reason?: string;
  tip?: string;
}

/** "Boot from" cards for this Pi (DESIGN §2.3 table); what can't be used is greyed with the reason (rule 7). */
export function bootOptions(piId: PiModelId): BootOption[] {
  const pi = getPiModel(piId);
  const cm = piId === 'cm4' || piId === 'cm5';
  return [
    { id: 'sd', label: 'SD card', desc: "The card goes in the Pi's slot. Simplest.", available: true },
    {
      id: 'usb',
      label: 'USB SSD',
      desc: 'SSD in a USB enclosure on a blue USB 3 port. Faster, lasts longer.',
      available: true,
      tip: piId === 'pi3' ? 'The Pi 3 boots from USB, but slowly (USB 2).' : piId === 'pi4' ? 'First boot checks that USB boot is on in the Pi 4’s boot order.' : undefined,
    },
    {
      id: 'nvme',
      label: 'NVMe HAT',
      desc: 'Write it in a USB-NVMe enclosure, then fit the SSD on the HAT.',
      available: pi.pcieNvme || piId === 'cm4',
      reason: pi.pcieNvme || piId === 'cm4' ? undefined : `The ${pi.label} has no PCIe lane for an NVMe HAT.`,
      tip: piId === 'cm4' ? 'Needs a carrier board with an M.2 slot.' : 'Adds dtparam=pciex1 to config.txt. The boot order must include NVMe; first boot checks it.',
    },
    {
      id: 'emmc',
      label: 'eMMC',
      desc: 'Compute Modules only. Written over the carrier board’s USB port.',
      available: cm,
      reason: cm ? undefined : `Only Compute Modules (CM4, CM5) have eMMC. This is a ${pi.label}.`,
      tip: cm ? `The app starts the module in USB boot mode and writes its eMMC. ${EMMC_LITE_NOTE}` : undefined,
    },
  ];
}

export interface LayoutOption {
  id: DiskLayout;
  label: string;
  desc: string;
  available: boolean;
  reason?: string;
}

/** Disk layout cards: A/B needs tryboot and an image built for it. */
export function layoutOptions(piId: PiModelId, features: readonly FeatureId[]): LayoutOption[] {
  const pi = getPiModel(piId);
  const why = !pi.tryboot ? `The ${pi.label} has no tryboot, so A/B upgrades aren't possible.` : !AB_BUILT ? AB_NOT_BUILT : !features.includes('ab') ? 'This image has no A/B layout yet.' : undefined;
  return [
    { id: 'standard', label: 'Standard', desc: 'One system. Any card or SSD, 16 GB+. Upgrade = write a new card.', available: true },
    { id: 'ab', label: 'A/B upgrades', desc: 'Two system slots + data. Upgrades over the network with automatic fallback. 32 GB+.', available: !why, reason: why },
  ];
}

/** Step 4 · Screen (PROCESS.md): both always selectable, never greyed (user 2026-12-06; HelixScreen removed Q321). */
export const PRINTER_SCREENS: { id: PrinterScreen; label: string; desc: string }[] = [
  { id: 'none', label: 'No screen', desc: 'You run the printer from the browser only, on a PC, tablet or phone.' },
  { id: 'klipperscreen', label: 'KlipperScreen', desc: 'The Klipper touch screen. Adjusts to the display by itself.' },
];

/**
 * Step 4's rotation buttons (Q297 = 3); the same four on the printer's Screen page. Labelled by how the screen is
 * MOUNTED (what the user knows); deg is how far the picture turns clockwise to make up for it. A screen turned left
 * (anti-clockwise) needs the picture turned 90° clockwise (X "right"); turned right needs 270° (X "left", the pair
 * proven on a BTT HDMI7).
 */
export const SCREEN_ROTATIONS: { deg: ScreenRotation; label: string }[] = [
  { deg: 0, label: 'Normal' },
  { deg: 90, label: 'Turned left' },
  { deg: 180, label: 'Upside down' },
  { deg: 270, label: 'Turned right' },
];

/** The screen + camera picked in step 4; the Builder adds them to the build settings. */
export interface DisplayChoice {
  screen: PrinterScreen;
  /** Q297: only counts with KlipperScreen. */
  rotation: ScreenRotation;
  camera: boolean;
  /** Q296: shown under Camera, only counts while the camera is on. */
  timelapse: boolean;
}

export const DEFAULT_DISPLAY: DisplayChoice = { screen: 'klipperscreen', rotation: 0, camera: true, timelapse: true };

// ---- Destination drives --------------------------------------------------------------

/** USB-to-SSD bridge chips and SSD makers: a USB drive with one of these names is an SSD / NVMe enclosure, even when it says "removable". */
const SSD_BRIDGE = /jmicron|realtek|rtl9210|asmedia|asm\d{3,4}|nvme|ssd|sabrent|orico|ugreen|samsung portable|extreme portable/i;


export interface Drive {
  /** /dev/sdb, \\.\PHYSICALDRIVE2 */
  device: string;
  name: string;
  size: number;
  /** usb, mmc (built-in SD reader), nvme, sata, … */
  transport: string;
  removable: boolean;
  /** Holds /, /home, /boot, C: or swap: never shown. */
  system: boolean;
  /** Partition labels (or file systems) on it now. */
  contents: string[];
  /** Mounted partitions (unmounted before writing). */
  mounts: string[];
}

/** lsblk -J -b -o NAME,PATH,SIZE,TYPE,TRAN,RM,HOTPLUG,MODEL,VENDOR,MOUNTPOINTS,LABEL,FSTYPE,PARTLABEL → drives. */
export function fromLsblk(json: unknown): Drive[] {
  const devs = (json as { blockdevices?: unknown[] })?.blockdevices;
  if (!Array.isArray(devs)) return [];
  const SYSTEM = /^(\/|\/home|\/boot|\/boot\/efi|\/boot\/firmware|\/usr|\/var|\[SWAP\])$/;
  const out: Drive[] = [];
  for (const raw of devs) {
    const d = raw as Record<string, unknown>;
    if (d.type !== 'disk') continue;
    const kids = Array.isArray(d.children) ? (d.children as Record<string, unknown>[]) : [];
    const all = [d, ...kids, ...kids.flatMap((k) => (Array.isArray(k.children) ? (k.children as Record<string, unknown>[]) : []))];
    const mounts = all.flatMap((p) => (Array.isArray(p.mountpoints) ? (p.mountpoints as unknown[]) : [p.mountpoint])).filter((m): m is string => typeof m === 'string' && m.length > 0);
    const contents = kids.map((k) => (typeof k.label === 'string' && k.label) || (typeof k.partlabel === 'string' && k.partlabel) || (typeof k.fstype === 'string' && k.fstype) || '').filter(Boolean);
    const vendor = typeof d.vendor === 'string' ? d.vendor.trim() : '';
    const model = typeof d.model === 'string' ? d.model.trim() : '';
    const size = Number(d.size) || 0;
    const name = [vendor, model].filter(Boolean).join(' ') || String(d.name ?? 'Drive');
    out.push({
      device: String(d.path ?? `/dev/${String(d.name)}`),
      name: `${name}${size ? ` ${formatGB(size)}` : ''}`,
      size,
      transport: typeof d.tran === 'string' ? d.tran : '',
      removable: d.rm === true || d.rm === '1' || d.rm === 1 || d.hotplug === true || d.hotplug === '1',
      system: mounts.some((m) => SYSTEM.test(m)),
      contents,
      mounts,
    });
  }
  return out;
}

/** Windows: Get-Disk | ConvertTo-Json (+ partitions' drive letters) → drives. */
export function fromWindowsDisks(json: unknown): Drive[] {
  const list = Array.isArray(json) ? json : json ? [json] : [];
  return (list as Record<string, unknown>[]).map((d) => {
    const letters = Array.isArray(d.Letters) ? (d.Letters as string[]) : [];
    const size = Number(d.Size) || 0;
    const bus = String(d.BusType ?? '').toLowerCase();
    return {
      device: `\\\\.\\PHYSICALDRIVE${String(d.Number)}`,
      name: `${String(d.FriendlyName ?? 'Drive').trim()} ${formatGB(size)}`,
      size,
      transport: bus === 'sd' || bus === 'mmc' ? 'mmc' : bus,
      removable: bus === 'usb' || bus === 'sd' || bus === 'mmc',
      system: d.IsSystem === true || d.IsBoot === true || letters.some((l) => /^c$/i.test(l)),
      contents: Array.isArray(d.Labels) ? (d.Labels as string[]).filter(Boolean) : [],
      mounts: letters.map((l) => `${l}:`),
    };
  });
}

export function formatGB(bytes: number): string {
  const gb = bytes / 1e9;
  // Marketing sizes: a "64 GB" card holds about 62–64 × 10⁹ bytes.
  const nice = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1000, 2000, 4000].find((n) => gb <= n * 1.02 && gb >= n * 0.9);
  if (nice) return nice >= 1000 ? `${nice / 1000} TB` : `${nice} GB`;
  return gb >= 1000 ? `${(gb / 1000).toFixed(1)} TB` : `${Math.round(gb)} GB`;
}

/** Smallest drive per layout: "16 GB+" / "32 GB+" as printed on the card (a 16 GB card is ~14.9–16 × 10⁹ bytes). */
export const minDriveBytes = (layout: DiskLayout) => (layout === 'ab' ? 28e9 : 14e9);

export interface DriveRow {
  drive: Drive;
  fits: boolean;
  reason?: string;
}

/** Drives for the chosen boot target (DESIGN §2.3): never a system disk; SD → card readers; USB SSD / NVMe → USB drives. */
export function driveRows(drives: Drive[], boot: BootFrom, layout: DiskLayout, imageBytes = 0): DriveRow[] {
  const wanted = drives.filter((d) => {
    if (d.system || d.size === 0) return false;
    // A module's eMMC (rpiboot's "RPi-MSD" drive) only shows for eMMC, and only it does.
    if (boot === 'emmc') return isEmmcDrive(d);
    if (isEmmcDrive(d)) return false;
    // An SSD enclosure that says "removable" is still no SD card reader.
    if (boot === 'sd') return d.transport === 'mmc' || (d.transport === 'usb' && d.removable && !SSD_BRIDGE.test(d.name));
    return d.transport === 'usb'; // USB SSD / NVMe enclosure
  });
  const min = Math.max(minDriveBytes(layout), imageBytes);
  return wanted.map((drive) => {
    if (drive.size < min) {
      const need = layout === 'ab' ? '32 GB+' : '16 GB+';
      return { drive, fits: false, reason: layout === 'ab' ? `too small: A/B upgrades need ${need}` : `too small: the image needs ${need}` };
    }
    return { drive, fits: true };
  });
}

/** What kind of drive it is, in plain words (the line under its name). */
export function driveKind(d: Pick<Drive, 'transport' | 'removable' | 'name'>): string {
  if (isEmmcDrive(d)) return 'Compute Module eMMC';
  if (d.transport === 'mmc') return 'SD card slot';
  if (d.transport === 'nvme') return 'NVMe SSD';
  if (d.transport === 'usb' && SSD_BRIDGE.test(d.name)) return 'USB SSD / NVMe enclosure';
  if (d.transport === 'usb') return d.removable ? 'USB SD reader / stick' : 'USB drive';
  return d.transport.toUpperCase() + ' drive';
}

/** Text after "Write to" for the boot target. */
export function driveHint(boot: BootFrom): string {
  if (boot === 'sd') return 'SD card readers on this computer. Plug the card in now; the list updates on its own.';
  if (boot === 'emmc') return 'The module’s eMMC, once it’s in USB boot mode. Follow the steps; the list updates on its own.';
  if (boot === 'nvme') return 'USB-NVMe enclosures on this computer. Put the SSD in the enclosure and plug it in now.';
  return 'USB SSDs on this computer. Plug the SSD in now; the list updates on its own.';
}

// ---- Step 4 · the files for the boot partition ---------------------------------------

/** A YAML scalar that is always read back as the same string (JSON strings are valid YAML). */
const q = (s: string) => JSON.stringify(s);

const PI_GROUPS = 'users,adm,dialout,audio,netdev,video,plugdev,input,gpio,spi,i2c,render,sudo';

export interface PairingInfo {
  /** Where the Pi reports to, e.g. http://192.168.0.20:7800 */
  app: string;
  /** One-time token (deleted on the Pi once paired). */
  token: string;
}

/** A private fork the app copies from this PC onto the drive (option B, user 2026-12-06: forks stay private). */
export interface SourceRef {
  /** File name in the boot partition's r3dtech/ folder (a shallow .git copy as .tgz). */
  file: string;
  branch: string;
  /** Where Moonraker updates it from later (stays GitHub). */
  origin: string;
}

// T9: the old configurator fork is no longer installed (design-t9 §2); only the RavenOS folder goes along.
export const INSTALL_SOURCES: Record<'ravenos', SourceRef> = {
  // The RavenOS config folder (T2): ~/printer_data/config/RavenOS, updated through Moonraker. Private for now (Q53).
  ravenos: { file: 'ravenos-git.tgz', branch: 'main', origin: 'https://github.com/Raven3DTech/RavenOS.git' },
};

/**
 * Klipper = mainline, cloned by the Pi straight from Klipper3d (Q21, 2026-12-06): our fork had no
 * changes of its own, and a private fork blocks Moonraker's updates. Our parts are add-ons
 * linked into klippy/extras, so Klipper itself stays untouched.
 */
export const KLIPPER_UPSTREAM = { origin: 'https://github.com/Klipper3d/klipper.git', branch: 'master' } as const;

/** Option B: what the Pi installs on its first start (PROCESS.md "Option B in the app"). */
export interface InstallPicks {
  webUi: WebUiId;
  piModel?: PiModelId;
}

/** Where the Pi's install script reads its pieces from: boot partition r3dtech/choices.json. No secrets in here. */
export function choicesFile(s: BuildSettings, c: CommsSetup, picks: InstallPicks, appVersion?: string): string {
  return (
    JSON.stringify(
      {
        version: 1,
        app: appVersion ?? null,
        user: s.username,
        hostname: s.hostname,
        timezone: s.timezone,
        piModel: picks.piModel ?? null,
        comms: { mode: c.mode, reach: c.reach, bitrate: c.bitrate, hat: c.mode !== 'usb' && c.reach === 'hat' ? (c.hatId ?? null) : null },
        webUi: picks.webUi,
        screen: s.screen,
        screenRotation: s.screen === 'klipperscreen' ? (s.rotation ?? 0) : 0,
        camera: s.camera,
        timelapse: s.camera && s.timelapse,
        klipper: KLIPPER_UPSTREAM,
        sources: INSTALL_SOURCES,
      },
      null,
      2,
    ) + '\n'
  );
}

export interface BootFiles {
  'user-data': string;
  'network-config': string;
  /** r3dtech/choices.json for the install script. */
  choices: string;
  /** Lines to add to config.txt under [all] (empty = leave it alone). */
  configTxt: string[];
  /** r3dtech-pairing.json, or null when pairing is off. */
  pairing: string | null;
}

/** settings + step 2 → the cloud-init files (NoCloud datasource on /boot/firmware, dsmode local; bench-proven). Option B: runcmd starts our install script. */
/**
 * Q324 = 1 (2026-12-12): the app makes the Pi's SSH host key (ed25519, OpenSSH format) and keeps only its fingerprint,
 * so the first connection to the rebuilt Pi is checked, not trusted blindly. The private half is removed from the
 * boot partition by the first start (HOST_KEY_BEGIN…END lines), before any A/B safety copy is made.
 */
export interface PiHostKey {
  privateKey: string;
  publicKey: string;
}
export const HOST_KEY_BEGIN = '# ravenos-hostkey-begin';
export const HOST_KEY_END = '# ravenos-hostkey-end';

export function bootFiles(s: BuildSettings, c: CommsSetup, opts: { pairing?: PairingInfo; appVersion?: string; picks?: InstallPicks; hostKey?: PiHostKey } = {}): BootFiles {
  const user = s.username;
  const home = `/home/${user}`;
  const ud: string[] = [
    '#cloud-config',
    `# RavenOS app${opts.appVersion ? ` ${opts.appVersion}` : ''}: settings for first boot. This file holds no password unless password login is on.`,
    `hostname: ${q(s.hostname)}`,
    'manage_etc_hosts: true',
    `timezone: ${q(s.timezone)}`,
    `locale: ${q(s.locale)}`,
    `ssh_pwauth: ${s.passwordLogin ? 'true' : 'false'}`,
    'users:',
    `- name: ${q(user)}`,
    `  groups: ${PI_GROUPS}`,
    '  shell: /bin/bash',
    `  lock_passwd: ${s.passwordLogin ? 'false' : 'true'}`,
    // Key only: no password to type for sudo, so sudo can't ask for one.
    ...(s.passwordLogin ? [] : ['  sudo: ALL=(ALL) NOPASSWD:ALL']),
    ...(s.sshKey.trim() ? ['  ssh_authorized_keys:', `  - ${q(s.sshKey.trim())}`] : []),
  ];
  // Q313: first start rewrites cmdline.txt and trims the boot partition right after; save it to the drive at once,
  // so a power cut in those seconds can't leave a cmdline.txt of zeros.
  ud.push('bootcmd:', '- [sync]');
  if (opts.hostKey) {
    ud.push(
      HOST_KEY_BEGIN,
      'ssh_deletekeys: true',
      'ssh_genkeytypes: []',
      'ssh_keys:',
      '  ed25519_private: |',
      ...opts.hostKey.privateKey.trim().split('\n').map((l) => `    ${l}`),
      `  ed25519_public: ${q(opts.hostKey.publicKey.trim())}`,
      HOST_KEY_END,
    );
  }
  if (s.passwordLogin) ud.push('chpasswd:', '  expire: false', '  users:', `  - name: ${q(user)}`, `    password: ${q(s.password)}`, '    type: text');

  const files: { path: string; content: string; owner?: string; defer?: boolean }[] = [];
  // CAN software is always built in (PROCESS.md step 2): the network file is written at every speed and in USB mode too,
  // so a CAN adapter plugged in later just works. No RestartSec: a Klipper USB-to-CAN bridge refuses it and can0 stays down.
  {
    files.push({
      path: '/etc/systemd/network/25-can.network',
      content: `# RavenOS: every CAN interface at ${c.bitrate} bit/s (picked in the RavenOS app, step 2).\n[Match]\nName=can*\n\n[CAN]\nBitRate=${c.bitrate}\n\n[Link]\nRequiredForOnline=no\n`,
    });
  }
  // Q324: Raspberry Pi OS's sshd-keygen.service adds RSA + ECDSA keys after cloud-init on the first boot; sshd uses only
  // our checked ed25519 key, and the install script deletes the other two.
  if (opts.hostKey) files.push({ path: '/etc/ssh/sshd_config.d/10-ravenos-hostkey.conf', content: '# RavenOS: only the host key made by the RavenOS app\nHostKey /etc/ssh/ssh_host_ed25519_key\n' });
  if (files.length) {
    ud.push('write_files:');
    for (const f of files) {
      ud.push(`- path: ${q(f.path)}`, '  permissions: "0644"');
      if (f.owner) ud.push(`  owner: ${q(f.owner)}`);
      if (f.defer) ud.push('  defer: true');
      ud.push('  content: |', ...f.content.replace(/\n$/, '').split('\n').map((l) => `    ${l}`));
    }
  }

  const run: string[] = [];
  // Q324: the private host key leaves the boot partition (readable by anyone holding the drive) at the first start.
  if (opts.hostKey) run.push(`- [sed, -i, ${q(`/^${HOST_KEY_BEGIN}$/,/^${HOST_KEY_END}$/d`)}, /boot/firmware/user-data]`);
  run.push('- [systemctl, enable, --now, ssh]');
  // Option B: the Pi installs only the picked pieces (screen, camera, web page) from r3dtech/choices.json.
  run.push('- [bash, /boot/firmware/r3dtech/r3dtech-install.sh, setup]');
  run.push(`- [sh, -c, ${q('echo "r3dtech first boot OK $(date -Is)" > /var/log/r3dtech-firstboot.log')}]`);
  ud.push('runcmd:', ...run);

  // network-config (netplan v2), as on the bench
  const nc: string[] = ['network:', '  version: 2'];
  const addr = (indent: string) =>
    s.staticIp
      ? [`${indent}dhcp4: false`, `${indent}addresses: [${q(withPrefix(s.staticIp.address))}]`, `${indent}routes:`, `${indent}- to: default`, `${indent}  via: ${q(s.staticIp.gateway)}`, `${indent}nameservers:`, `${indent}  addresses: [${s.staticIp.dns.split(/[ ,]+/).filter(Boolean).map(q).join(', ')}]`]
      : [`${indent}dhcp4: true`];
  const staticOnEth = !!s.staticIp && s.ethernetOnly;
  nc.push('  ethernets:', '    eth0:', ...(staticOnEth ? addr('      ') : ['      dhcp4: true']), '      optional: true');
  if (!s.ethernetOnly) {
    nc.push('  wifis:', '    wlan0:', ...addr('      '), '      optional: true', `      regulatory-domain: ${q(s.wifiCountry)}`, '      access-points:', `        ${q(s.wifiSsid)}:`);
    nc.push(s.wifiPassword ? `          password: ${q(s.wifiPassword)}` : '          {}');
  }

  const configTxt: string[] = [];
  if (s.boot === 'nvme') configTxt.push('dtparam=pciex1');
  const hat = hatSpec(c);
  if (hat) configTxt.push('dtparam=spi=on', canOverlay(hat));
  // Q19 (user 2026-12-12: start at 30 °C): written for every drive, the [pi5] filter makes other Pis skip it.
  configTxt.push(...PI5_FAN_LINES);

  return {
    'user-data': ud.join('\n') + '\n',
    'network-config': nc.join('\n') + '\n',
    choices: choicesFile(s, c, opts.picks ?? { webUi: 'mainsail' }, opts.appVersion),
    configTxt,
    pairing: s.pairing && opts.pairing ? JSON.stringify({ app: opts.pairing.app, token: opts.pairing.token, hostname: s.hostname }, null, 2) + '\n' : null,
  };
}

/**
 * Pi 5 / CM5 fan (Q19, start temperature 30 °C by the user 2026-12-12): the kernel's first fan level starts at 50 °C,
 * which an idle Pi 5 never reaches. Level 0 now starts at 30 °C (off again below 25 °C) at speed 125 of 255; the
 * hotter levels (60 / 67.5 / 75 °C) stay as Raspberry Pi set them. In config.txt, so it runs before Klipper starts.
 * Same values in RavenOS/scripts/ravenos-system.sh for Pis set up before this.
 */
export const PI5_FAN_LINES: readonly string[] = ['[pi5]', 'dtparam=fan_temp0=30000', 'dtparam=fan_temp0_hyst=5000', 'dtparam=fan_temp0_speed=125', '[all]'];

const MARK_START = '# --- Raven 3D Tech Tools (step 3) ---';
const MARK_END = '# --- end Raven 3D Tech Tools ---';

/** config.txt with our lines in one marked [all] block at the end (written again = replaced, not doubled). */
export function patchConfigTxt(original: string, lines: string[]): string {
  const re = new RegExp(`\\n?${MARK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MARK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`, 'g');
  const base = original.replace(re, '\n').replace(/\n+$/, '\n');
  if (!lines.length) return base;
  return `${base}\n${MARK_START}\n[all]\n${lines.join('\n')}\n${MARK_END}\n`;
}

/**
 * USB-SATA adapters that lose the SSD in fast USB mode (UAS): ASMedia 174c:55aa, e.g. in Argon cases. Seen 2026-12-10: the SSD
 * hung on a PC and dropped off a Pi 4 after 10 minutes. The Pi gets plain USB storage from its first start
 * (ravenos-system.sh does the same on a Pi that's already set up).
 */
export const UAS_TROUBLE: readonly string[] = ['174c:55aa'];

/** cmdline.txt (always one line) with plain USB storage for this adapter; written again = not doubled. */
export function patchCmdline(original: string, usbId: string): string {
  const words = original.trim().split(/\s+/).filter((w) => !w.startsWith('usb-storage.quirks='));
  return [`usb-storage.quirks=${usbId}:u`, ...words].join(' ') + '\n';
}

/** The PC's locale (e.g. "en-AU") → a Debian locale and Wi-Fi country. */
export function fromPcLocale(tag: string): { locale: string; country: string } {
  const m = /^([a-z]{2,3})(?:[-_]([A-Za-z]{4}))?(?:[-_]([A-Z]{2}|\d{3}))?/i.exec(tag || '');
  const lang = (m?.[1] ?? 'en').toLowerCase();
  const country = (m?.[3] ?? (lang === 'en' ? 'AU' : lang.toUpperCase())).toUpperCase();
  return { locale: `${lang}_${/^[A-Z]{2}$/.test(country) ? country : 'AU'}.UTF-8`, country: /^[A-Z]{2}$/.test(country) ? country : 'AU' };
}

/** Defaults for a new image, from this PC (DESIGN §2.3: "Defaults come from this computer"). */
export function defaultSettings(pc: { timezone?: string; locale?: string; sshKey?: string }, boot: BootFrom = 'sd'): BuildSettings {
  const { locale, country } = fromPcLocale(pc.locale ?? 'en-AU');
  return {
    hostname: '',
    username: 'pi',
    timezone: pc.timezone || 'Australia/Sydney',
    locale,
    ethernetOnly: false,
    wifiSsid: '',
    wifiPassword: '',
    wifiCountry: country,
    staticIp: null,
    sshKey: pc.sshKey ?? '',
    passwordLogin: false,
    password: '',
    layout: 'standard',
    pairing: true,
    screen: 'klipperscreen',
    rotation: 0,
    camera: true,
    timelapse: true,
    boot,
  };
}

/** What a saved profile keeps (not the printer's name: each printer gets its own). Secrets go to the OS keyring. */
export type ProfileSettings = Omit<BuildSettings, 'hostname'>;
export interface Profile {
  name: string;
  settings: ProfileSettings;
}

// ---- Step 4 · the task list ----------------------------------------------------------

export type WriteTaskId = 'download' | 'verify' | 'ravenos' | 'unpack' | 'settings' | 'pieces' | 'write' | 'readback' | 'eject';
export type WriteEvent =
  | { type: 'start'; task: WriteTaskId; detail?: string }
  | { type: 'progress'; task: WriteTaskId; done: number; total: number; bytesPerSec?: number }
  | { type: 'done'; task: WriteTaskId; detail?: string; secs?: number }
  | { type: 'skip'; task: WriteTaskId; detail: string };

export interface WriteJob {
  osName: string;
  version: string;
  url: string;
  sha256: string;
  size: number;
  device: string;
  driveName: string;
  files: BootFiles;
  /** Save the image file here instead of writing a drive. */
  saveTo?: string;
}

/** "0:21 left" from bytes done, total and speed. */
export function timeLeft(done: number, total: number, bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0 || done >= total) return '';
  const s = Math.round((total - done) / bytesPerSec);
  if (s < 1) return '';
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')} left` : `${m}:${String(s % 60).padStart(2, '0')} left`;
}
