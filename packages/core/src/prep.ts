// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7, inner step 4 · Board preparation = flashing every board with the Pi's Klipper
 * (DESIGN §2 step 7 "Inner step 4", mock-up `mockups/app.html#config` "Step 7 · 4").
 * Which boards, how each one talks (USB / CAN), which flashing methods it can do and which one it gets.
 * Priority (user 2026-12-04): Automatic → DFU / BOOT mode → SD card only if nothing else works.
 * What the flasher can do (EngineCaps) decides what's offered (rule 7: can't = greyed with the reason).
 */
import { boardTitle, chipLabel, isAddonSerial, waitingDevice, type ControllerRow, type LibraryBoard, type UnknownDevice } from './boards.js';
import { canCapable, onHead, type Head, type ToolRow, type WireMap } from './toolboards.js';
import { shortVersion as shortV } from './updates.js';
import { libraryMmuOf, unitMcu } from './mmu-profiles.js';

export type Method = 'auto' | 'can' | 'dfu' | 'boot' | 'sd';
export type Bus = 'USB' | 'CAN';
export const PRIO: Method[] = ['auto', 'can', 'dfu', 'boot', 'sd'];

export const METHOD_NAME: Record<Method, string> = {
  auto: 'Automatic · USB',
  can: 'Automatic · CAN',
  dfu: 'DFU mode · USB',
  boot: 'BOOT mode · USB',
  sd: 'SD card',
};
export const METHOD_TIP: Record<Method, string> = {
  auto: 'The board already runs Klipper: the Pi sends it into its bootloader and flashes it over USB. For CAN it also puts Katapult on. Nothing to do.',
  can: 'Flashed over the CAN cable with Katapult. Nothing to do.',
  dfu: 'You put the board into DFU mode once; the Pi flashes it over USB.',
  boot: 'RP2040: hold BOOT while plugging in USB; it shows up as a drive and gets flashed.',
  sd: 'The firmware file goes on a micro-SD card in the board; the board flashes itself at power-on.',
};
export const isManual = (m: Method) => m === 'dfu' || m === 'boot' || m === 'sd';

/** What the app can flash on this Pi (our flasher, T7). Without it (browser preview, no Pi): USB only, controller boards only. */
export interface EngineCaps {
  /** Katapult over CAN. */
  canFlash: boolean;
  /** Toolboards on their own, before the toolhead is set up. */
  toolboardFlash: boolean;
  /** A main board built as the USB-to-CAN bridge on request, not only boards marked bridge (design-comms-mode §3). */
  canBridge?: boolean;
  /** Main boards 2–4: extraControlboards + rails[].motorBoard, flashed by boardNumber. */
  extraBoards?: boolean;
}
export const BASE_CAPS: EngineCaps = { canFlash: false, toolboardFlash: false };

/** Klipper versions from Moonraker: the Pi's, and each MCU Klipper is connected to ("mcu", "toolboard_t0" …). */
export interface KlipperVersions {
  pi?: string;
  mcus: Record<string, string>;
  /** Asked from the board itself, by its USB name (<board id>, <id>-t0, <id>-b2), when Klipper isn't connected to it. */
  usb?: Record<string, string>;
}

/** "v0.13.0-699-gc707dd192" → "v0.13.0-699" (the same helper as the Updates check). */
const shortVersion = (v?: string) => shortV(v) ?? '';

