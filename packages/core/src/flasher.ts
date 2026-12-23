// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T7 · the flasher (docs/design-t7-flasher.md). Pure: what gets built for a board and which steps the Pi runs.
 *
 * Behaviour as RatOS (read, not copied): the board's firmware.config is the build seed, its USB serial is set to the
 * board id (so the board shows up as usb-Klipper_<chip>_<id>-if00), then olddefconfig + make. A toolboard is
 * <id>-t<n>, main board 2–4 <id>-b<n>. CAN builds and Katapult are our own code.
 *
 * The Pi side is RavenOS/scripts/ravenos-flash.sh (Q100 = 1): every step below is one call of it, in a work folder
 * the app fills with the seed files.
 */

export const CAN_BITRATES = [125000, 250000, 500000, 1000000] as const;
export type FlashCanBitrate = (typeof CAN_BITRATES)[number];

/** A board's CAN facts (from the makers' manuals, Raven additions): Kconfig pin name, bridge, Katapult offset / LED. */
export interface BoardCan {
  /** RX then TX: STM32 "PB0_PB1", RP2040 "gpio1_gpio0" (Q574). */
  pins: string;
  bridge?: boolean;
  katapultOffset?: '1000' | '2000' | '4000' | '8000' | '20000';
  katapultLed?: string;
  /** Leaves the maker with Katapult on it, waiting on CAN at this bitrate: no USB and no button for the first flash. */
  shipped?: FlashCanBitrate;
}

/**
 * Which copy of the board: a toolboard by tool number, main board 2–4 by board number, else the main board.
 * Add-on boards (ViViD): mcuName = Klipper's section name ([mcu vivid], [mcu buffer_2]), usbSerial = the unit's own
 * USB name (BTT's "vivid_<chip id>", read on the Pi; it never changes, so every unit keeps its name).
 */
export type FlashWho = { toolNumber?: 0 | 1; boardNumber?: 2 | 3 | 4; mcuName?: string; usbSerial?: string };

/** What the flasher needs to know about a board, from our library. */
export interface FlashBoard {
  /** Its folder in library/boards; can differ from the id. */
  folder: string;
  id: string;
  name: string;
  firmwareConfig: string;
  /** It can be flashed over its USB path. */
  usbFlash: boolean;
  /** The board data leaves it out of "flash every board after a Klipper update"; we don't (Q101), kept for information only. */
  noAutoFlash: boolean;
  dfu: boolean;
  isToolboard: boolean;
  isHost: boolean;
  can?: BoardCan;
  /** Board inside an MMU/MCU unit (library profile): the maker's USB name, e.g. "vivid" → vivid_<chip id>. */
  addonUsbName?: string;
}

type KatapultOffset = NonNullable<BoardCan['katapultOffset']>;
/** Where Katapult can start Klipper per chip family (Katapult's own Kconfig), its usual one first. Empty = no Katapult. */
export function katapultOffsets(chip?: string): KatapultOffset[] {
  if (/^stm32h7(?!50)/i.test(chip ?? '')) return ['20000'];
  if (/^stm32f[24]/i.test(chip ?? '')) return ['8000', '4000'];
  if (/^stm32(f0|f1|g0)/i.test(chip ?? '')) return ['2000', '1000'];
  if (/^stm32g4/i.test(chip ?? '')) return ['2000'];
  if (/^rp2040$/i.test(chip ?? '')) return ['4000'];
  return [];
}

/** The build settings are for an RP2040 (its exact Klipper name, not the family). */
const isRp2040 = (config: string) => /^CONFIG_MCU="rp2040"$/m.test(config);

/**
 * Every board on CAN gets Katapult (Q215). Where Klipper then starts: the offset in the board's data, else where the
 * board's own firmware already starts (so USB and CAN builds fit behind the same Katapult), else the chip's usual one.
 */
export function katapultStart(usbConfig: string, can: BoardCan): KatapultOffset | undefined {
  if (can.katapultOffset) return can.katapultOffset;
  const ok = katapultOffsets(isRp2040(usbConfig) ? 'rp2040' : /^CONFIG_MACH_(STM32[A-Z]\d[A-Z0-9]+)=y$/m.exec(usbConfig)?.[1]);
  const own = /^CONFIG_STM32_FLASH_START_([0-9A-F]+)=y$/m.exec(usbConfig)?.[1];
  return ok.find((o) => o === own) ?? ok[0];
}

