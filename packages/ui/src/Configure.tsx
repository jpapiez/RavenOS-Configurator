// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type LibraryFailure,
  KINEMATICS_LABEL,
  brandsOf,
  shownPrinters,
  familiesOf,
  printerDetail,
  searchLibrary,
  boardTitle,
  driverPlan,
  motionDriversOf,
  mergeRows,
  rowsFromScan,
  busFor,
  detectCommsMode,
  mcuLinks,
  uuidOfRole,
  type CommsMode,
  type CommsDetect,
  type McuLink,
  defaultWires,
  headsOf,
  mergeToolRows,
  onHead,
  toolboardsOf,
  toolRowsFromScan,
  toolTitle,
  flashesForBus,
  freshBoards,
  prepBoards,
  fitToLists,
  fromPrinterDefaults,
  listQueryConfig,
  type HwContext,
  type HwLists,
  type HwState,
  type Bus,
  type EngineCaps,
  type KlipperVersions,
  type ToolRow,
  type ToolScan,
  type WireMap,
  type BoardScan,
  type ControllerRow,
  type LibraryBoard,
  type Brand,
  type LibraryPrinter,
  type PairedPrinter,
  motorsFromDefaults,
  renameMotors,
  moveSlotNames,
  SLOT_NAMES,
  type SlotMove,
  type Motor,
  type MotionBoard,
  addMmu,
  addonPrepBoards,
  emptyAddons,
  mmuKind,
  knownMmus,
  normAddons,
  mmuRows,
  willInstall,
  willRemove,
  type AddonState,
  type MmuType,
  errorText,
  saveLists,
  ownIncludes,
  type RavenSaveState,
  type ConfigFile,
  pt1000Warning,
  parseMotorDb,
  type AutotuneDb,
  linkedAddons,
  type BlockNote,
  type BuildCheck,
  checksKey,
  type OwnCheck,
  zDrivesFor,
  defaultSockets,
  guideOf,
  guideName,
  guideSlots,
  guidePinsOn,
  handEdited,
  motorMapLabel,
  withSockets,
  type KlipperConfig,
  type MotorMap,
} from '@r3dtech/core';
import type { Connected } from './FirstBoot';
import { DISCORD, GITHUB_REQUESTS } from './links';
import type { Host } from './host';
import { STEP_COUNT, stepOf } from './steps';
import { SIM_PRINTER } from './Updates';
import { drawPrinter } from './drawPrinter';
import { ControllerStep, SideFound } from './ControllerStep';
import { ToolStep, SideTools } from './ToolStep';
import { PrepStep, boardBus, boardReady, type FlashMap } from './PrepStep';
import { HardwareStep } from './HardwareStep';
import { AddonFlash } from './AddonsPanel';
import { AccessoriesStep, ExtrasStep } from './AccessoriesStep';
import { SummaryStep, type AddonRow, type SaveState } from './SummaryStep';

/**
 * Step 7 · Hardware configuration: OUR configurator (DESIGN decision 54, mock-up `mockups/app.html#config`).
 * Everything is worked out in the app, from our library and what Moonraker on the Pi answers.
 */
interface Props {
  host: Host;
  connected: Connected | null;
  onBack(): void;
  onNext(): void;
  /** "Rebuild" in the USB → CAN question: back to step 1 for a new image. */
  onRebuild?(): void;
  /** Q328: built and written by this app (a new install): the save keeps no backup copies. */
  newInstall?: boolean;
  /** User 2026-12-12: "Start a new build" chosen → don't load step 9 settings saved by an earlier build (PC or Pi), no printer guess either. */
  freshBuild?: boolean;
}

// Printers whose step 9 progress this app run saved itself: leaving step 9 and coming back (or "Start over") still restores those.
const savedThisRun = new Set<string>();

const INNER = ['Printer', 'Main controller', 'Toolboards & connection', 'Board preparation', 'Hardware', 'Accessories', 'Extras & settings', 'Summary'] as const;
/** Inner step of the Summary (Q516/Q529: Accessories + Extras & settings made it 8 steps). */
const SUMMARY = INNER.length - 1;