export interface PrepBoard {
  key: string;
  board: LibraryBoard;
  name: string;
  role: 'main' | 'extra' | 'tool' | 'addon';
  head?: Head;
  /** Extra main boards: main board 2–4 ([mcu board2], USB serial <id>-b2). */
  number?: 2 | 3 | 4;
  /** Add-on boards: which picked unit (0 = the first) it belongs to. */
  unit?: number;
  /** Add-on boards: what it belongs to, e.g. "MMU · ViViD 1 · ViViD buffer". */
  addonRole?: string;
  /** A unit's main board: the unit whose photo it shows while it has none of its own. */
  picOf?: string;
  /** Add-on boards: Klipper's section name ([mcu vivid], [mcu buffer_2]); the flash keeps its settings under it. */
  mcu?: string;
  /** Why CAN is greyed, when the board talks USB only (e.g. "The ViViD talks to the Pi over USB."). */
  canWhy?: string;
  /** Where the scan found it (a board added from the library: where it will be plugged in). */
  found: Bus;
  /** What's on it now: Klipper on USB · Katapult + Klipper on CAN · nothing (new). */
  cur: 'usb' | 'can' | 'new';
  /** It's on the Pi's USB in its bootloader (Katapult / CanBoot): flashed over USB without DFU mode. */
  waiting?: boolean;
  /** Klipper version on it, when Klipper is connected to it. */
  now?: string;
  /** Add-on boards: the scan saw it on the Pi's USB (undefined = no scan to go by). */
  onUsb?: boolean;
  rp2040: boolean;
  sdSlot: boolean;
  canT: boolean;
  /** Its CAN UUID, when it was found on the CAN bus (or after it was flashed for CAN). */
  uuid?: string;
  /**
   * The bus it will talk on, from the comms mode (USB / CAN) or, in Mix, the board's own switch in Main controller /
   * Toolboards (design-comms-mode §2). Set = Board preparation follows it and doesn't offer its own choice.
   */
  want?: Bus;
}

/** In CAN mode the Pi has no CAN port: the main board is plugged in by USB and is the USB-to-CAN bridge (design-comms-mode §3). */
export const isBridge = (b: PrepBoard, bus: Bus) => bus === 'CAN' && (b.role === 'main' || !!b.board.can?.bridge);

export function roleLabel(b: PrepBoard): string {
  return b.role === 'main' ? 'Main board' : b.role === 'extra' ? 'Extra main board' : b.role === 'addon' ? (b.addonRole ?? 'Add-on') : `Toolboard · ${b.head}`;
}

/** The boards to flash: main board, extra MCUs, the toolboard on each toolhead (never the Pi's own host MCU). Unpicked boards are skipped. */
export function prepBoards(controllers: ControllerRow[], tools: ToolRow[], wire: WireMap, heads: Head[], versions: KlipperVersions, devices: UnknownDevice[] = []): PrepBoard[] {
  const out: PrepBoard[] = [];
  const ordered = [...controllers.filter((r) => r.role === 'main'), ...controllers.filter((r) => r.role === 'extra')];
  let extra = 1;
  for (const r of ordered) {
    if (!r.board) continue;
    const number = r.role === 'main' ? undefined : (Math.min(++extra, 4) as 2 | 3 | 4);
    out.push({
      ...(number ? { number } : {}),
      key: r.key,
      board: r.board,
      name: boardTitle(r.board),
      role: r.role === 'main' ? 'main' : 'extra',
      // Where it is now: on CAN only with a UUID under its role (config or a CAN flash); the row's bus is where it's going.
      found: r.uuid ? 'CAN' : 'USB',
      // (also a board added from the library, once it was flashed for CAN).
      cur: r.uuid ? 'can' : r.kind === 'added' || r.device?.waiting ? 'new' : 'usb',
      uuid: r.uuid,
      want: r.bus ?? 'USB',
      now: r.kind === 'added' ? undefined : versions.mcus[number ? `board${number}` : 'mcu'] ?? (r.uuid ? undefined : versions.usb?.[`${r.board.id}${number ? `-b${number}` : ''}`]),
      rp2040: r.board.chip === 'rp2040',
      sdSlot: true,
      // Main boards on CAN only with CAN facts from the maker's manual (Raven additions).
      canT: r.board.can != null,
      canWhy: r.board.can ? undefined : `There are no CAN pins for the ${boardTitle(r.board).replace(/^BTT /, '')} in the board data yet, so it talks USB.`,
    });
  }
  for (const h of heads) {
    if (wire[h] !== 'board') continue;
    const t = onHead(tools, h);
    if (!t?.board) continue;
    out.push({
      key: t.key,
      board: t.board,
      name: boardTitle(t.board),
      role: 'tool',
      head: h,
      found: t.uuid ? 'CAN' : t.kind === 'added' ? t.bus : 'USB',
      cur: t.uuid ? 'can' : t.kind === 'added' ? 'new' : 'usb',
      want: t.bus,
      now:
        t.kind === 'found'
          ? versions.mcus[`toolboard_${h.toLowerCase()}`] ?? (heads.length === 1 ? versions.mcus.toolboard : undefined) ?? (t.uuid ? undefined : versions.usb?.[`${t.board.id}-${h.toLowerCase()}`])
          : undefined,
      rp2040: t.board.chip === 'rp2040',
      sdSlot: false,
      canT: canCapable(t.board),
      uuid: t.uuid,
    });
  }
  const chips = out.filter((b) => b.cur === 'new').map((b) => b.board.chip);
  return out.map((b) => (b.cur === 'new' && waitingDevice(b.board.chip, devices, chips) ? { ...b, waiting: true } : b));
}