const FOLDER = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const PINS = /^P[A-K]\d{1,2}_P[A-K]\d{1,2}(_REMAP)?$/;
/** RP2040: any two GPIOs can be the CAN pins (Klipper's range 0–29). */
const GPIO_PINS = /^gpio([12]?\d)_gpio([12]?\d)$/;
const OFFSETS = ['1000', '2000', '4000', '8000', '20000'];

function canOf(v: unknown): BoardCan | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const c = v as Record<string, unknown>;
  if (typeof c.pins !== 'string' || !(PINS.test(c.pins) || GPIO_PINS.test(c.pins))) return undefined;
  return {
    pins: c.pins,
    ...(c.bridge === true ? { bridge: true } : {}),
    ...(typeof c.katapultOffset === 'string' && OFFSETS.includes(c.katapultOffset) ? { katapultOffset: c.katapultOffset as BoardCan['katapultOffset'] } : {}),
    ...(typeof c.katapultLed === 'string' && /^P[A-K]\d{1,2}$/.test(c.katapultLed) ? { katapultLed: c.katapultLed } : {}),
    ...(CAN_BITRATES.includes(c.shipped as FlashCanBitrate) ? { shipped: c.shipped as FlashCanBitrate } : {}),
  };
}

/** Setups saved before our own library (Q523 L5) name these boards by their old folder; ours is the board id. */
const OLD_FOLDERS = new Map([
  ['btt-sb-2209-10-rp2040', 'btt-sb-2209-10-rp'],
  ['btt-sb-2209-10-stm32', 'btt-sb-2209-10-stm'],
  ['btt-sb-2240-10-stm32', 'btt-sb-2240-10-stm'],
]);

/** The library folder a flash call names: the last part of the boardPath the screens pass ("/…/boards/btt-octopus-11/"). */
export function folderOfBoardPath(boardPath: string): string | undefined {
  const f = /\/([^/]+)\/?$/.exec(boardPath)?.[1];
  return f && FOLDER.test(f) ? OLD_FOLDERS.get(f) ?? f : undefined;
}

/** The board data files (path → text) → the board, or the reason it can't be flashed by us. */
export function flashBoardFromFiles(files: Record<string, string>, folder: string): FlashBoard {
  if (!FOLDER.test(folder)) throw new Error('Bad board folder.');
  const defText = files[`configuration/boards/${folder}/board-definition.json`];
  const fw = files[`configuration/boards/${folder}/firmware.config`];
  if (defText === undefined) throw new Error(`There’s no board “${folder}” in our library.`);
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(defText);
  } catch {
    throw new Error(`The library’s board-definition.json for ${folder} isn’t valid JSON.`);
  }
  const id = typeof d.id === 'string' && FOLDER.test(d.id) ? d.id : folder;
  const b = d;
  const name = typeof b.name === 'string' ? b.name : id;
  if (b.isHost === true) throw new Error(`${name} is the Pi itself: its Klipper part is built by the install script, not flashed.`);
  if (fw === undefined) throw new Error(`Our library has no firmware.config for ${name}.`);
  return {
    folder,
    id,
    name,
    firmwareConfig: fw,
    usbFlash: typeof b.flashScript === 'string' && b.flashScript !== '',
    noAutoFlash: b.disableAutoFlash === true,
    dfu: !!b.dfu && typeof b.dfu === 'object',
    isToolboard: b.isToolboard === true,
    isHost: false,
    ...(canOf(b.can) ? { can: canOf(b.can) } : {}),
    // A board inside an MMU/MCU unit (library profile): every unit keeps its own USB name <usbName>_<chip id>.
    ...(b.isAddonBoard === true && typeof b.usbName === 'string' && /^[a-z][a-z0-9]{0,30}$/.test(b.usbName) ? { addonUsbName: b.usbName } : {}),
  };
}

const MCU_NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** BTT's USB name for one unit: <prefix>_<chip id in hex>. */
export const addonSerialOk = (prefix: string, serial: string) => new RegExp(`^${prefix}_[0-9A-F]{8,32}$`).test(serial);