// Brand logos (mock-up assets, sources in assets/brands/SOURCES.md): "Rat Rig" → rat-rig, "Voron Design" → voron.
// Photos of printers that aren't in the library yet (sources in assets/printers/SOURCES.md); the others' come from library/printers.
const PHOTOS = import.meta.glob('./assets/printers/*.{png,webp,jpg}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const photoOf = (p: LibraryPrinter) => (p.img ? PHOTOS[`./assets/printers/${p.img}`] : undefined);
const LOGOS = import.meta.glob('./assets/brands/*.{png,svg}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
function logoOf(brand: string): string | undefined {
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const first = slug.split('-')[0];
  const find = (s: string) => Object.entries(LOGOS).find(([k]) => k.endsWith(`/${s}.png`) || k.endsWith(`/${s}.svg`))?.[1];
  return find(slug) ?? (first ? find(first) : undefined);
}

export interface Picked {
  printer: LibraryPrinter;
  size: string;
}

/** Step 9. "Start over" remounts it fresh (its saved progress cleared first). */
export function Configure(p: Props) {
  const [nonce, setNonce] = useState(0);
  return <ConfigureInner key={nonce} {...p} onStartOver={() => setNonce((n) => n + 1)} />;
}

/** Q22 (user 2026-12-06): what step 9 keeps per printer, so leaving it (step 10, an app restart) loses nothing. */
interface Progress {
  v: 1;
  /** Number of inner steps when saved (8 since Q516); missing = the old 7-step layout. */
  steps?: number;
  savedAt: string;
  pick: { id: string; size: string };
  inner: number;
  reached: number;
  rows: ControllerRow[];
  trows: ToolRow[];
  wire: WireMap;
  prepBus: Record<string, Bus>;
  flashSt: FlashMap;
  hw: HwState | null;
  hwRails: unknown;
  motors: Motor[] | null;
  motorsKey: string;
  /** Where the motors' sockets came from; missing with motors = saved before maps were kept (the board's default map). */
  motorMap?: MotorMap;
  /** The config keeps the build guide's pins after a socket edit by hand (core guidePinsOn); missing = by the map. */
  guidePins?: boolean;
  /** Q575: SLOT_NAMES when the motors' slots use our library's names; missing = saved before that. */
  slotNames?: number;
  addons: AddonState;
}
function progressOk(d: unknown): d is Progress {
  const x = d as Progress | null;
  return !!x && x.v === 1 && typeof x.pick?.id === 'string' && Array.isArray(x.rows) && Array.isArray(x.trows) && typeof x.inner === 'number';
}
/** Only finished flashes are kept (a flash can't continue after a restart); their log is trimmed. */
const keepFlash = (m: FlashMap): FlashMap =>
  Object.fromEntries(Object.entries(m).filter(([, f]) => f.st === 'done').map(([k, f]) => [k, { ...f, log: f.log.slice(-20) }]));

function ConfigureInner({ host, connected, onBack, onNext, onRebuild, newInstall, freshBuild, onStartOver }: Props & { onStartOver(): void }) {
  const sim = host.pi.simulated;
  const [piRaw, setPi] = useState<PairedPrinter | null | undefined>(connected?.printer ?? (sim ? SIM_PRINTER : undefined));
  // Saved progress is read before anything talks to the Pi, so the scans merge into your choices instead of replacing them.
  const [restored, setRestored] = useState(false);
  const pi = restored ? piRaw : piRaw === null ? null : undefined;
  const progKey = piRaw ? piRaw.name || piRaw.address : '';
  const pendingPick = useRef<{ id: string; size: string } | null>(null);
  const guesses = useRef<{ id: string; size: string }[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  // Q23 (user 2026-12-06: option 3): Skip asks first while nothing is saved yet.
  const [skipAsk, setSkipAsk] = useState(false);
  const [library, setLibrary] = useState<LibraryPrinter[] | 'loading' | { error: string }>('loading');
  // ?inner=<1–7> opens that inner step (screenshots/reviews; needs ?pick= too).
  const [inner, setInner] = useState(() => Math.max(0, Number(new URLSearchParams(window.location.search).get('inner') ?? 1) - 1));
  const [picked, setPicked] = useState<Picked | null>(null);
  const [scan, setScan] = useState<BoardScan | 'loading' | { error: string } | null>(null);
  const [rowsRaw, setRows] = useState<ControllerRow[]>([]);
  // USB / CAN / Mix (design-comms-mode.md): worked out from the Pi once inner step 2 opens; null mode = ask once.
  const [comms, setComms] = useState<(CommsDetect & { links: McuLink[] }) | null>(null);
  const commsMode: CommsMode = comms?.mode ?? 'usb';
  // Each board's bus follows the mode (Mix: its own switch). A CAN main board's UUID is the one under [mcu] in the
  // config until Board preparation flashes it and reads the new one.
  const rows = rowsRaw.map((r) => {
    const bus = busFor(commsMode, r.bus);
    return { ...r, bus, uuid: bus === 'CAN' ? (r.uuid ?? (r.role === 'main' ? uuidOfRole(comms?.links ?? [], 'mcu') : undefined)) : undefined };
  });
  const [tscan, setTscan] = useState<ToolScan | 'loading' | { error: string } | null>(null);
  const [trowsRaw, setTrows] = useState<ToolRow[]>([]);
  // Toolboards follow the mode too (Mix: each row's own switch). A UUID stays on the row: it says the board is on CAN now.
  const trows = trowsRaw.map((r) => ({ ...r, bus: busFor(commsMode, r.bus) }));
  const [wire, setWire] = useState<WireMap>(defaultWires);
  const [versions, setVersions] = useState<KlipperVersions | null>(null);
  const [caps, setCaps] = useState<EngineCaps | null>(null);
  /** TMC Autotune's motor list from the printer (Q152 = 1): undefined = not asked, 'loading', null = couldn't be read. */
  const [autotune, setAutotune] = useState<{ db: AutotuneDb; from: 'printer' | 'github' | 'copy' } | null | 'loading' | undefined>(undefined);
  /** The bitrate of the Pi's CAN bus (read from can0); undefined = not asked yet, null = unknown. */
  const [canBitrate, setCanBitrate] = useState<number | null | undefined>(undefined);
  const [flashRaw, setFlashSt] = useState<FlashMap>({});
  const [prepBus, setPrepBus] = useState<Record<string, Bus>>({});
  const [hw, setHw] = useState<HwState | null>(null);
  const [hwLists, setHwLists] = useState<HwLists | 'loading' | { error: string } | null>(null);
  const hwFor = useRef('');
  const [hwRails, setHwRails] = useState<unknown>(null);
  const [motors, setMotors] = useState<Motor[] | null>(null);
  const [motorMap, setMotorMap] = useState<MotorMap | undefined>(undefined);
  // The guide's pins (bed SSR output, Z endstop, probe, fans): on with the guide's sockets, kept when you then move a
  // motor by hand, off when you switch to another map. undefined = by the map (core guidePinsOn).
  const [guidePins, setGuidePins] = useState<boolean | undefined>(undefined);
  /** Klipper's running config from the Pi: undefined = not read yet, null = Klipper wasn't ready (unknown). */
  const [klipperCfg, setKlipperCfg] = useState<KlipperConfig | null | undefined>(undefined);
  /** The picked printer's raw defaults (build-guide wiring, Z switch), once read. */
  const [printerDefs, setPrinterDefs] = useState<{ id: string; d: unknown } | null>(null);
  /** Q575: the boards of a setup saved with the slots' old names, until its motors have been moved. */
  const [oldSlots, setOldSlots] = useState<LibraryBoard[] | null>(null);
  const [slotMove, setSlotMove] = useState<Pick<SlotMove, 'renamed' | 'cleared'> | null>(null);
  const motorsFor = useRef('');
  /** Which printer hwRails belong to: motors are only built from that printer's rails (2026-12-16: a Standard → Hybrid
   *  change built the motors from the Standard's rails before the Hybrid's arrived, and never again: X1 / Y1 missing). */
  const railsFor = useRef('');
  // ?mmu=<library unit id>,… adds those units (screenshots/reviews, like the mock-up's #config?addon2…5).
  const [addons, setAddons] = useState<AddonState>(() =>
    (new URLSearchParams(window.location.search).get('mmu') ?? '')
      .split(',')
      .filter((t): t is MmuType => !!mmuKind(t))
      .reduce(addMmu, {
        ...emptyAddons(),
        // ?own=1: your own macros + config lines (screenshots of the save's "Write your own files").
        ...(new URLSearchParams(window.location.search).get('own') === '1'
          ? {
              configLines: '[gcode_macro HELLO]\ngcode:\n  M117 Hello',
              macros: [
                { name: 'my-macros', dir: 'my-macros', files: [{ name: 'park.cfg', text: '' }, { name: 'purge.cfg', text: '' }, { name: 'old/unused.cfg', text: '' }] },
                { name: 'Klipper-Macros', dir: 'Klipper-Macros', files: [{ name: 'bed_mesh.cfg', text: '' }] },
              ],
              looseFiles: [{ name: 'nozzle-wipe.cfg', text: '' }],
            }
          : {}),
      }),
  );
  const [components, setComponents] = useState<string[] | null>(null);
  // Summary: the config files compared with the Pi's, your Accept / Keep choices, the save.
  const [files, setFiles] = useState<ConfigFile[] | 'loading' | { error: string } | null>(null);
  const [fileOw, setFileOw] = useState<string[]>([]);
  // T6 step 7: "Make RavenOS.cfg editable" (kept in Moonraker's database) and boards the save can't find on the Pi.
  const [ravenEditable, setRavenEditable] = useState(false);
  const [boardsMissing, setBoardsMissing] = useState<string[]>([]);
  /** Q345: printer.cfg's YOUR PRINTER notes from the last plan, and the lines where "Use Configurator's" was pressed. */
  const [blockNotes, setBlockNotes] = useState<BlockNote[]>([]);
  // Build checks (2026-12-23): what the files say about sockets, Z drive, probe and heaters; ticked per check, for these exact checks.
  const [checks, setChecks] = useState<BuildCheck[] | null>(null);
  const [ticked, setTicked] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const [useOurs, setUseOurs] = useState<string[]>([]);
  // Q348: your files on the printer the save leaves alone, and the ones you set to "Use Configurator's".
  const [own, setOwn] = useState<OwnCheck>({ notes: [], states: {} });
  const [ownUseOurs, setOwnUseOurs] = useState<string[]>([]);
  const ownReq = useRef(0);
  const [merged, setMerged] = useState<Record<string, string>>({});
  const [fileIg, setFileIg] = useState<string[]>([]);
  const [save, setSave] = useState<SaveState>({ state: 'edit', stage: 0 });
  // "Install the add-ons first" (see provisionAddons).
  const [provision, setProvision] = useState<{ state: 'running' | 'done' | 'failed'; rows: AddonRow[]; error?: string } | null>(null);
  const provisioned = useRef(false); // something got installed: Klipper restarts after the save even if the save's own run finds it there
  // Edit on a Summary section: remember it, so that step shows "Back to Summary" (user 2026-12-06: no walking all steps again).
  const [fromSummary, setFromSummary] = useState(false);
  // Furthest inner step reached: the side list keeps its ticks after jumping back.
  const [reached, setReached] = useState(inner);
  useEffect(() => {
    if (inner > reached) setReached(inner);
    if (inner === SUMMARY) setFromSummary(false);
  }, [inner, reached]);
  const filesReq = useRef(0);
  const checksReq = useRef(0);
  /** The Summary's file choices (SaveLists, as JSON) the shown build checks are of. */
  const checksFor = useRef('');

  // Q22: continue where you left off with this printer (not in screenshot links with ?pick=).
  useEffect(() => {
    if (restored || piRaw === undefined) return;
    if (!piRaw || new URLSearchParams(window.location.search).get('pick')) return setRestored(true);
    if (freshBuild && !savedThisRun.has(progKey)) return setRestored(true); // new setup: every choice made fresh
    void host.progress.load(progKey, piRaw.address).then(async (d) => {
      if (!progressOk(d)) {
        // T3: nothing saved on this PC or the Pi → pick the printer its running config names (e.g. V-Core 4 IDEX 500).
        guesses.current = await host.progress.guessPrinter(piRaw.address).catch(() => []);
      }
      if (progressOk(d)) {
        pendingPick.current = d.pick;
        // Saved by the 7-step layout (Summary was 6): Summary and later move one on (Extras & settings is new).
        const old = (d as { steps?: number }).steps !== INNER.length;
        const up = (n: number) => (old && n >= 6 ? n + 1 : n);
        setInner(Math.min(SUMMARY, Math.max(0, up(d.inner))));
        setReached(Math.min(SUMMARY, up(d.reached)));
        setRows(d.rows);
        setTrows(d.trows);
        setWire(d.wire);
        setPrepBus(d.prepBus ?? {});
        setFlashSt(d.flashSt ?? {});
        if (d.hw) {
          setHw(d.hw);
          hwFor.current = d.pick.id;
        }
        setHwRails(d.hwRails ?? null);
        railsFor.current = d.hwRails ? d.pick.id : '';
        if (d.motors) {
          setMotors(renameMotors(d.motors));
          setMotorMap(d.motorMap);
          setGuidePins(d.guidePins);
          // Q575: saved with the slots' old names → moved to ours once the scan has brought today's board data.
          if (d.slotNames !== SLOT_NAMES) setOldSlots([...d.rows.filter((r) => r.role === 'main'), ...d.rows.filter((r) => r.role === 'extra')].flatMap((r) => (r.board ? [r.board] : [])));
          motorsFor.current = d.motorsKey;
        }
        if (d.addons) setAddons(knownMmus(normAddons(d.addons)));
        setSavedAt(d.savedAt);
      }
      setRestored(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [piRaw]);

  // Inner step 2: scan when first opened, and on "Scan again". Boards you added from the library stay.
  const runScan = () => {
    if (!pi) return;
    setScan('loading');
    host.pi.boards(pi.address).then(
      (s) => {
        setScan(s);
        setRows((old) => freshBoards(mergeRows(old, rowsFromScan(s)), s.boards));
        setTrows((old) => freshBoards(old, s.boards));
      },
      (e: unknown) => setScan({ error: e instanceof Error ? e.message : String(e) }),
    );
  };
  useEffect(() => {
    if (inner >= 1 && scan === null && pi) runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, scan]);

  // Inner step 3: look for toolboards on CAN and USB (Moonraker) once the board library is there; "Scan again" keeps choices and added boards.
  const runToolScan = () => {
    if (!pi || !picked || !comms || typeof scan !== 'object' || scan === null || !('boards' in scan)) return;
    const lib = toolboardsOf(scan.boards);
    const heads = headsOf(picked.printer);
    setTscan('loading');
    host.pi.toolboards(pi.address).then(
      (s) => {
        setTscan(s);
        // Preview/screenshots: ?tpick=<board id> names the first unnamed CAN node as that toolboard on T0.
        const tpick = new URLSearchParams(window.location.search).get('tpick');
        const tb = tpick ? lib.find((x) => x.id === tpick) : undefined;
        const found = toolRowsFromScan(s, lib, heads, wire, comms.links).map((r, i, all) => (tb && r.bus === 'CAN' && !r.board && all.findIndex((x) => x.bus === 'CAN' && !x.board) === i ? { ...r, board: tb, role: 'T0' as const } : r));
        setTrows((old) => mergeToolRows(old, found));
      },
      (e: unknown) => setTscan({ error: e instanceof Error ? e.message : String(e) }),
    );
  };
  // Inner step 4: Klipper versions (Moonraker) and what the flasher can do; the toolboard scan tells whether the Pi has CAN.
  useEffect(() => {
    if (inner < 3 || !pi) return;
    if (versions === null) void host.pi.klipperVersions(pi.address).then(setVersions, () => setVersions({ mcus: {} }));
    if (caps === null) void host.pi.engineCaps(pi.address).then(setCaps);
    if (tscan === null) runToolScan();
    if (caps?.canFlash && canBitrate === undefined) {
      const iface = typeof tscan === 'object' && tscan !== null && 'canInterface' in tscan ? tscan.canInterface : 'can0';
      void host.pi.canInterface(pi.address, iface).then((r) => setCanBitrate(r?.bitrate ?? null), () => setCanBitrate(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, versions, caps, tscan, scan, canBitrate, comms]);
  // Every visit to Board preparation reads the versions again (a board may have been off or busy last time), not during a flash.
  useEffect(() => {
    if (inner !== 3 || !pi || versions === null || Object.values(flashRaw).some((f) => f.st === 'flash')) return;
    let live = true;
    void host.pi.klipperVersions(pi.address).then((v) => live && setVersions(v), () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi?.address]);
  // Hardware (Motion → driver tuning) and the Summary: TMC Autotune's motor list, read once per visit.
  useEffect(() => {
    if (inner < 4 || !pi || autotune !== undefined) return;
    setAutotune('loading');
    host.pi.autotuneMotors(pi.address).then(
      (r) => setAutotune(r ? { db: parseMotorDb(r.text), from: r.from } : null),
      () => setAutotune(null),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, autotune]);
  const autotuneDb = autotune === 'loading' || autotune === undefined ? 'loading' : (autotune?.db ?? null);

  useEffect(() => {
    // Inner step 5 needs it too (toolboard per toolhead, Beacon on USB) when opened directly.
    if ((inner === 2 || inner >= 4) && tscan === null && picked && scan && typeof scan === 'object' && 'boards' in scan) runToolScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, picked, scan, tscan, comms]);

  // Inner step 5: the printer's defaults (once per printer), then the lists for your boards whenever a list-relevant choice changes.
  const mainBoard = rows.find((r) => r.role === 'main')?.board;
  const mainRow = rows.find((r) => r.role === 'main');
  const mainCanUuid = mainRow?.bus === 'CAN' ? mainRow.uuid : undefined;
  useEffect(() => {
    if (inner < 1 || !pi || comms) return;
    void host.pi.comms(pi.address).then(
      (i) => {
        const links = mcuLinks(i.config);
        setKlipperCfg(i.configRead ? i.config : null);
        setComms({ ...detectCommsMode({ piSetting: i.pi, pcCopy: i.pc, links }), links });
      },
      () => {
        setKlipperCfg(null);
        setComms({ mode: null, from: null, links: [] });
      },
    );
  }, [inner, pi, comms, host]);
  const pickComms = (mode: CommsMode) => {
    if (!pi) return;
    setComms((c) => ({ links: c?.links ?? [], mode, from: 'pi-settings' }));
    void host.pi.setComms(pi.address, mode);
  };
  const hwCtx: HwContext | null =
    picked && mainBoard
      ? {
          printer: picked.printer.id,
          size: picked.size || undefined,
          controlboard: mainBoard.id,
          toolboards: headsOf(picked.printer).map((h) => (wire[h] === 'board' ? (onHead(trows, h)?.board?.id ?? null) : null)),
          ...(guidePinsOn({ motorMap, guidePins }) ? { guidePins: true } : {}),
        }
      : null;
  useEffect(() => {
    if (inner < 4 || !pi || !picked || hwFor.current === picked.printer.id) return;
    hwFor.current = picked.printer.id;
    const forId = picked.printer.id;
    setHw(null);
    setHwRails(null);
    railsFor.current = '';
    host.pi.hwDefaults(pi.address, forId).then(
      (d) => {
        setHw(fromPrinterDefaults(d, headsOf(picked.printer)));
        setPrinterDefs({ id: forId, d });
        railsFor.current = forId;
        setHwRails((d as { rails?: unknown } | null)?.rails ?? []);
      },
      (e: unknown) => setHwLists({ error: e instanceof Error ? e.message : String(e) }),
    );
  }, [inner, pi, picked, host]);
  // A restored setup skips the read above: its printer's build-guide wiring and Z switch are still needed.
  useEffect(() => {
    if (inner < 4 || !pi || !picked || !hw || hwFor.current !== picked.printer.id || printerDefs?.id === picked.printer.id) return;
    const forId = picked.printer.id;
    host.pi.hwDefaults(pi.address, forId).then(
      (d) => setPrinterDefs({ id: forId, d }),
      () => setPrinterDefs({ id: forId, d: null }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, picked, hw === null, printerDefs?.id, host]);
  // A Z drive picked for another build size (G2Z on the 180, then the 120): back to the first one this size has (the
  // printer's stock drive leads its list), so the save isn't refused for a pick Hardware can no longer show.
  useEffect(() => {
    if (!picked || !hw?.zDrive) return;
    const offered = zDrivesFor(picked.printer.zDrives, picked.size);
    if (!offered.length || offered.some((d) => d.id === hw.zDrive)) return;
    setHw((h) => (h ? { ...h, zDrive: offered[0]!.id } : h));
  }, [picked, hw?.zDrive]);
  const hwKey = hw && hwCtx ? JSON.stringify(listQueryConfig(hw, hwCtx)) : '';
  useEffect(() => {
    if (inner < 4 || !pi || !hw || !hwCtx) return;
    let live = true;
    setHwLists((l) => (l && typeof l === 'object' && !('error' in l) ? l : 'loading'));
    host.pi.hwLists(pi.address, listQueryConfig(hw, hwCtx)).then(
      (L) => {
        if (!live) return;
        setHwLists(L);
        setHw((s) => (s ? fitToLists(s, L) : s));
      },
      (e: unknown) => live && setHwLists({ error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, hwKey]);

  // Q575: an older save's motor slots → our names, once, on the same connectors (docs/design-q575-saved-motor-ports.md).
  useEffect(() => {
    if (!oldSlots || !motors || !scan || scan === 'loading' || 'error' in scan) return;
    const r = moveSlotNames(motors, oldSlots.map((b) => ({ saved: b.slots, now: scan.boards.find((x) => x.id === b.id)?.slots })));
    setMotors(r.motors);
    setOldSlots(null);
    if (r.renamed.length || r.cleared.length) setSlotMove(r);
  }, [scan, oldSlots, motors]);

  // Motors & drivers: the printer's rails on your boards. The default slot per motor comes from the board's pin names.
  const extraBoards = rows.filter((r) => r.role === 'extra' && r.board).map((r) => r.board!);
  const motionBoards: MotionBoard[] = mainBoard
    ? [mainBoard, ...extraBoards].map((b) => ({ name: b.name, voltages: b.voltages.length ? b.voltages : [24], slots: b.slots ?? [], integrated: b.integrated }))
    : [];
  const heads = picked ? headsOf(picked.printer) : [];
  const tbBoards = heads.map((h) => (wire[h] === 'board' ? (onHead(trows, h)?.board ?? null) : null));
  const motorsKey = JSON.stringify([picked?.printer.id, mainBoard?.id, extraBoards.map((b) => b.id), tbBoards.map((b) => b?.id ?? null), !!hwRails]);
  useEffect(() => {
    if (inner < 4 || !pi || !picked || !mainBoard || !Array.isArray(hwRails)) return;
    if (railsFor.current !== picked.printer.id) return; // still the previous printer's rails: wait for this one's
    if (klipperCfg === undefined || printerDefs?.id !== picked.printer.id) return; // the sockets need Klipper's config and the printer's guide
    const axes = (hwRails as { axis?: unknown }[]).map((r) => r.axis).filter((a): a is string => typeof a === 'string');
    // A saved list with other motors than this printer's rails (saved by the bug above) is rebuilt; your own edits stay otherwise.
    const sameAxes = !!motors && motors.map((m) => m.axis).sort().join() === [...axes].sort().join();
    if (motorsFor.current === motorsKey && sameAxes) return;
    motorsFor.current = motorsKey;
    const make = (slots: Record<string, string | null>) => {
      setOldSlots(null); // built from today's board data
      setMotors(
        motorsFromDefaults(hwRails, {
          toolboards: tbBoards.map((b) => b?.id ?? null),
          toolboardDrivers: tbBoards.map((b) => b?.integrated?.extruder),
          slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v ?? undefined])),
          idex: heads.length > 1,
          performanceMode: hw?.performanceMode ?? false,
        }),
      );
    };
    if (!mainBoard.path) {
      setMotorMap('board');
      setGuidePins(false);
      return make({});
    }
    // The printer's own sockets when its config says them, the build guide's on a new install, else the board's map.
    const path = mainBoard.path;
    const guide = guideSlots(printerDefs.d, mainBoard.id, axes);
    void Promise.all([
      host.pi.slotLookup(pi.address, path, axes, tbBoards.every(Boolean)).catch(() => ({})),
      klipperCfg ? host.pi.printerSockets(pi.address, path, axes, klipperCfg).catch(() => null) : Promise.resolve(undefined),
    ]).then(([board, printer]) => {
      const d = defaultSockets({ guide, board, printer });
      setMotorMap(d.map);
      setGuidePins(d.map === 'guide');
      make(d.slots);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, motorsKey, motors === null, klipperCfg === undefined, printerDefs?.id]);

  // Motors & drivers: the socket map in use, and the switch between the build guide's and the board's.
  const guideNow = picked && mainBoard && motors && printerDefs?.id === picked.printer.id ? guideSlots(printerDefs.d, mainBoard.id, motors.map((m) => m.axis)) : null;
  const guideSource = printerDefs ? guideOf(printerDefs.d)?.source : undefined;
  const useSockets = (to: 'guide' | 'board') => {
    if (!pi || !motors || !mainBoard?.path) return;
    if (to === 'guide' && guideNow) {
      setMotors(withSockets(motors, guideNow, motionBoards));
      setGuidePins(true);
      return setMotorMap('guide');
    }
    const axes = motors.map((m) => m.axis);
    host.pi.slotLookup(pi.address, mainBoard.path, axes, tbBoards.every(Boolean)).then((board) => {
      setMotors((ms) => (ms ? withSockets(ms, board, motionBoards) : ms));
      setMotorMap('board');
      setGuidePins(false);
    }, () => undefined);
  };
  /** A socket picked by hand makes the map your own; the guide's other pins stay as they were (guidePins). */
  const onMotors = (next: Motor[]) => {
    const slots = (ms: Motor[] | null) => JSON.stringify((ms ?? []).map((m) => m.slot));
    if (slots(next) !== slots(motors)) {
      const h = handEdited({ motorMap, guidePins });
      setGuidePins(h.guidePins);
      setMotorMap(h.motorMap);
    }
    setMotors(next);
  };
  const guideTitle = guideName(guideSource).replace(/^(?!the )/, 'the ');
  const socketMap = motors
    ? {
        label: motorMapLabel(motorMap, guideSource),
        actions: !guideNow
          ? []
          : motorMap === 'guide'
            ? [{ text: 'Use the board’s default map (and its bed heater, Z endstop, probe and fan pins)', use: () => useSockets('board') }]
            : [{ text: `Use ${guideTitle}’s sockets (and its bed heater, Z endstop, probe and fan pins)`, use: () => useSockets('guide') }],
      }
    : null;

  // Camera & screen: what the Pi runs, from Moonraker's update manager.
  useEffect(() => {
    if (inner < 4 || !pi || components !== null) return;
    host.pi.updates(pi.address).then(
      (u) => setComponents(Object.keys(u.status.version_info ?? {})),
      () => setComponents([]),
    );
  }, [inner, pi, components, host]);

  // T6 step 7: the save writes our own files (RavenOS.cfg + printer.cfg).
  // A4: RavenOS.cfg writes main boards 2–4 ([mcu <name>], Q193), so a motor there is fine.
  const extraOk = true;
  // A4: the motors' drivers; a library driver with a Klipper add-on (the TMC4671) brings it to "Will also install".
  const motorDrivers = (motors ?? []).map((m) => m.driver);
  const tscanIface = typeof tscan === 'object' && tscan !== null && 'canInterface' in tscan ? tscan.canInterface : undefined;
  const ravenState: RavenSaveState | null =
    hw && picked && mainBoard && motors
      ? {
          printer: { id: picked.printer.id, size: picked.size },
          hw,
          motors,
          ...(motorMap ? { motorMap } : {}),
          ...(guidePins !== undefined ? { guidePins } : {}),
          main: { id: mainBoard.id, ...(mainCanUuid ? { uuid: mainCanUuid } : {}) },
          ...(extraBoards.length ? { extras: extraBoards.map((b) => ({ id: b.id })) } : {}),
          toolboards: heads.map((h) => {
            const r = wire[h] === 'board' ? onHead(trows, h) : undefined;
            return r?.board ? { id: r.board.id, bus: r.bus, ...(r.path ? { path: r.path } : {}), ...(r.uuid ? { uuid: r.uuid } : {}) } : null;
          }),
          ...(tscanIface && tscanIface !== 'can0' ? { canInterface: tscanIface } : {}),
          ownIncludes: ownIncludes(addons),
          ...(useOurs.length ? { useOurs } : {}),
        }
      : null;
  const fullKey = ravenState ? JSON.stringify(ravenState) : '';
  // The build checks are of the files as the save will leave them, so they go with the same choices the save sends
  // (overwrite, skip, merged): saveLists of the rows shown. When those change, the checks are read again (refreshChecks).
  const listsNow = Array.isArray(files) ? saveLists(files, fileOw, fileIg, merged) : null;
  // Your own files (add-ons, macros) are written right after the config: the checks include them as written.
  const ownNow = { addons, useOurs: ownUseOurs };
  const listsKey = listsNow ? JSON.stringify([listsNow, ownNow]) : '';
  const loadFiles = () => {
    if (!pi || !ravenState) return;
    setFiles('loading');
    setChecks(null);
    const n = ++filesReq.current; // only the newest answer counts (the config changes while motors and lists arrive)
    ++checksReq.current;
    const L = saveLists(Array.isArray(files) ? files : [], fileOw, fileIg, merged);
    const own = ownNow;
    host.pi.ravenFiles(pi.address, ravenState, L, own).then(
      (r) => {
        if (n !== filesReq.current) return;
        checksFor.current = JSON.stringify([L, own]);
        setFiles(r.rows);
        setBoardsMissing(r.missing);
        setBlockNotes(r.blockNotes ?? []);
        setChecks(r.checks ?? null);
        setRavenEditable(r.editable);
      },
      (e: unknown) => n === filesReq.current && setFiles({ error: errorText(e instanceof Error ? e.message : String(e)) }),
    );
  };
  /** Read the build checks again for the current choices (the rows stay as shown). */
  const refreshChecks = () => {
    if (!pi || !ravenState || !listsNow) return;
    setChecks(null);
    const n = filesReq.current;
    const c = ++checksReq.current;
    const key = listsKey;
    host.pi.ravenFiles(pi.address, ravenState, listsNow, ownNow).then(
      (r) => {
        if (n !== filesReq.current || c !== checksReq.current) return;
        checksFor.current = key;
        setChecks(r.checks ?? null);
      },
      (e: unknown) => n === filesReq.current && c === checksReq.current && setFiles({ error: errorText(e instanceof Error ? e.message : String(e)) }),
    );
  };
  useEffect(() => {
    if (inner !== SUMMARY || !listsKey || listsKey === checksFor.current || save.state === 'saving' || save.state === 'saved') return;
    refreshChecks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, listsKey, save.state]);
  const switchEditable = async (v: boolean) => {
    if (!pi) return;
    setRavenEditable(await host.pi.ravenSetEditable(pi.address, v));
    setMerged({});
    setFileOw((L) => L.filter((n) => n !== 'RavenOS.cfg'));
    setFileIg((L) => L.filter((n) => n !== 'RavenOS.cfg'));
    loadFiles();
  };
  useEffect(() => {
    if (inner !== SUMMARY || !pi || !ravenState || save.state === 'saved') return;
    loadFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, fullKey]);
  const addonsKey = JSON.stringify(addons);
  useEffect(() => {
    if (inner !== SUMMARY || !pi || save.state === 'saved') return;
    const n = ++ownReq.current;
    host.pi.ownCheck(pi.address, addons).then(
      (c) => n === ownReq.current && setOwn(c),
      () => n === ownReq.current && setOwn({ notes: [], states: {} }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, pi, addonsKey, save.state]);
  // ?save=run (browser preview only): press Confirm and save once the file list is in (screenshots of the stages).
  const autoSaved = useRef(false);
  useEffect(() => {
    if (host.kind !== 'web' || autoSaved.current || inner !== SUMMARY || !Array.isArray(files) || new URLSearchParams(window.location.search).get('save') !== 'run') return;
    autoSaved.current = true;
    void runSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, inner]);
  const engineBoards = scan && typeof scan === 'object' && 'boards' in scan ? scan.boards : [];
  // What the scan saw on USB, so a unit's board only says "found" when it's there.
  const usbPaths = scan && typeof scan === 'object' && 'boards' in scan ? scan.unknown.map((d) => d.path) : undefined;
  const prepCan = typeof tscan === 'object' && tscan !== null && 'canState' in tscan && tscan.canState === 'ok';
  const prepList = picked ? prepBoards(rows, trows, wire, headsOf(picked.printer), versions ?? { mcus: {} }, scan && typeof scan === 'object' && 'boards' in scan ? scan.unknown : []) : [];
  const flashSt = flashesForBus(flashRaw, prepList);
  const addonBoardList = addonPrepBoards(addons.mmus, versions ?? { mcus: {} }, engineBoards, usbPaths);
  // Q31 (as RatOS): Klipper restarts after a save, never during a print. While printing, the app restarts it when the
  // print has finished (checked every 30 s while the app is open).
  const restartTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => void (restartTimer.current && clearInterval(restartTimer.current)), []);
  const restartWhenIdle = (address: string) => {
    if (restartTimer.current) clearInterval(restartTimer.current);
    restartTimer.current = setInterval(() => {
      void host.pi.ravenRestart(address).then(
        (r) => {
          if (r !== 'restarted') return;
          if (restartTimer.current) clearInterval(restartTimer.current);
          restartTimer.current = null;
          setSave((s) => ({ ...s, restart: 'restarted' }));
        },
        () => {},
      );
    }, 30000);
  };
  const checksNow = checks ? checksKey(checks) : '';
  const tickedIds = ticked.key === checksNow ? ticked.ids : [];
  const confirmed = checks && checks.every((c) => tickedIds.includes(c.id)) ? checksNow : undefined;
  /**
   * The add-ons the hardware needs, installed one after the other (ravenos-addon.sh; GitHub-linked ones the same way):
   * their files only. The installer never edits printer.cfg and keeps a config folder that's there, so nothing includes
   * them before the config is written, and Klipper isn't restarted. `failed`: the add-on that stopped it, and why.
   */
  const installAddons = async (address: string, show: (rows: AddonRow[]) => void): Promise<{ rows: AddonRow[]; changed: boolean; failed?: string }> => {
    const plugins = willInstall(addons, (hw?.heads ?? []).map((h) => h.probe), motorDrivers);
    let rows: AddonRow[] = plugins.map((x) => ({ name: x.name, state: 'waiting' }));
    show(rows);
    let changed = false;
    for (const [n, x] of plugins.entries()) {
      const set = (patch: Partial<AddonRow>) => {
        rows = rows.map((r, i) => (i === n ? { ...r, ...patch } : r));
        show(rows);
      };
      set({ state: 'installing' });
      try {
        const r = x.piId ? await host.pi.installAddon(address, x.piId, (line) => set({ line })) : await host.pi.installLinked(address, x.repo, (line) => set({ line }));
        set({ state: r, line: undefined });
        if (r === 'installed') changed = true;
      } catch (e) {
        set({ state: 'failed', line: undefined });
        return { rows, changed, failed: `${x.name}: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
    return { rows, changed };
  };
  // "Install the add-ons first" (a first install: a unit's config comes with its add-on, and the build checks need to
  // read it). Then the checks are read again; the save still needs every one confirmed.
  const provisionAddons = async () => {
    if (!pi) return;
    setProvision({ state: 'running', rows: [] });
    const r = await installAddons(pi.address, (rows) => setProvision((p) => ({ state: p?.state ?? 'running', rows })));
    if (r.changed) provisioned.current = true;
    setProvision({ state: r.failed ? 'failed' : 'done', rows: r.rows, ...(r.failed ? { error: r.failed } : {}) });
    if (!r.failed) loadFiles();
  };
  const runSave = async () => {
    if (!pi || !ravenState) return;
    const fail = (stage: number, e: unknown, backup?: string) =>
      setSave((s) => ({ ...s, state: 'failed', stage, backup, error: errorText(e instanceof Error ? e.message : String(e)) }));
    setSave({ state: 'saving', stage: 0 });
    let backup: string | undefined;
    try {
      const folder = await host.pi.backupFolder();
      const r = await host.pi.backup(pi.address, pi.name, folder, () => {});
      backup = r.folder;
    } catch (e) {
      return fail(0, e);
    }
    // §2a, provision before activation: the add-ons the hardware needs go on first, one after the other (ravenos-addon.sh,
    // GitHub-linked ones the same way). That only puts their files on the Pi (the installer never edits printer.cfg and
    // keeps a config folder that's there): nothing includes them before the config below is written, and Klipper isn't
    // restarted. So the build checks read an MMU unit's config as the save will include it. A failed one stops here,
    // with none of your configuration written.
    const plugins = willInstall(addons, (hw?.heads ?? []).map((h) => h.probe), motorDrivers);
    setSave({ state: 'saving', stage: 1, backup, addons: [] });
    const inst = await installAddons(pi.address, (rows) => setSave((s) => ({ ...s, addons: rows })));
    let rows = inst.rows;
    let addonChanged = inst.changed || provisioned.current;
    if (inst.failed) return fail(1, new Error(`${inst.failed} · none of your configuration was written, Klipper was not restarted. Save again to retry.`), backup);
    // The config and your own files in one step, both from the plan the build checks were made of (raven-save checks
    // it against your confirmation, then writes exactly that).
    setSave({ state: 'saving', stage: 2, backup, addons: rows });
    let results;
    let own;
    try {
      const L = saveLists(Array.isArray(files) ? files : [], fileOw, fileIg, merged);
      const r = await host.pi.ravenSave(pi.address, { ...ravenState, ...(confirmed ? { confirmed } : {}) }, L.overwriteFiles, L.skipFiles, L.mergedFiles, !newInstall, { addons, useOurs: ownUseOurs });
      results = r.files;
      own = r.own ?? { written: [], removed: [], skipped: [], printerCfg: 'unchanged' as const };
    } catch (e) {
      // e.g. the build checks changed on the printer since you ticked them (or an add-on just brought new files): show
      // the checks as they are now.
      refreshChecks();
      return fail(2, e, backup);
    }
    setUseOurs([]); // written: the app's value is now the merge base
    setOwnUseOurs([]);
    provisioned.current = false;
    setProvision(null);
    setSave({ state: 'saving', stage: 3, backup, results, own, addons: rows });
    // A4: add-ons only for hardware that's used (the TMC4671 plugin) come off once nothing uses them. Config first, then
    // this, then one restart below. "absent" = it was never there: no row, nothing changed.
    for (const id of willRemove(plugins)) {
      try {
        const r = await host.pi.removeAddon(pi.address, id);
        if (r === 'absent') continue;
        rows = [...rows, { name: `${id} plugin`, state: r }];
        setSave((s) => ({ ...s, addons: rows }));
        if (r === 'removed') addonChanged = true;
      } catch (e) {
        return fail(3, new Error(`Removing the ${id} plugin: ${e instanceof Error ? e.message : String(e)} · your files are saved, Klipper was not restarted. Save again to retry.`), backup);
      }
    }
    // Q596: add-ons whose GitHub link was taken off the list
    try {
      const gone = await host.pi.removeUnlinked(pi.address, linkedAddons(addons));
      rows = [...rows, ...gone];
      if (gone.some((g) => g.state === 'removed')) addonChanged = true;
    } catch (e) {
      return fail(3, new Error(`Removing an add-on: ${e instanceof Error ? e.message : String(e)} · your files are saved, Klipper was not restarted. Save again to retry.`), backup);
    }
    setSave({ state: 'saving', stage: 4, backup, results, own, addons: rows });
    const changed =
      addonChanged || results.some((r) => r.action !== 'unchanged' && r.action !== 'skipped') || own.written.length > 0 || own.removed.length > 0 || own.printerCfg === 'changed';
    if (!changed) return setSave({ state: 'saved', stage: 6, backup, results, own, addons: rows, restart: 'nothing' });
    try {
      const r = await host.pi.ravenRestart(pi.address);
      if (r === 'printing') restartWhenIdle(pi.address);
      setSave({ state: 'saved', stage: 6, backup, results, own, addons: rows, restart: r });
    } catch (e) {
      fail(4, e, backup);
    }
  };

  // No step 5 connection (e.g. the app was reopened): the last paired printer.
  useEffect(() => {
    if (piRaw !== undefined) return;
    void host.pi.listPrinters().then(
      (list) => setPi([...list].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0] ?? null),
      () => setPi(null),
    );
  }, [host, piRaw]);

  useEffect(() => {
    if (!pi) return;
    setLibrary('loading');
    host.pi.printers(pi.address).then((inLibrary) => {
      const list = shownPrinters(inLibrary);
      setLibrary(list);
      // Screenshots/reviews: ?pick=<printer id>[:<size>] opens with that printer picked (its brand shown).
      const [id, size] = (new URLSearchParams(window.location.search).get('pick') ?? '').split(':');
      const p = list.find((x) => x.id === id);
      if (p?.inLibrary) setPicked({ printer: p, size: size ?? p.sizes.at(-1)?.id ?? '' });
      // Saved progress: the printer you had picked.
      const sp = pendingPick.current && list.find((x) => x.id === pendingPick.current!.id);
      if (sp && pendingPick.current) setPicked({ printer: sp, size: pendingPick.current.size });
      else if (!p) {
        // T3: the first guess from the running config that the library knows, with a size it has.
        for (const g of guesses.current) {
          const lp = list.find((x) => x.id === g.id && x.inLibrary);
          if (lp && lp.sizes.some((z) => z.id === g.size)) {
            setPicked({ printer: lp, size: g.size });
            break;
          }
        }
      }
      pendingPick.current = null;
      guesses.current = [];
    }, (e: unknown) => {
      const m = e instanceof Error ? e.message : String(e);
      setLibrary({ error: m });
    });
  }, [host, pi]);

  // Q22: saved as you go (a moment after each change). Kept after the Summary has saved too (user 2026-12-06: steps 5–9
  // came back as Rat Rig's defaults after a save, the app never read the Pi's files back). "Start over" still clears it.
  useEffect(() => {
    if (!restored || !progKey || save.state === 'saving') return;
    if (!picked) return;
    // A screenshot/preview link (?pick=) never loads this printer's choices, so it must never save over them either
    // (2026-12-23: a preview opened on the 500 replaced its saved choices with another printer's defaults).
    if (new URLSearchParams(window.location.search).get('pick')) return;
    const t = setTimeout(() => {
      const at = new Date().toISOString();
      const d: Progress = {
        v: 1,
        savedAt: at,
        pick: { id: picked.printer.id, size: picked.size },
        steps: INNER.length,
        inner,
        reached,
        rows: rowsRaw,
        trows: trowsRaw,
        wire,
        prepBus,
        flashSt: keepFlash(flashRaw),
        hw,
        hwRails,
        motors,
        motorsKey: motorsFor.current,
        ...(motorMap ? { motorMap } : {}),
        ...(guidePins !== undefined ? { guidePins } : {}),
        ...(oldSlots ? {} : { slotNames: SLOT_NAMES }),
        addons,
      };
      savedThisRun.add(progKey);
      host.progress.save(progKey, d, piRaw?.address).then(() => setSavedAt(at), (e: unknown) => console.warn('step 9 progress not saved:', e));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, progKey, picked, inner, reached, rowsRaw, trowsRaw, wire, prepBus, flashRaw, hw, hwRails, motors, motorMap, guidePins, oldSlots, addons, save.state]);
  // Something changed on another step after a save: it isn't saved any more, so the Summary offers "Confirm and save" again.
  const choices = JSON.stringify([picked?.printer.id, picked?.size, rowsRaw, trowsRaw, wire, prepBus, hw, hwRails, motors, addons, motorMap, guidePins]);
  const savedChoices = useRef('');
  useEffect(() => {
    if (save.state === 'saved') savedChoices.current = choices;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.state]);
  useEffect(() => {
    if (save.state === 'saved' && inner !== SUMMARY && choices !== savedChoices.current) setSave({ state: 'edit', stage: 0 });
  }, [choices, inner, save.state]);
  const startOver = () => {
    savedThisRun.delete(progKey);
    void host.progress.clear(progKey, piRaw?.address).then(onStartOver, onStartOver);
  };

  const where = pi ? `${pi.name} · ${pi.address.replace(/^https?:\/\//, '')}` : '';
  // A14: the saved copy (this PC or the Pi, whichever is newer) and the printer it names load before anything can be
  // clicked, so a late restore never overwrites your clicks or jumps to another inner step.
  const loadingSaved = !!piRaw && (!restored || (pendingPick.current !== null && library === 'loading'));
  const printers = useMemo(() => (Array.isArray(library) ? library : []), [library]);

  return (
    <section className="screen cf">
      <div className="eyebrow">
        Step {stepOf('config').n} of {STEP_COUNT}
        {where ? ` · ${where}` : ''}
      </div>
      <h1 className="title">Hardware configuration</h1>
      <p className="lead">Tell the app what this printer is and what’s in it. What the Pi already found is filled in; you pick the rest.</p>

      {pi === null && <div className="warnbox">No Pi is paired yet. Go back to step {stepOf('boot').n} and connect to it first.</div>}
      {typeof library === 'object' && !Array.isArray(library) && <div className="warnbox">Couldn’t read the printer library: {library.error}</div>}

      <div className="panel cfg">
        <div className="cfg-main">
          {fromSummary && inner < SUMMARY && picked && (
            <div className="fromsum">
              <span>
                Editing <b>{INNER[inner]}</b> from the Summary. Your other steps are kept.
              </span>
              <button className="btn sm primary" onClick={() => setInner(SUMMARY)}>
                Back to Summary
              </button>
            </div>
          )}
          {slotMove && picked && !loadingSaved && (
            <div className={slotMove.cleared.length ? 'warnbox' : 'infobox top'} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <span style={{ flex: 1 }}>
                {slotMove.renamed.length > 0 && (
                  <>
                    <b>Motor slots have new names.</b> They’re counted from 0 now. Your motors stay on the same connectors, nothing has to be replugged: {slotMove.renamed.map((r) => `${r.motor}: ${r.from} is now ${r.to}`).join(' · ')}.{' '}
                  </>
                )}
                {slotMove.cleared.length > 0 && (
                  <>
                    <b>Pick the slot again in Hardware</b> for {slotMove.cleared.join(', ')}: this setup doesn’t say for sure which connector it meant.
                  </>
                )}
              </span>
              <button className="btn sm" onClick={() => setSlotMove(null)}>
                OK
              </button>
            </div>
          )}
          {loadingSaved && (
            <div className="cfg-wait">
              <span className="spinner" /> Loading your saved setup for {piRaw!.name || piRaw!.address}…
            </div>
          )}
          {library === 'loading' && pi && !loadingSaved && (
            <div className="cfg-wait">
              <span className="spinner" /> Reading the printer library from {where}…
            </div>
          )}
          {(inner === 0 || (inner === 1 && !picked)) && library !== 'loading' && (
            <PrinterStep host={host} address={pi?.address ?? ''} printers={printers} picked={picked} onPick={setPicked} onNext={() => setInner(1)} />
          )}
          {inner === 1 && picked && scan !== null && (
            <ControllerStep
              host={host}
              address={pi?.address ?? ''}
              picked={picked}
              scan={scan}
              rows={rows}
              onRows={setRows}
              onRescan={runScan}
              comms={comms ? comms.mode : undefined}
              onComms={pickComms}
              onRebuild={onRebuild}
              onBack={() => setInner(0)}
              onNext={() => setInner(2)}
            />
          )}
          {inner === 2 && picked && (
            <ToolStep
              host={host}
              address={pi?.address ?? ''}
              picked={picked}
              boards={scan}
              controllers={rows}
              scan={tscan ?? 'loading'}
              rows={trows}
              comms={commsMode}
              wire={wire}
              onChange={(r, w) => (setTrows(r), setWire(w))}
              onRescan={runToolScan}
              onBack={() => setInner(1)}
              onNext={() => setInner(3)}
            />
          )}
          {inner === 3 && picked && (
            <PrepStep
              host={host}
              address={pi?.address ?? ''}
              boards={prepList}
              versions={versions}
              caps={caps}
              canAvail={prepCan}
              canIface={typeof tscan === 'object' && tscan !== null && 'canInterface' in tscan ? tscan.canInterface : 'can0'}
              canBitrate={canBitrate ?? null}
              onCanUuid={(key, uuid) => (setTrows((old) => old.map((r) => (r.key === key ? { ...r, bus: 'CAN', uuid } : r))), setRows((old) => old.map((r) => (r.key === key ? { ...r, uuid } : r))))}
              state={flashSt}
              bus={prepBus}
              onState={setFlashSt}
              onBus={(k, b) => setPrepBus((x) => ({ ...x, [k]: b }))}
              onBack={() => setInner(2)}
              onNext={() => setInner(4)}
            />
          )}
          {inner === 4 && picked && (
            <HardwareStep
              state={hw}
              lists={!mainBoard ? { error: 'pick the main board first (Main controller).' } : hwLists}
              printerName={`${picked.printer.name}${picked.printer.sizes.length > 1 && picked.size ? ` ${picked.size}` : ''}`}
              mainBoard={mainBoard ? boardTitle(mainBoard).replace(/^BTT /, '') : 'Main board'}
              idex={headsOf(picked.printer).length > 1}
              toolboards={headsOf(picked.printer).map((h) => (wire[h] === 'board' ? (onHead(trows, h)?.board?.name ?? null) : null))}
              fanPorts={{
                main: mainBoard?.fourPinFans ?? 0,
                toolboards: headsOf(picked.printer).map((h) => (wire[h] === 'board' ? (onHead(trows, h)?.board?.fourPinFans ?? 0) : null)),
              }}
              beaconFound={typeof tscan === 'object' && tscan !== null && 'usb' in tscan && JSON.stringify(tscan.usb).includes('Beacon')}
              onState={setHw}
              motors={motors}
              motionBoards={motionBoards}
              onMotors={onMotors}
              socketMap={socketMap}
              zSwitch={printerDefs?.id === picked.printer.id && !!(printerDefs.d as { zSwitch?: unknown } | null)?.zSwitch}
              zDrives={zDrivesFor(picked.printer.zDrives, picked.size)}
              autotune={autotuneDb}
              autotuneFrom={autotune && autotune !== 'loading' ? autotune.from : undefined}
              onBack={() => setInner(3)}
              onNext={() => setInner(5)}
            />
          )}
          {inner === 5 && picked && (
            <AccessoriesStep
              host={host}
              addons={addons}
              onAddons={setAddons}
              heads={headsOf(picked.printer)}
              unitBoards={(n) => addonBoardList.filter((b) => b.unit === n).map((b) => ({ name: b.name, done: flashSt[b.key]?.st === 'done' }))}
              flashBox={(n) => (
                <AddonFlash
                  host={host}
                  address={pi?.address ?? ''}
                  boards={addonBoardList.filter((b) => b.unit === n)}
                  versions={versions}
                  caps={caps}
                  canAvail={false}
                  canIface="can0"
                  state={flashSt}
                  bus={prepBus}
                  onState={setFlashSt}
                  onBus={(k, b) => setPrepBus((x) => ({ ...x, [k]: b }))}
                />
              )}
              onBack={() => setInner(4)}
              onNext={() => setInner(6)}
            />
          )}
          {inner === 6 && picked && (
            <ExtrasStep
              host={host}
              address={pi?.address}
              addons={addons}
              onAddons={setAddons}
              probes={hw ? hw.heads.map((h) => h.probe) : headsOf(picked.printer).map(() => null)}
              drivers={motorDrivers}
              components={components}
              autotune={autotuneDb}
              onBack={() => setInner(5)}
              onNext={() => setInner(SUMMARY)}
            />
          )}
          {inner === SUMMARY && picked && hw && (
            <SummaryStep
              printerName={`${picked.printer.brand} ${picked.printer.name}${picked.printer.sizes.length > 1 && picked.size ? ` ${picked.size}` : ''}`}
              mainBoard={mainBoard ? boardTitle(mainBoard) : 'None selected'}
              mainDetected={!!mainBoard?.detected || rows.some((r) => r.role === 'main' && r.kind === 'found')}
              mainCanUuid={mainCanUuid}
              mainOnCan={mainRow?.bus === 'CAN'}
              extra={extraBoards.map((b) => boardTitle(b))}
              toolboards={heads.map((h) => {
                const r = wire[h] === 'board' ? onHead(trows, h) : undefined;
                return r?.board ? { name: r.board.name, detected: r.kind === 'found', bus: r.bus, uuid: r.uuid } : null;
              })}
              canSave
              boardsMissing={boardsMissing}
              idex={heads.length > 1}
              hw={hw}
              lists={hwLists && typeof hwLists === 'object' && !('error' in hwLists) ? hwLists : null}
              onHw={setHw}
              motors={motors}
              motionBoards={motionBoards}
              oldSlotNames={!!oldSlots}
              autotune={autotuneDb}
              extraBoards={extraOk}
              addons={addons}
              plugins={willInstall(addons, hw.heads.map((h) => h.probe), motorDrivers)}
              components={components}
              unitFlash={Object.fromEntries(
                addons.mmus
                  .map((_, n) => [n, addonBoardList.filter((b) => b.unit === n)] as const)
                  .filter(([, L]) => L.length)
                  .map(([n, L]) => [n, { done: L.filter((b) => flashSt[b.key]?.st === 'done').length, total: L.length }]),
              )}
              addonNotFlashed={addonBoardList.filter((b) => flashSt[b.key]?.st !== 'done').map((b) => (addons.mmus.length > 1 ? `${b.name} (unit ${(b.unit ?? 0) + 1})` : b.name))}
              files={files}
              onReloadFiles={loadFiles}
              ow={fileOw}
              ig={fileIg}
              onFiles={(ow, ig) => (setFileOw(ow), setFileIg(ig))}
              editable={ravenEditable}
              canEditable
              onEditable={(v) => void switchEditable(v)}
              blockNotes={blockNotes}
              checks={checks}
              ticked={tickedIds}
              onTick={(id, on) => setTicked({ key: checksNow, ids: on ? [...tickedIds.filter((x) => x !== id), id] : tickedIds.filter((x) => x !== id) })}
              onUseOurs={(id) => setUseOurs((u) => (u.includes(id) ? u : [...u, id]))}
              ownNotes={own.notes.filter((x) => !ownUseOurs.includes(x.path))}
              // A13: "Use Configurator's" on a file you changed on the printer = it gets written after all
              ownStates={Object.fromEntries(Object.entries(own.states).map(([p, st]) => [p, st === 'edited' && ownUseOurs.includes(p) ? 'update' : st]))}
              onOwnUseOurs={(path) => setOwnUseOurs((u) => (u.includes(path) ? u : [...u, path]))}
              merged={merged}
              onMerged={(name, text) => setMerged((m) => { const n = { ...m }; if (text === null) delete n[name]; else n[name] = text; return n; })}
              save={save}
              onSave={() => void runSave()}
              onProvision={() => void provisionAddons()}
              provision={provision}
              onEdit={(n) => (setSave({ state: 'edit', stage: 0 }), setFromSummary(true), setInner(n - 1))}
              onBack={() => setInner(6)}
              onNext={onNext}
            />
          )}
          {inner === SUMMARY && picked && !hw && (
            <div className="cfg-wait">
              <span className="spinner" /> Reading your setup from the Pi…
            </div>
          )}
        </div>

        <div className="cfg-col">
        <aside className="cfg-side">
          <h3>Setup progress</h3>
          <ol className="cfg-steps">
            {INNER.map((name, i) => (
              <li key={name} className={i === inner ? 'on' : i <= reached ? 'done' : ''}>
                <button disabled={loadingSaved || (i > 0 && !picked)} onClick={() => setInner(i)}>
                  <span className="n">{i !== inner && i <= reached ? '✓' : i + 1}</span>
                  {name}
                </button>
              </li>
            ))}
          </ol>
          {savedAt && picked && save.state !== 'saved' && (
            <div className="cfg-saved hint">
              ✓ Saved on this computer and the printer {new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ·{' '}
              <button className="lnk" onClick={startOver} data-tip="Forget what you picked here for this printer and begin again at Printer. Nothing on the Pi changes.">
                Start over
              </button>
            </div>
          )}
          <div className="cfg-kv">
            <span>Printer</span>
            <b>{picked ? `${picked.printer.name} ${picked.printer.sizes.length > 1 ? picked.size : ''}`.trim() : '–'}</b>
            {inner === 0 ? (
              <>
                <span>Drivers needed</span>
                <b>{picked ? picked.printer.drivers : '–'}</b>
              </>
            ) : (
              <SideBoards picked={picked} rows={rows} tools={inner >= 2 ? { rows: trows, wire } : undefined} />
            )}
            {inner === 3 && picked && (
              <>
                <span>Firmware</span>
                <b>
                  {prepList.filter((b) => boardReady(b, flashSt[b.key], boardBus(b, prepBus, prepCan), versions ?? { mcus: {} })).length} of {prepList.length} ready
                </b>
              </>
            )}
            {inner >= 4 && hw && (
              <>
                <span>Probe</span>
                <b>{hw.heads.map((h, i) => `${hw.heads.length > 1 ? `T${i} ` : ''}${(hwLists && typeof hwLists === 'object' && !('error' in hwLists) ? hwLists.probes.find((o) => o.id === h.probe)?.title : null) ?? h.probe ?? 'none'}`).join(' · ')}</b>
                <span>MMU</span>
                <b>{addons.mmus.length ? mmuRows(addons.mmus).map((r) => `${mmuKind(r.type)?.name ?? r.type} × ${r.count}`).join(', ') : 'none'}</b>
                <span>Add-ons</span>
                <b>{willInstall(addons, hw.heads.map((h) => h.probe), motorDrivers).length} to install</b>
              </>
            )}
            {inner === 0 && (
              <>
                <span>Library</span>
                <b>{library !== 'loading' ? `${printers.length} printers · ${brandsOf(printers).length} brands` : '–'}</b>
              </>
            )}
          </div>
          {inner === 1 && picked && Array.isArray(rows) && scan !== null && scan !== 'loading' && <SideFound host={host} address={pi?.address ?? ''} rows={rows} />}
          {inner === 2 && picked && tscan !== null && tscan !== 'loading' && <SideTools host={host} address={pi?.address ?? ''} rows={trows} />}
        </aside>
        {/* Hardware: the PT1000 jumper note in its own card under Setup progress (user 2026-12-06), not between the fields. */}
        {(inner === 4 || inner === SUMMARY) && hw && (() => {
          const on = hw.heads.map((h, i) => (pt1000Warning(h, !!tbBoards[i]) ? i : -1)).filter((i) => i >= 0);
          if (!on.length) return null;
          const names = on.map((i) => `${hw.heads.length > 1 ? `T${i} · ` : ''}${tbBoards[i] ? boardTitle(tbBoards[i]!) : 'toolboard'}`);
          return (
            <div className="cfg-side cfg-note">
              <b>⚠ PT1000: set the pull-up jumper</b>
              <p>
                RavenOS uses your toolboard&rsquo;s alternate pull-up resistor for PT1000 sensors ({names.join(', ')}). On most boards that&rsquo;s a jumper: check your board&rsquo;s manual, or Klipper
                stops with ADC temperature errors.
              </p>
            </div>
          );
        })()}
        </div>
      </div>

      {skipAsk && (
        <div className="skipask" role="alertdialog">
          <span>
            <b>Nothing is saved yet. Skip anyway?</b> Your choices here are not written to the printer; only skip if this printer was configured before.
          </span>
          <button className="btn" onClick={() => setSkipAsk(false)}>Stay here</button>
          <button className="btn danger" onClick={() => { setSkipAsk(false); onNext(); }}>Skip anyway</button>
        </div>
      )}
      <div className="navrow cf-nav">
        <button className="btn" onClick={onBack}>← Back</button>
        <span className="cf-state">
          <span className="hint">{save.state === 'saved' ? '✓ Configuration saved' : 'Saving happens in the Summary (inner step 8).'}</span>
        </span>
        <span className="cf-acts">
          <button className="btn" onClick={() => (save.state === 'saved' ? onNext() : setSkipAsk(true))} disabled={!pi || loadingSaved} data-tip="For a Pi that was configured before: go straight to the reboot and check">
            Skip, it’s already configured
          </button>
          <button className="btn primary" disabled={save.state !== 'saved'} onClick={onNext} data-tip={save.state === 'saved' ? undefined : 'Save your configuration in the Summary first'}>
            Next: reboot &amp; check →
          </button>
        </span>
      </div>
    </section>
  );
}

/** Setup progress panel from inner step 2 on: main board, extra MCUs, drivers on hand vs needed; from inner step 3 also the toolboards (all drivers). */
function SideBoards({ picked, rows, tools }: { picked: Picked | null; rows: ControllerRow[]; tools?: { rows: ToolRow[]; wire: WireMap } }) {
  const heads = picked ? headsOf(picked.printer) : [];
  const toolD = tools ? heads.reduce((s, h) => s + (tools.wire[h] === 'board' ? (onHead(tools.rows, h)?.board?.drivers ?? 0) : 0), 0) : 0;
  const need = picked ? (tools ? picked.printer.drivers : motionDriversOf(picked.printer)) : 0;
  const base = driverPlan(rows, need);
  const plan = { ...base, have: base.have + toolD, fit: base.have + toolD >= need };
  const short = (r: ControllerRow) => (r.board ? boardTitle(r.board).replace(/^BTT /, '') : `${r.device?.chip?.toUpperCase() ?? 'Board'} (pick board)`);
  return (
    <>
      <span>Main board</span>
      <b>{plan.main ? short(plan.main) : '–'}</b>
      <span>Extra main boards</span>
      <b>{plan.extra.length ? plan.extra.map(short).join(', ') : 'none'}</b>
      {tools && (
        <>
          <span>Toolboards</span>
          <b>
            {heads
              .map((h) => {
                const r = onHead(tools.rows, h);
                const what = tools.wire[h] === 'main' ? 'main board' : r ? toolTitle(r).replace(/^BTT /, '') : '–';
                return heads.length > 1 ? `${h} ${what}` : what;
              })
              .join(' · ')}
          </b>
        </>
      )}
      <span>Drivers on hand</span>
      <b>{plan.have}</b>
      <span>Drivers needed</span>
      <b>
        {need}{tools ? '' : ' motion'} <span className={plan.fit ? 'okc' : 'warnc'}>{plan.fit ? '✓' : '⚠'}</span>
      </b>
    </>
  );
}

// ---- Inner step 1 · Printer ---------------------------------------------------------

function PrinterStep(props: {
  host: Host;
  address: string;
  printers: LibraryPrinter[];
  picked: Picked | null;
  onPick(p: Picked): void;
  onNext(): void;
}) {
  const { printers, picked } = props;
  const [query, setQuery] = useState('');
  const [brand, setBrand] = useState<string | null>(picked?.printer.brand ?? new URLSearchParams(window.location.search).get('brand')); // ?brand= for screenshots
  const [open, setOpen] = useState(false);
  const brands = useMemo(() => brandsOf(printers), [printers]);
  const found = useMemo(() => searchLibrary(printers, query), [printers, query]);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const chooseBrand = (b: string | null) => {
    setBrand(b);
    setQuery('');
    setOpen(false);
  };
  // "My printer isn't listed" → how to send us its information. ?notlisted opens it (screenshots/reviews).
  const [notListed, setNotListed] = useState(() => new URLSearchParams(window.location.search).has('notlisted'));
  // Screenshots/reviews: ?notready=<printer id> opens with the message shown.
  const [notReady, setNotReady] = useState<LibraryPrinter | null>(() => printers.find((p) => p.id === new URLSearchParams(window.location.search).get('notready') && !p.inLibrary) ?? null);
  // Only printers in our library can be picked; the rest (e.g. VzBot) get the "not available yet" message.
  const pick = (p: LibraryPrinter, size?: string) => !p.inLibrary ? setNotReady(p) : props.onPick({ printer: p, size: size ?? (picked?.printer.id === p.id ? picked.size : p.sizes.at(-1)?.id ?? '') });
  const cur = brands.find((b) => b.name === brand);
  const searching = query.trim() !== '';

  return (
    <div className="ps">
      <div className="eyebrow">Printer · 1 of {INNER.length}</div>
      <h2>Choose your printer</h2>
      <LibraryLine host={props.host} />

      <div className="ps-search" ref={boxRef}>
        <span className="qwrap">
          <span className="mag">⌕</span>
          <input
            className="inp"
            value={query}
            placeholder="Search a brand or model: Voron, VzBot, V-Core, Prusa, 2.4 …"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setOpen(false)}
          />
        </span>
        <button className="ps-brandbtn" onClick={() => setOpen((o) => !o)}>
          {cur && logoOf(cur.name) && <img src={logoOf(cur.name)} alt="" />}
          <b>{cur ? cur.name : 'All brands'}</b>
          <span className="cnt">{cur ? cur.count : brands.length}</span>
          <span className="car">▾</span>
        </button>
        {open && (
          <div className="ps-drop">
            <div className="ps-drop-hd">All brands · most printers first</div>
            {brands.map((b) => (
              <button key={b.name} className={b.name === brand ? 'on' : ''} onClick={() => chooseBrand(b.name)}>
                <BrandLogo name={b.name} />
                <span>
                  <b>{b.name}</b>
                  <span className="hint">{b.kinematics.join(', ') || 'kinematics not listed'}</span>
                </span>
                <span className="cnt">{b.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {brand && !searching && (
        <div className="ps-chips">
          <span className="hint">Other brands</span>
          {brands.map((b) => (
            <button key={b.name} className={`chip${b.name === brand ? ' on' : ''}`} onClick={() => chooseBrand(b.name)}>
              <BrandLogo name={b.name} small />
              {b.name}
            </button>
          ))}
        </div>
      )}

      {searching ? (
        <div className="ps-list">
          <div className="ps-brandbar">
            <b>Search</b>
            <span className="hint">
              {found.printers.length} printer{found.printers.length === 1 ? '' : 's'}
              {found.brands.length ? ` · brands: ${found.brands.map((b) => b.name).join(', ')}` : ''}
            </span>
            <button className="btn sm" onClick={() => setQuery('')}>Clear</button>
          </div>
          {found.printers.map((p) => (
            <PrinterRow key={p.id} {...props} p={p} showBrand onPick={pick} />
          ))}
          {!found.printers.length && <p className="hint ps-none">Nothing found for “{query}”. Try a brand, or pick “My printer isn’t listed”.</p>}
          <OwnBuildRow onClick={() => setNotListed(true)} />
        </div>
      ) : !brand ? (
        <div className="ps-tiles">
          {brands.map((b) => (
            <BrandTile key={b.name} b={b} onClick={() => chooseBrand(b.name)} />
          ))}
          <button className="ps-tile own" onClick={() => setNotListed(true)}>
            <OwnIcon />
            <b>My printer isn’t listed</b>
            <span className="hint">Own build or a printer not in the library yet: help us add it.</span>
          </button>
        </div>
      ) : (
        <div className="ps-list">
          <div className="ps-brandbar">
            <span className="dot ok" />
            <b>{brand}</b>
            <span className="hint">{cur?.count} printers in the library · newest first</span>
            <button className="btn sm" onClick={() => chooseBrand(null)}>← All brands</button>
          </div>
          {familiesOf(printers, brand).map((f) => (
            <div key={f.family} className="ps-fam">
              <h4>
                {f.family}
                <span className="hint">
                  {f.printers.length} version{f.printers.length === 1 ? '' : 's'}
                </span>
              </h4>
              {f.printers.map((p) => (
                <PrinterRow key={p.id} {...props} p={p} onPick={pick} />
              ))}
            </div>
          ))}
          <OwnBuildRow onClick={() => setNotListed(true)} />
        </div>
      )}

      {notListed && <NotListed onClose={() => setNotListed(false)} />}
      {notReady && <NotListed p={notReady} onClose={() => setNotReady(null)} />}

      <div className="ps-next">
        <span className="hint">
          {picked
            ? `${picked.printer.name.startsWith(picked.printer.brand) ? '' : `${picked.printer.brand} `}${picked.printer.name}${picked.printer.sizes.length > 1 ? ` · ${picked.size} mm` : ''}${picked.printer.kinematics ? ` · ${KINEMATICS_LABEL[picked.printer.kinematics]}` : ''} · ${picked.printer.drivers} drivers`
            : 'Pick your printer, then its size on the card.'}
        </span>
        <button className="btn primary" disabled={!picked} onClick={props.onNext}>Next: Main controller →</button>
      </div>
    </div>
  );
}

function PrinterRow({ host, address, p, picked, onPick, showBrand }: { host: Host; address: string; p: LibraryPrinter; picked: Picked | null; onPick(p: LibraryPrinter, size?: string): void; showBrand?: boolean }) {
  const on = picked?.printer.id === p.id;
  // T3: opened with the printer already picked (saved or read from the Pi) → bring its row into view.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight - 90) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [on]);
  return (
    <div
      ref={ref}
      className={`prow${on ? ' on' : ''}`}
      onClick={() => onPick(p)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && onPick(p)}
    >
      <PrinterPic host={host} address={address} p={p} />
      <div className="pmain">
        <b>{showBrand && !p.name.startsWith(p.brand) ? `${p.brand} ${p.name}` : p.name}</b>
        <span className="mono">{printerDetail(p)}</span>
        <span className="pdesc">{p.description}</span>
      </div>
      <div className="seg" onClick={(e) => e.stopPropagation()}>
        {p.sizes.map((s) => (
          <button key={s.id} className={on && picked?.size === s.id ? 'on' : ''} onClick={() => onPick(p, s.id)} data-tip={s.x && s.y && s.z ? `${s.x} × ${s.y} × ${s.z} mm` : undefined}>
            {s.id}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The printer's photo, or a drawn stand-in (marked "drawn") when there is none. */
function PrinterPic({ host, address, p }: { host: Host; address: string; p: LibraryPrinter }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (address && p.inLibrary) void host.pi.printerImage(address, p.id).then((u) => live && setSrc(u), () => live && setSrc(null));
    else setSrc(null);
    return () => {
      live = false;
    };
  }, [host, address, p]);
  const photo = photoOf(p);
  if (photo) return <img className="ppic" src={photo} alt="" />;
  if (src) return <img className="ppic" src={src} alt="" />;
  if (src === undefined) return <span className="ppic" />; // reading it: no drawing that jumps to a photo
  const size = Number(p.sizes.at(-1)?.id) || 300;
  const kind = p.draw ?? (p.kinematics === 'hybrid-corexy-idex' ? 'idex' : p.kinematics === 'cartesian' || p.kinematics === 'corexz' ? 'cart' : p.kinematics === 'delta' ? 'delta' : 'cube');
  return (
    <span className="ppic drawn" data-tip="No photo in the library yet. Drawn from the printer’s definition: kinematics and size.">
      <span className="draw" dangerouslySetInnerHTML={{ __html: drawPrinter(kind, size, false) }} />
      <span className="lbl">drawn</span>
    </span>
  );
}


function NotListed({ p, onClose }: { p?: LibraryPrinter; onClose(): void }) {
  const name = p ? (p.name.startsWith(p.brand) ? p.name : `${p.brand} ${p.name}`) : '';
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel box" role="dialog" aria-labelledby="nl-t">
        <div className="eyebrow">{p ? 'Not available yet' : 'My printer isn’t listed'}</div>
        <h2 id="nl-t">{p ? `The ${name} can’t be set up yet` : 'Help us add your printer'}</h2>
        <p>
          {p ? 'There’s no tested configuration for this printer yet, so it can’t be used with RavenOS at this point.' : 'Not every printer can be set up yet.'}{' '}
          <b>We’re looking into it.</b>
        </p>
        <p>
          {p ? 'Want it added?' : 'Want yours added?'} Tell us the <b>manufacturer and the printer’s name</b> in <b>#printer-submissions</b> on our Discord, or on GitHub. We find
          the maker’s documents and add it to our library.
        </p>
        <div className="dn-actions">
          <a className="btn" href={DISCORD} target="_blank" rel="noreferrer">
            Open our Discord
          </a>
          <a className="btn" href={GITHUB_REQUESTS} target="_blank" rel="noreferrer">
            Ask on GitHub
          </a>
          <button className="btn primary" onClick={onClose} autoFocus>
            {p ? 'Choose another printer' : 'Back to the list'}
          </button>
        </div>
      </div>
    </div>
  );
}

function BrandLogo({ name, small }: { name: string; small?: boolean }) {
  const src = logoOf(name);
  return <span className={`blogo${small ? ' sm' : ''}`}>{src ? <img src={src} alt="" /> : name.slice(0, 2)}</span>;
}

function BrandTile({ b, onClick }: { b: Brand; onClick(): void }) {
  return (
    <button className="ps-tile" onClick={onClick}>
      <span className="logo">{logoOf(b.name) ? <img src={logoOf(b.name)} alt="" /> : <b>{b.name}</b>}</span>
      <b>{b.name}</b>
      <span className="hint">
        {b.count} printer{b.count === 1 ? '' : 's'}
        {b.kinematics.length ? ` · ${b.kinematics.join(', ')}` : ''}
      </span>
    </button>
  );
}

function OwnBuildRow({ onClick }: { onClick(): void }) {
  return (
    <div className="prow own" role="button" tabIndex={0} onClick={onClick} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <span className="ppic drawn">
        <OwnIcon />
      </span>
      <div className="pmain">
        <b>My printer isn’t listed</b>
        <span className="mono">own build · or a printer not in the library yet</span>
        <span className="pdesc">Send us its information and we’ll add it.</span>
      </div>
    </div>
  );
}

function OwnIcon() {
  return (
    <svg viewBox="0 0 64 64" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M32 6 56 19v26L32 58 8 45V19Z" />
      <path d="M8 19l24 13 24-13M32 32v26" />
      <path d="M20 38l12 7 12-7" opacity=".5" />
    </svg>
  );
}

/** The library line (Q523 §5): the lists are part of this app. Files that failed our checks are listed, never a crash. */
function LibraryLine(props: { host: Host }) {
  const [failed, setFailed] = useState<LibraryFailure[] | null>(null);
  const [error, setError] = useState('');
  const [showFailed, setShowFailed] = useState(false);
  useEffect(() => {
    let live = true;
    props.host.pi.libraryStatus().then(
      (s) => live && setFailed(s.failed),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [props.host]);
  if (!failed && !error) return null;
  return (
    <div className="rdata">
      {error ? <div className="rdata-err">{error}</div> : <span className="rdata-line">Library data: built into this app</span>}
      {failed && failed.length > 0 && (
        <div className="rdata-failed">
          <button className="linkbtn" onClick={() => setShowFailed((o) => !o)}>
            Couldn’t read {failed.length} file{failed.length === 1 ? '' : 's'} (skipped) {showFailed ? '▴' : '▾'}
          </button>
          {showFailed && (
            <ul>
              {failed.map((f) => (
                <li key={f.file}>
                  <code>{f.file.replace(/^configuration\//, '')}</code>: {f.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