/** How a board talks by default: where it was found; a new toolboard goes on CAN when the Pi has a CAN bus and the board can. */
export function defaultBus(b: PrepBoard, canAvail: boolean): Bus {
  if (!canAvail || !b.canT) return 'USB';
  if (b.cur === 'new') return b.role === 'tool' ? 'CAN' : 'USB';
  return b.found;
}

export interface MethodPlan {
  /** Methods it can do, in priority order. */
  methods: Method[];
  /** Methods shown greyed, with the reason. */
  off: Partial<Record<Method, string>>;
  /** One sentence: why it gets this method. */
  why: string;
  /** Katapult goes on with this flash (first flash for CAN). */
  katapult: boolean;
  best?: Method;
}

/** RP2040 to CAN (Q574): USB and CAN can't be used at once, so it's Katapult over USB, then Klipper over the CAN cable. */
const RP_CAN = 'In BOOT mode the Pi puts Katapult on it over USB. Then you connect its CAN cable and power, and Klipper goes on over CAN by itself; from then on it updates over the CAN cable.';

/** Which methods a board can do for the bus it will talk on (DESIGN table "Now on the board → USB / CAN"), limited by what the engine can do. */
export function methodPlan(b: PrepBoard, bus: Bus, caps: EngineCaps, canBitrate?: number | null): MethodPlan {
  const dfu: Method = b.rp2040 ? 'boot' : 'dfu';
  const M = b.rp2040 ? 'BOOT' : 'DFU';
  const short = b.name.replace(/^BTT /, '');
  const off: Partial<Record<Method, string>> = {};
  if (!b.sdSlot) off.sd = `The ${short} has no SD card slot.`;
  let methods: Method[];
  let why: string;
  let katapult = false;
  let first: Method | undefined;
  const sd: Method[] = b.sdSlot ? ['sd'] : [];
  if (bus === 'USB') {
    if (b.cur === 'usb') {
      methods = ['auto', dfu, ...sd];
      why = 'Runs Klipper on USB, so the Pi flashes without user intervention.';
    } else if (b.cur === 'can') {
      methods = [dfu];
      off.auto = 'It talks CAN now, so the Pi can’t reach it by its USB name. After this flash it can.';
      why = `Moves from CAN to USB: plug its USB cable into the Pi, then one flash in ${M} mode.`;
    } else if (b.waiting) {
      methods = ['auto', dfu, ...sd];
      why = 'Waiting in its bootloader, so the Pi flashes it over USB without user intervention.';
    } else {
      methods = [dfu, ...sd];
      off.auto = 'Not running Klipper yet, so it can’t be sent to its bootloader. After this first flash it can.';
      why = `New board: the first flash needs ${M} mode${b.sdSlot ? ' or an SD card' : ''}; after that it updates over USB with no buttons.`;
    }
  } else {
    katapult = b.cur !== 'can';
    if (b.cur === 'can') {
      methods = ['can', dfu];
      why = 'Katapult is on it, so it’s flashed over the CAN cable. Nothing to do.';
    } else if (b.cur === 'usb') {
      methods = [...(b.rp2040 ? [] : (['auto'] as const)), dfu, ...sd];
      why = b.rp2040 ? RP_CAN : 'Moves from USB to CAN: the Pi puts Katapult + Klipper for CAN on it over USB without user intervention; from then on it updates over the CAN cable.';
    } else {
      methods = [dfu, ...sd];
      off.can = `Nothing on it yet, so the first flash is in ${M} mode over USB; it installs Katapult, then CAN from now on.`;
      why = `New board on CAN: one flash in ${M} mode over USB, with Katapult, then CAN from now on.`;
      if (b.rp2040) {
        // Also over CAN: Katapult may be on it already, from a flash the printer's power-off cut short.
        why = RP_CAN;
        methods = [dfu, 'can'];
        first = dfu;
        delete off.can;
      }
      const shipped = b.board.can?.shipped;
      if (shipped && shipped === canBitrate) {
        // Q574: e.g. the FLY-SHT36 V3 leaves the maker with Katapult on CAN.
        katapult = false;
        methods = ['can', dfu];
        first = 'can';
        why = `It comes with Katapult for CAN at ${shipped / 1000} kbit/s, so it’s flashed over the CAN cable right away. Connect its CAN cable and power; no USB, no button. If it isn’t found, use ${M} mode.`;
      } else if (shipped && canBitrate) {
        why = `It comes with Katapult at ${shipped / 1000} kbit/s, but your CAN bus runs at ${canBitrate / 1000} kbit/s, so it gets ours first. ${why}`;
      }
    }
    if (isBridge(b, bus)) {
      // Klipper on USB, CAN out to the toolboards: always written over its USB cable, through Katapult.
      katapult = true;
      methods = b.cur === 'new' ? [dfu, ...sd] : b.cur === 'can' ? ['auto', dfu] : ['auto', dfu, ...sd];
      delete off.can;
      if (b.cur === 'new') off.auto = 'Not running Klipper yet, so it can’t be sent to its bootloader. After this first flash it can.';
      const how =
        b.cur === 'new'
          ? `New board: one flash in ${M} mode over USB puts Katapult + Klipper on it; later updates need no buttons.`
          : b.cur === 'can'
            ? 'Already the bridge: updated over its USB cable without user intervention. Katapult goes on too if it isn’t there yet.'
            : 'Moves to CAN: the Pi puts Katapult + Klipper on it over USB without user intervention.';
      why = `${how} It stays plugged into the Pi by USB as the USB-to-CAN bridge; the toolboards hang off its CAN port.`;
    }
  }
  // What the flasher can't do: greyed with the reason, never pretended.
  const block = (m: Method, reason: string) => {
    if (methods.includes(m)) {
      methods = methods.filter((x) => x !== m);
      off[m] = reason;
    }
  };
  // A unit's board is only flashed over USB, through the bootloader its maker ships (flashPlan refuses the rest).
  if (b.role === 'addon') {
    block(dfu, `The ${short} is flashed over USB only, through its maker’s bootloader.`);
    // Flash only when the board is on the Pi's USB (user 2026-12-18): greyed with the reason until then.
    if (b.onUsb === false) {
      why = 'Plug it into the Pi’s USB and power it, then scan again in Main controller.';
      for (const m of [...methods]) block(m, `Not found on the Pi’s USB. ${why}`);
    }
  }
  if (b.role === 'addon' && !b.board.path) {
    const r = `The app’s board library has no flash data for the ${short}, so it can’t flash it. The library usually just hasn’t loaded: check this PC’s internet connection and restart the app.`;
    for (const m of [...methods]) block(m, r);
    why = r;
  }
  // A board already running Klipper on USB is sent to its update mode by software (STM32 / RP2040), whatever the board
  // data says: "no automatic flashing" (e.g. Octopus Pro F429) only holds for the first flash (2026-12-16, user).
  const reboots = (b.cur === 'usb' || b.waiting) && /^(stm32|rp2040)/i.test(b.board.chip ?? '');
  if (!b.board.autoFlash && !reboots) block('auto', 'This board can’t be flashed automatically; use DFU mode or an SD card.');
  if (!caps.canFlash) {
    block('can', 'Flashing over CAN (Katapult) isn’t available here.');
    if (bus === 'CAN') {
      block('auto', 'Flashing for CAN isn’t available here.');
      katapult = false;
      why = 'Flashing for CAN isn’t available here; set it to USB to flash it now.';
    }
  }
  // CAN needs the board's CAN facts (from its manual), Katapult for flashing over the cable, and the Pi's bitrate.
  if (isBridge(b, bus) && !b.board.can?.bridge && caps.canFlash && !caps.canBridge) {
    const r = `The ${short} can’t be built as the USB-to-CAN bridge here.`;
    for (const m of [...methods]) block(m, r);
    why = r;
  }
  if (bus === 'CAN' && caps.canFlash) {
    const can = b.board.can;
    if (!can) {
      const r = `There are no CAN pins for the ${short} in the board data yet, so it can only be built for USB.`;
      for (const m of [...methods]) block(m, r);
      why = r;
      katapult = false;
    } else {
      if (!can.katapult) {
        const r = `There’s no Katapult for the ${short}’s chip, so it’s flashed in ${M} mode${b.sdSlot ? ' or with an SD card' : ''}.`;
        block('auto', r);
        block('can', r);
        why = r;
        katapult = false;
      }
      if (b.cur === 'can' && !b.uuid && !isBridge(b, bus)) block('can', 'Its CAN UUID isn’t known yet: scan again in Toolboards & connection.');
      if (canBitrate == null) {
        const r = 'The Pi’s CAN bus has no bitrate yet (step 2 sets it up), and the firmware has to match it.';
        for (const m of [...methods]) block(m, r);
        why = r;
      }
    }
  }
  if (b.role === 'tool' && !caps.toolboardFlash) {
    const r = 'A toolboard can’t be flashed here.';
    for (const m of [...methods]) block(m, r);
    why = r;
  }
  if (!b.board.path) for (const m of [...methods]) block(m, 'The library has no build files for this board.');
  return { methods, off, why, katapult, best: first && methods.includes(first) ? first : PRIO.find((m) => methods.includes(m)) };
}