/** The USB serial the firmware carries: <id>, <id>-t<n> (toolboard), <id>-b<n> (main board 2–4); an add-on keeps its own. */
export function serialOf(board: Pick<FlashBoard, 'id' | 'addonUsbName'>, who: FlashWho = {}): string {
  if (board.addonUsbName) {
    if (!who.usbSerial || !addonSerialOk(board.addonUsbName, who.usbSerial)) throw new Error(`Which ${board.addonUsbName} unit isn’t known (its USB name ${board.addonUsbName}_<chip id>).`);
    return who.usbSerial;
  }
  if (who.toolNumber != null && who.boardNumber != null) throw new Error('A board is a toolboard or main board 2–4, not both.');
  if (who.toolNumber != null) return `${board.id}-t${who.toolNumber}`;
  if (who.boardNumber != null) return `${board.id}-b${who.boardNumber}`;
  return board.id;
}

/** Where the final .config is kept on the Pi (RavenOS/firmware/<role>.config), named after Klipper's section. */
export function roleOf(who: FlashWho = {}): string {
  if (who.mcuName != null) {
    if (!MCU_NAME.test(who.mcuName) || who.mcuName === 'mcu') throw new Error('Bad add-on board name.');
    return who.mcuName;
  }
  if (who.toolNumber != null) return `toolboard_t${who.toolNumber}`;
  if (who.boardNumber != null) return `mcu_b${who.boardNumber}`;
  return 'mcu';
}

/**
 * Which USB unit an add-on's Klipper section talks to. `sectionTarget` = where its serial: path really points (realpath on
 * the Pi, '' when the section isn't in the config yet); `byId` = /dev/serial/by-id names with their real paths.
 * Not in the config yet: the only unit of that kind on USB (more than one can't be told apart, so it asks for Save first).
 */
export function addonUsbSerial(prefix: string, sectionTarget: string, byId: { name: string; real: string }[]): string {
  const units = byId
    .map((d) => ({ ...d, serial: new RegExp(`^usb-Klipper_[a-z0-9]+_(${prefix}_[0-9A-F]{8,32})-if00$`).exec(d.name)?.[1] }))
    .filter((d): d is { name: string; real: string; serial: string } => !!d.serial);
  if (sectionTarget) {
    const hit = units.find((u) => u.real === sectionTarget);
    if (hit) return hit.serial;
    throw new Error(`The ${prefix} in the printer’s config isn’t on the Pi’s USB running Klipper. Check its USB cable and power.`);
  }
  if (units.length === 1) return units[0]!.serial;
  if (!units.length) throw new Error(`No ${prefix} on the Pi’s USB running Klipper. BTT’s firmware names it ${prefix}_<chip id>; check its USB cable and power.`);
  throw new Error(`${units.length} units named ${prefix}_… are on the Pi’s USB and the printer’s config doesn’t say which is which yet. Save the configuration first, then flash.`);
}

const lines = (cfg: string) => cfg.split('\n').map((l) => l.trimEnd());

/** The USB build: the board's firmware.config with its USB serial set to this copy's name (only where it has one). */
export function usbFirmwareConfig(board: Pick<FlashBoard, 'id' | 'firmwareConfig' | 'addonUsbName'>, who: FlashWho = {}): string {
  const serial = serialOf(board, who);
  return lines(board.firmwareConfig)
    .map((l) => (/^CONFIG_USB_SERIAL_NUMBER=".+"$/.test(l) ? `CONFIG_USB_SERIAL_NUMBER="${serial}"` : l))
    .join('\n');
}

/** Klipper's Kconfig symbol for "this board talks CAN on these pins". PA11/PA12 variants have no menu prefix. */
export const commSymbol = (pins: string, bridge?: boolean): string[] => {
  const gpio = GPIO_PINS.exec(pins);
  if (gpio) {
    if (bridge) throw new Error('An RP2040 can’t be flashed as the USB-to-CAN bridge by this app.');
    return ['CONFIG_RPXXXX_CANBUS=y', `CONFIG_RPXXXX_CANBUS_GPIO_RX=${gpio[1]}`, `CONFIG_RPXXXX_CANBUS_GPIO_TX=${gpio[2]}`];
  }
  if (bridge) return ['CONFIG_STM32_USBCANBUS_PA11_PA12=y', `CONFIG_STM32_CMENU_CANBUS_${pins}=y`];
  return /^PA11_P/.test(pins) ? [`CONFIG_STM32_CANBUS_${pins}=y`] : [`CONFIG_STM32_MMENU_CANBUS_${pins}=y`];
};

/**
 * Klipper's .config seed for this board on CAN. Keeps the board's own settings (chip, clock, bootloader offset, pins
 * at startup), swaps the USB interface for CAN, sets the bitrate, and moves the start to Katapult's offset when the
 * board gets Katapult (also on the USB-to-CAN bridge).
 */