/** The firmware line: "Klipper v0.12.0-85 on USB" / "nothing yet". */
export function nowLine(b: PrepBoard): string {
  if (b.waiting) return 'waiting in its bootloader';
  if (b.cur === 'new') return 'nothing yet';
  if (b.onUsb === false) return 'not found on the Pi’s USB';
  const v = shortVersion(b.now);
  const can = b.role === 'main' || b.board.can?.bridge ? ' · USB-to-CAN bridge' : ' · Katapult, on CAN';
  return `${v ? `Klipper ${v}` : 'Klipper'}${b.cur === 'can' ? can : ' on USB'}${v ? '' : ' (its version couldn’t be read)'}`;
}

/**
 * The finished flashes that still count: one done for USB doesn't when the board now has to talk CAN, or the other way
 * round (its firmware is built for one of them). A flash saved without its bus was for USB.
 */
export function flashesForBus<T extends { st: string; bus?: Bus }>(state: Record<string, T>, boards: Pick<PrepBoard, 'key' | 'want'>[]): Record<string, T> {
  const moved = new Set(boards.filter((b) => b.want && state[b.key]?.st === 'done' && (state[b.key]!.bus ?? 'USB') !== b.want).map((b) => b.key));
  return moved.size ? Object.fromEntries(Object.entries(state).filter(([k]) => !moved.has(k))) : state;
}