export function canFirmwareConfig(usbConfig: string, can: BoardCan, bitrate: FlashCanBitrate, withKatapult: boolean): string {
  const drop = [
    /^#? ?CONFIG_STM32_USB_/,
    /^#? ?CONFIG_STM32_(MMENU_|CMENU_|USBCAN)?CANBUS_/,
    /^#? ?CONFIG_STM32_SERIAL_/,
    /^#? ?CONFIG_(USBSERIAL|USBCANBUS|CANSERIAL|CANBUS|SERIAL)[= ]/,
    /^#? ?CONFIG_CANBUS_FREQUENCY/,
    /^#? ?CONFIG_USB_SERIAL_NUMBER/,
    /^#? ?CONFIG_USB_(VENDOR|DEVICE)_ID/,
  ];
  if (withKatapult) drop.push(/^#? ?CONFIG_STM32_FLASH_START_/, /^CONFIG_FLASH_START=/, /^CONFIG_FLASH_APPLICATION_ADDRESS=/);
  if (isRp2040(usbConfig)) {
    drop.push(/^#? ?CONFIG_RPXXXX_(USB|CANBUS|USBCANBUS|SERIAL)(_|\b)/, /^CONFIG_USB=/);
    if (withKatapult) drop.push(/^#? ?CONFIG_RPXXXX_(FLASH_START_|HAVE_BOOTLOADER\b)/, /^#? ?CONFIG_RP2040_(HAVE_STAGE2|FLASH_|STAGE2_)/);
  }
  const kept = lines(usbConfig).filter((l) => !drop.some((r) => r.test(l)));
  const add = [...commSymbol(can.pins, can.bridge), `CONFIG_CANBUS_FREQUENCY=${bitrate}`];
  if (can.bridge) add.push('CONFIG_USB_SERIAL_NUMBER_CHIPID=y');
  if (withKatapult) {
    const start = katapultStart(usbConfig, can);
    if (!start) throw new Error('There’s no Katapult for this board’s chip.');
    add.push(isRp2040(usbConfig) ? `CONFIG_RPXXXX_FLASH_START_${start}=y` : `CONFIG_STM32_FLASH_START_${start}=y`, ...(isRp2040(usbConfig) ? ['CONFIG_RPXXXX_HAVE_BOOTLOADER=y'] : []));
  }
  return [...kept, '', '# Raven 3D Tech: CAN', ...add, ''].join('\n');
}

const chipLines = (usbConfig: string) =>
  lines(usbConfig).filter((l) => /^CONFIG_MACH_STM32[A-Z0-9]+=y$/.test(l) || /^CONFIG_MACH_STM32=y$/.test(l) || /^CONFIG_STM32_CLOCK_REF_[A-Z0-9]+=y$/.test(l));

/** Katapult's .config seed: same chip and clock as the board, CAN pins, bitrate, application offset, double-reset entry. */
export function katapultConfig(usbConfig: string, can: BoardCan, bitrate: FlashCanBitrate): string {
  if (can.bridge) throw new Error('The USB-to-CAN bridge’s Katapult talks USB; the Pi makes it (ravenos-flash.sh flash-bridge).');
  const start = katapultStart(usbConfig, can);
  if (!start) throw new Error('There’s no Katapult for this board’s chip.');
  if (isRp2040(usbConfig))
    return [
      'CONFIG_LOW_LEVEL_OPTIONS=y',
      'CONFIG_MACH_RPXXXX=y',
      'CONFIG_MACH_RP2040=y',
      ...commSymbol(can.pins),
      `CONFIG_CANBUS_FREQUENCY=${bitrate}`,
      'CONFIG_ENABLE_DOUBLE_RESET=y',
      '',
    ].join('\n');
  const chip = chipLines(usbConfig);
  if (!chip.some((l) => /^CONFIG_MACH_STM32[A-Z0-9]+=y$/.test(l) && l !== 'CONFIG_MACH_STM32=y')) {
    throw new Error('The board’s firmware.config names no STM32 chip; Katapult is only built for STM32 and RP2040 boards here.');
  }
  return [
    'CONFIG_LOW_LEVEL_OPTIONS=y',
    ...chip,
    ...commSymbol(can.pins),
    `CONFIG_STM32_APP_START_${start}=y`,
    `CONFIG_CANBUS_FREQUENCY=${bitrate}`,
    'CONFIG_ENABLE_DOUBLE_RESET=y',
    ...(can.katapultLed ? ['CONFIG_ENABLE_LED=y', `CONFIG_STATUS_LED_PIN="${can.katapultLed}"`] : []),
    '',
  ].join('\n');
}

/** Klipper's application start after Katapult, as dfu-util wants it ("0x08002000"). */
export const katapultAppAddress = (offset: NonNullable<BoardCan['katapultOffset']>) => '0x' + (0x08000000 + parseInt(offset, 16)).toString(16).padStart(8, '0');

/** Katapult's `flashtool.py -q` / Klipper's canbus_query.py output → the nodes it found. */
export function parseCanQuery(out: string): { uuid: string; application: string }[] {
  const found: { uuid: string; application: string }[] = [];
  for (const l of out.split('\n')) {
    if (/provided UUID/i.test(l)) continue; // flashtool's mismatch message, not a node list
    const m = /(?:Detected UUID|Found canbus_uuid)[=:]\s*([0-9a-f]{12})(?:,\s*Application:\s*(\w+))?/i.exec(l);
    if (m) found.push({ uuid: m[1]!.toLowerCase(), application: m[2] ?? 'Klipper' });
  }
  return found;
}

/** `ip -details -json link show <iface>` → there or not, up, bitrate. */
export function parseCanLink(json: string): { exists: boolean; up: boolean; bitrate: number | null } {
  try {
    const link = JSON.parse(json)?.[0];
    if (!link) return { exists: false, up: false, bitrate: null };
    const br = link?.linkinfo?.info_data?.bittiming?.bitrate;
    return { exists: true, up: Array.isArray(link.flags) && link.flags.includes('UP'), bitrate: typeof br === 'number' ? br : null };
  } catch {
    return { exists: false, up: false, bitrate: null };
  }
}

/**
 * The bitrate set up for a CAN interface that isn't there yet (design-comms-mode §3): from ifupdown
 * (/etc/network/interfaces.d/<iface>: "bitrate 1000000") or systemd-networkd (*.network with Name=<iface> or can*, BitRate=).
 */
export function configuredCanBitrate(iface: string, ifupdown: string, networkd: string[]): number | null {
  const m = /^\s*bitrate\s+(\d+)/m.exec(ifupdown);
  if (m) return Number(m[1]);
  for (const t of networkd) {
    // Name= takes several names and wildcards; our own image writes can*.
    const names = /^\s*Name\s*=\s*(.+?)\s*$/m.exec(t)?.[1]?.split(/\s+/) ?? [];
    if (!names.some((n) => n === iface || (/^[\w]+\*$/.test(n) && iface.startsWith(n.slice(0, -1))))) continue;
    const b = /^\s*BitRate\s*=\s*(\d+)\s*([kKmM]?)/m.exec(t);
    if (b) return Number(b[1]) * (b[2]!.toLowerCase() === 'k' ? 1000 : b[2]!.toLowerCase() === 'm' ? 1000000 : 1);
  }
  return null;
}

/** One flash, as the screens ask for it (core prep.ts FlashRequest, plus the board). */
export interface FlashJob {
  method: 'auto' | 'dfu' | 'can' | 'sd';
  who?: FlashWho;
  canBitrate?: FlashCanBitrate;
  bridge?: boolean;
  uuid?: string;
  /** Method "can" without a UUID: the one new board waiting in Katapult on the bus (found by the app right before the flash). */
  findUuid?: boolean;
  iface?: string;
}

/** What the app sends to the Pi for one flash: seed files for the work folder, then ravenos-flash.sh calls in order. */
export interface FlashPlan {
  serial: string;
  role: string;
  /** File name in the work folder → text. */
  files: Record<string, string>;
  /**
   * Each entry = the arguments of one ravenos-flash.sh call; "@DIR" stands for the work folder, "@UUID" for the new board
   * waiting in Katapult on the CAN bus, which the app looks for before that step.
   */
  steps: string[][];
  /** The firmware file the build leaves in <work>/out/ (SD card: downloaded). */
  firmwareFile: string;
}

const UUID = /^[0-9a-f]{12}$/;
const IFACE = /^can[0-9]$/;

/** Builds the plan, refusing what the board's data can't do. */
export function flashPlan(board: FlashBoard, job: FlashJob): FlashPlan {
  const who = job.who ?? {};
  const serial = serialOf(board, who);
  const role = roleOf(who);
  if (board.addonUsbName && (job.method !== 'auto' || job.canBitrate !== undefined)) throw new Error(`${board.name} is flashed over USB only (through the Katapult bootloader BTT ships on it).`);
  if (board.addonUsbName && who.mcuName == null) throw new Error(`Which Klipper section ${board.name} belongs to isn’t known.`);
  if (who.toolNumber != null && !board.isToolboard) throw new Error(`${board.name} is not a toolboard, so it can't be flashed for tool T${who.toolNumber}.`);
  if (job.canBitrate !== undefined && !CAN_BITRATES.includes(job.canBitrate)) throw new Error('Bad CAN bitrate.');
  const iface = job.iface ?? 'can0';
  if (!IFACE.test(iface)) throw new Error('Bad CAN interface.');
  const onCan = job.canBitrate !== undefined;
  const can = onCan ? (board.can ? (job.bridge ? { ...board.can, bridge: true } : board.can) : null) : null;
  if (onCan && !can) throw new Error(`${board.name} has no CAN data yet (pins from its manual), so it can't be built for CAN.`);
  const start = can ? katapultStart(board.firmwareConfig, can) : undefined;
  // The SD card goes through the maker's bootloader, so that build never starts behind Katapult.
  const seed = can ? canFirmwareConfig(board.firmwareConfig, can, job.canBitrate!, job.method !== 'sd' && !!start) : usbFirmwareConfig(board, who);
  const files: Record<string, string> = { 'seed.config': seed };
  const build = ['build', '@DIR'];
  const firmwareFile = firmwareFileOf(seed);

  switch (job.method) {
    case 'auto':
      if (onCan && !start) throw new Error(`There’s no Katapult for the ${board.name}’s chip; use DFU mode or an SD card for CAN.`);
      if (job.uuid !== undefined && !UUID.test(job.uuid)) throw new Error('Bad CAN UUID.');
      // Already the bridge: asked for its bootloader over CAN, written over its USB cable.
      if (can?.bridge && job.uuid) return { serial, role, files, steps: [build, ['flash-bridge', '@DIR', role, 'can', iface, job.uuid]], firmwareFile };
      // Running Klipper (that's what 'auto' means): STM32 / RP2040 go to their update mode by software, flash.sh or not.
      if (!board.usbFlash && !/^CONFIG_MACH_(STM32|RP2040)=y$/m.test(board.firmwareConfig)) throw new Error(`${board.name} does not support automatic flashing over USB; use DFU mode or an SD card.`);
      if (can?.bridge) return { serial, role, files, steps: [build, ['flash-bridge', '@DIR', role, 'usb', serial]], firmwareFile };
      if (can && isRp2040(board.firmwareConfig)) throw new Error(`The ${board.name} goes to CAN in BOOT mode (BOOT button + USB), not by itself.`);
      if (can) {
        files['katapult.seed'] = katapultConfig(board.firmwareConfig, can, job.canBitrate!);
        return { serial, role, files, steps: [build, ['build-katapult', '@DIR'], ['to-dfu', serial], ['dfu-katapult', '@DIR', katapultAppAddress(start!), role]], firmwareFile };
      }
      return { serial, role, files, steps: [build, ['flash-usb', '@DIR', serial, role]], firmwareFile };
    case 'dfu':
      if (!board.dfu) throw new Error(`${board.name} does not support DFU mode.`);
      if (!onCan) return { serial, role, files, steps: [build, ['flash-dfu', '@DIR', serial, role]], firmwareFile };
      if (start && can!.bridge) return { serial, role, files, steps: [build, ['flash-bridge', '@DIR', role, 'dfu']], firmwareFile };
      if (start) {
        files['katapult.seed'] = katapultConfig(board.firmwareConfig, can!, job.canBitrate!);
        // RP2040 (Q574): USB only puts Katapult on; Klipper follows over the CAN cable, once the board waits there.
        if (isRp2040(board.firmwareConfig))
          return { serial, role, files, steps: [build, ['build-katapult', '@DIR'], ['boot-katapult', '@DIR'], ['can-flash', '@DIR', iface, '@UUID', role]], firmwareFile };
        return { serial, role, files, steps: [build, ['build-katapult', '@DIR'], ['dfu-katapult', '@DIR', katapultAppAddress(start), role]], firmwareFile };
      }
      return { serial, role, files, steps: [build, ['dfu-klipper', '@DIR', role]], firmwareFile };
    case 'can':
      if (!onCan) throw new Error('Flashing over CAN needs the CAN bitrate.');
      if (job.uuid === undefined ? !job.findUuid : !UUID.test(job.uuid)) throw new Error('Bad CAN UUID.');
      if (can!.bridge) throw new Error(`${board.name} is the USB-to-CAN bridge: it’s flashed over its USB cable.`);
      if (!start) throw new Error(`There’s no Katapult for the ${board.name}’s chip; flash it in DFU mode or with an SD card.`);
      return { serial, role, files, steps: [build, ['can-flash', '@DIR', iface, job.uuid ?? '@UUID', role]], firmwareFile };
    case 'sd':
      return { serial, role, files, steps: [build], firmwareFile };
  }
}

/**
 * Build only, never a flash step: the Profiler's check of a board that isn't connected. A board inside a unit gets a
 * stand-in chip id in its USB name (same length as a real one), because no unit is asked for.
 */
export function buildCheckPlan(board: FlashBoard): FlashPlan {
  if (!board.addonUsbName) return flashPlan(board, { method: 'sd' });
  const serial = `${board.addonUsbName}_${'0'.repeat(24)}`;
  const seed = usbFirmwareConfig(board, { usbSerial: serial });
  return { serial, role: 'check', files: { 'seed.config': seed }, steps: [['build', '@DIR']], firmwareFile: firmwareFileOf(seed) };
}

/**
 * The file Klipper's build leaves in out/ for these build settings (Q569): AVR klipper.elf.hex, an RP2040 without a
 * bootloader only klipper.uf2 (src/rp2040/Makefile), every other chip klipper.bin.
 */
export function firmwareFileOf(seed: string): string {
  if (/^CONFIG_MACH_AVR=y$/m.test(seed)) return 'klipper.elf.hex';
  if (/^CONFIG_MACH_RP(2040|XXXX)=y$/m.test(seed) && !/^CONFIG_RPXXXX_HAVE_BOOTLOADER=y$/m.test(seed)) return 'klipper.uf2';
  return 'klipper.bin';
}

/** A step's arguments with the work folder (and the board found on the CAN bus) filled in. */
export const stepArgs = (step: string[], dir: string, uuid?: string) => step.map((a) => (a === '@DIR' ? dir : a === '@UUID' && uuid ? uuid : a));

/** Boards waiting in Katapult (CanBoot: its older name) on the CAN bus that aren't one of the known ones. */
export const waitingInKatapult = (nodes: { uuid: string; application: string }[], known: string[]) =>
  nodes.filter((n) => /^(katapult|canboot)/i.test(n.application) && !known.includes(n.uuid)).map((n) => n.uuid);