/** Same Klipper as the Pi already. */
export const upToDate = (b: PrepBoard, v: KlipperVersions) => !!b.now && !!v.pi && shortVersion(b.now) === shortVersion(v.pi);

/** Toolboards: the tool number in its USB name (-t0 / -t1); other boards: none. */
export function toolNumberOf(b: PrepBoard): 0 | 1 | undefined {
  return b.role === 'tool' ? (b.head === 'T1' ? 1 : 0) : undefined;
}

/** Which board the flasher builds / looks for: a toolboard by tool number, main board 2–4 by board number, else the main board. */
export type BoardWho = { toolNumber?: 0 | 1; boardNumber?: 2 | 3 | 4; mcuName?: string };
export function boardWho(b: PrepBoard): BoardWho {
  if (b.role === 'addon') return b.mcu ? { mcuName: b.mcu } : {};
  const t = toolNumberOf(b);
  return t !== undefined ? { toolNumber: t } : b.role === 'extra' && b.number ? { boardNumber: b.number } : {};
}

/** What the app asks the flasher for one flash: the call and its settings (pure, so it's tested without a Pi). */
export interface FlashRequest {
  method: 'auto' | 'dfu' | 'can';
  toolNumber?: 0 | 1;
  /** Main board 2–4: its USB name is <id>-b<n>. */
  boardNumber?: 2 | 3 | 4;
  /** Add-on boards: Klipper's section name (the unit's USB name is looked up on the Pi). */
  mcuName?: string;
  /** Build for CAN at this bitrate (DFU / SD card for CAN, or flashing over CAN). */
  canBitrate?: number;
  uuid?: string;
  /** Flashed for CAN in DFU mode: look on the CAN bus afterwards for the board's new UUID. */
  findUuid?: boolean;
  /** Build it as the USB-to-CAN bridge (main board in CAN mode). */
  bridge?: boolean;
  /** UUIDs that already belong to other boards: never taken as this board's new UUID (they answer again when a bridge restarts). */
  skip?: string[];
}
export function flashRequest(b: PrepBoard, m: Method, bus: Bus, canBitrate?: number | null, known: (string | undefined)[] = []): FlashRequest {
  const base = boardWho(b);
  const onCan = bus === 'CAN' && canBitrate != null;
  if (m === 'can') {
    if (b.uuid) return { ...base, method: 'can', canBitrate: canBitrate ?? undefined, uuid: b.uuid };
    const others = [...new Set(known.filter((u): u is string => !!u))];
    return { ...base, method: 'can', canBitrate: canBitrate ?? undefined, findUuid: true, ...(others.length ? { skip: others } : {}) };
  }
  if (m === 'dfu' || m === 'boot' || (m === 'auto' && onCan)) {
    const method = m === 'auto' ? ('auto' as const) : ('dfu' as const);
    if (!onCan) return { ...base, method };
    const bridge = isBridge(b, bus) && !b.board.can?.bridge ? { bridge: true } : {};
    // Already the bridge and running: it's asked by its UUID, which stays the same (it comes from the chip).
    if (method === 'auto' && b.cur === 'can' && b.uuid) return { ...base, method, canBitrate, uuid: b.uuid, ...bridge };
    const skip = [...new Set(known.filter((u): u is string => !!u && u !== b.uuid))];
    // The bridge is on the bus too (as [mcu] with canbus_uuid), so its UUID is read like a toolboard's.
    return { ...base, method, canBitrate, findUuid: true, ...bridge, ...(skip.length ? { skip } : {}) };
  }
  return { ...base, method: 'auto' };
}

/** The flasher's error → a short reason and its raw output. */
export function flashError(raw: string): { reason: string; output: string[] } {
  const text = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const i = text.indexOf(':');
  const reason = (i > 0 ? text.slice(0, i) : text.split('\n')[0] ?? text).trim();
  const lines = (i > 0 ? text.slice(i + 1) : '').split('\n').map((l) => l.trim()).filter(Boolean);
  const again = lines.findIndex((l, n) => n > 0 && l.startsWith(': ') && lines[0] && l.slice(2) === lines[0]);
  const output = (again > 0 ? lines.slice(0, again) : lines).filter((l) => !(/^(\/\S+ ?)+$/.test(l) && /(ratos|r3dtech)-configurator\/src/.test(l))); // pushd/popd noise
  // A board's /dev name is made by the Pi's USB rules, but only once they're applied (a Pi restart, or the install
  // script's udevadm trigger). 500 IDEX, 2026-12-06: the rules came in after the boards were plugged in.
  const noPath = /The path (\/dev\/\S+?) does not exist/.exec(text);
  if (noPath)
    return { reason: `The Pi hasn’t made the board’s name ${noPath[1]} yet. Restart the Pi once (Mainsail → power menu → Reboot), then press Flash again`, output };
  return { reason: reason || 'Flashing failed', output };
}

/** What gets built: from our board data (chip) and its firmware config, shown before anything is written. */
export function buildFacts(b: PrepBoard, bus: Bus, plan: MethodPlan, piVersion?: string, canBitrate?: number | null) {
  return {
    chip: b.board.chip ? (b.rp2040 ? 'rp2040' : `${b.board.chip}xx`) : 'per board definition',
    chipLabel: chipLabel(b.board.chip),
    link: bus === 'CAN' ? (canBitrate ? `CAN at ${canBitrate / 1000} kbit/s${isBridge(b, bus) ? ' (USB-to-CAN bridge)' : ''}` : 'CAN (bitrate from step 2)') : 'USB',
    katapult: plan.katapult,
    moves: bus !== b.found && b.cur !== 'new' ? `${b.found} → ${bus}` : undefined,
    klipper: piVersion ? `${shortVersion(piVersion)}, same as the Pi` : 'the Pi’s',
  };
}

/**
 * Boards the picked MMU/MCU units bring, flashed in Hardware & add-ons (decision 27). Everything comes from our library:
 * the unit's profile (library/mmus) names its boards and their Klipper names; each board is a library board profile
 * (kind "unit", isAddonBoard) with its build settings, flashed by our flasher like any board. Unit 2 gets <name>_2.
 */
export function addonPrepBoards(units: { type: string }[], versions: KlipperVersions, engineBoards: LibraryBoard[] = [], usbPaths?: string[]): PrepBoard[] {
  const out: PrepBoard[] = [];
  const seen = (b: LibraryBoard | undefined) => (b ? (usbPaths ?? []).filter((p) => isAddonSerial(p, [b])).length : 0);
  units.forEach((u, i) => {
    const k = libraryMmuOf(u.type);
    if (!k) return;
    const n = i + 1;
    for (const r of k.boards) {
      const b = engineBoards.find((x) => x.id === r.board && x.addon);
      // The board that carries the unit's own name is its main board, not the whole product.
      const isMain = b !== undefined && b.name === k.name;
      const name = b ? `${b.maker === 'BIGTREETECH' ? 'BTT' : b.maker} ${b.name}${isMain ? ' main board' : ''}` : r.board;
      const mcu = unitMcu(r.mcu, n);
      // The n-th unit that has this board needs the n-th such board on USB.
      const nth = units.slice(0, n).filter((x) => libraryMmuOf(x.type)?.boards.some((y) => y.board === r.board)).length;
      out.push({
        role: 'addon',
        found: 'USB' as Bus,
        cur: 'usb',
        rp2040: false,
        sdSlot: false,
        canT: false,
        canWhy: `${name} talks to the Pi over USB.`,
        key: `${k.id}${n}-${r.mcu}`,
        unit: i,
        board: b ?? { id: r.board, name: r.board, maker: k.maker, drivers: 0, toolboard: false, voltages: [], autoFlash: false, hasImage: false, detected: false, addon: true },
        name,
        addonRole: `MMU · ${k.name} ${n}${k.boards.length > 1 ? ` · ${isMain ? 'main board' : (b?.name ?? r.board)}` : ''}`,
        ...(isMain ? { picOf: k.id } : {}),
        mcu,
        now: versions.mcus[mcu],
        ...(usbPaths ? { onUsb: versions.mcus[mcu] !== undefined || seen(b) >= nth } : {}),
      });
    }
  });
  return out;
}
