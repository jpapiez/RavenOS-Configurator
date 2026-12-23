// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * What the UI needs from the shell it runs in (desktop app, server, Print Center).
 * DESIGN §5 "host interface".
 */
import { buildRecordOk, type BuildRecord } from './build-record';
import type { FoundAddon, AppUpdateCheck } from '@r3dtech/core';
import {
  emmcMessage,
  type EmmcStage,
  type EmmcStatus,
  type FlashRequest,
  EMPTY_PRINTER_FILE,
  macroNameOk,
  type AddonState,
  type OwnWriteResult,
  type OwnCheck,
  type MainsailUi,
  type MainsailPrinterInfo,
  type MainsailRestoreResult,
  type RavenSaveState,
  type BlockNote,
  type BuildCheck,
  type SaveLists,
  type OwnSave,
  filesAfter,
  effectiveConfig,
  buildChecks,
  type RavenWriteResult,
  SAMPLE_MANIFEST,
  applyUpstreamVersions,
  type UpstreamVersions,
  configFilesFrom,
  type ConfigFile,
  slotLookup,
  printerSockets,
  type KlipperConfig,
  hwDefaultsFromData,
  hwListsFromData,
  libraryAsFiles,
  libraryFileSet,
  printersFromFiles,
  folderOfBoardPath,
  SAMPLE_UNKNOWN,
  SAMPLE_SERIAL,
  SAMPLE_CAN,
  optionsFrom, withAllSensors,
  type HwLists,
  fromMoonrakerSerial,
  fromMoonrakerCan,
  type ToolScan,
  type KlipperVersions,
  type EngineCaps,
  type UpdateFlashAction,
  type UpdateFlashState,
  BASE_CAPS,
  boardsFromFiles,
  unknownDevices,
  parseManifest,
  sameHost,
  UPDATE_MANAGER_OFF,
  upsertPrinter,
  type BoardScan,
  type ConnectionSummary,
  type DoneCheck,
  type ConfigSnapshot,
  type FoundPrinter,
  type InstallingPi,
  type IpInUse,
  type LibraryPrinter,
  type LibraryStatus,
  type Manifest,
  type PairedPrinter,
  type PrinterFile,
  type GithubCompare,
  type UpdateEvent,
  type UpdateRunResult,
  type UpdateStatus,
  type CommsMode,
  type BoardWho,
  type BuildSettings,
  type CommsSetup,
  type Drive,
  type Profile,
  type WriteEvent,
  type InstallPicks,
  type InstallPiece,
  type InstallStatus,
  updateResultLine,
} from '@r3dtech/core';

/** Step 6: the update manager's status plus what Moonraker can't tell (Klipper's version, restarts). */
export interface UpdatesSnapshot {
  status: UpdateStatus;
  /** printer.info software_version, for a Klipper Moonraker can't read. */
  klipperVersion?: string;
  /** The app's own GitHub check for copies Moonraker can't follow. */
  github?: Record<string, GithubCompare>;
  /** What each update restarts, from moonraker.conf. */
  managedServices?: Record<string, string[]>;
  /** print_stats state: no updates while printing or paused. */
  printState?: string;
}

/** Step 8: reboot stages and backup progress. */
export type DoneEvent =
  | { type: 'stage'; stage: 'down' | 'gone' | 'back' | 'klipper'; secs: number; state?: string }
  | { type: 'backup'; n: number; total: number; what: string };

export interface CheckResult {
  checks: DoneCheck[];
  klipperVersion?: string;
}

export interface BackupResult {
  folder: string;
  files: number;
  bytes: number;
  /** Moonraker database namespaces it wouldn't hand out. */
  skipped: string[];
  /** Config folders left out because they are installed software (e.g. an old RatOS/). */
  softwareSkipped: string[];
}

/** Talking to a Pi on the network (step 5 on). The desktop app runs this in its main process (no CORS, raw network access). */
export interface PiAccess {
  /** True in the browser preview: a made-up Pi that boots in ~12 s. */
  simulated: boolean;
  resolve(name: string): Promise<string[]>;
  probe(host: string): Promise<FoundPrinter | null>;
  scan(): Promise<FoundPrinter[]>;
  /** Q189: Pis whose install page (port 7130) answers, still installing; optional (the preview has none). */
  scanInstalling?(): Promise<InstallingPi[]>;
  /** Q298: is something already at this IP (step 5's static IP)? Optional (missing = not checked). */
  ipInUse?(ip: string): Promise<IpInUse>;
  /** Option B: the Pi's install progress while it installs on first start; null = no answer. */
  installStatus(host: string): Promise<InstallStatus | null>;
  /** Option B: start again at the failed piece. */
  installRetry(host: string): Promise<void>;
  /** Q365: one piece's own install lines (a finished piece clicked open); null = no answer. */
  installLog(host: string, piece: string): Promise<string[] | null>;
  connect(address: string): Promise<{ summary: ConnectionSummary; clockOffsetMs?: number }>;
  listPrinters(): Promise<PairedPrinter[]>;
  savePrinter(p: SavePrinter): Promise<PairedPrinter>;
  /** Step 6: cached status, or refresh=true to check GitHub (takes a few seconds). */
  updates(address: string, refresh?: boolean): Promise<UpdatesSnapshot>;
  /** Step 6: install these updates one by one; progress arrives through onEvent. */
  runUpdates(address: string, names: string[], onEvent: (e: UpdateEvent) => void): Promise<UpdateRunResult>;
  /** Step 7: the printer library (our own library, in the app). */
  printers(address: string): Promise<LibraryPrinter[]>;
  /** Library files that failed our checks (the library itself is part of the app, Q523). */
  libraryStatus(): Promise<LibraryStatus>;
  /** Step 7: a printer's picture as a data: URL, or null (the screen draws one). */
  printerImage(address: string, id: string): Promise<string | null>;
  /** Step 7 · Main controller: our board library plus what the scan found on the Pi's USB. */
  boards(address: string): Promise<BoardScan>;
  /** Step 7: a board's photo as a data: URL, or null (the screen draws one). */
  boardImage(address: string, id: string): Promise<string | null>;
  /** Add-ons: an MMU/MCU unit's photo from our library as a data: URL, or null. */
  unitImage(id: string): Promise<string | null>;
  /** Step 7: open a board's manual (PDF) or wiring diagram (our library). */
  boardFile(address: string, id: string, kind: 'manual' | 'wiring'): Promise<BoardFileResult>;
  /** Step 7 · Toolboards: Klipper/Katapult devices on USB and the CAN UUIDs on the given interface (Moonraker). */
  toolboards(address: string, canInterface?: string): Promise<ToolScan>;
  /** Step 7 · Board preparation: Klipper on the Pi and on each connected MCU (Moonraker; empty when Klipper isn't ready). */
  klipperVersions(address: string): Promise<KlipperVersions>;
  /** What our flasher can do. */
  engineCaps(address: string): Promise<EngineCaps>;
  /** Q101: "Your boards need flashing" from the printer's RavenOS Moonraker part; `what` = press Start / Cancel / Close. null = no RavenOS part on this printer. */
  ravenosFlash(address: string, what?: UpdateFlashAction): Promise<RavenosFlash | null>;
  /** Flash a controller board: "auto" (runs Klipper, at `device`) or "dfu" (in DFU mode). Builds the firmware first; resolves when it's back at its path. `onLine` gets what the Pi does meanwhile. */
  flashBoard(address: string, boardPath: string, method: 'auto' | 'dfu' | 'can', device?: string, onLine?: (line: string) => void, opts?: FlashOpts): Promise<{ uuid?: string }>;
  /** The Pi's CAN interface and bitrate ; null = none. */
  canInterface(address: string, iface?: string): Promise<CanInterfaceInfo | null>;
  /** A board in DFU mode on the Pi's USB. */
  dfuDetect(address: string, boardPath: string): Promise<boolean>;
  /** The board shows up at its path (toolboards: at its -t<n> path). */
  boardDetect(address: string, boardPath: string, who?: BoardWho): Promise<boolean>;
  /** Build the firmware and save it as firmware.bin (SD card); the saved path, or null when cancelled. */
  sdFirmware(address: string, boardPath: string, canBitrate?: number, canBridge?: boolean, who?: BoardWho): Promise<string | null>;
  /** The board's BOOT picture, or null. */
  dfuImage(address: string, boardPath: string): Promise<string | null>;
  /** Step 7 · Hardware & add-ons: the printer's default toolheads (raw, for fromPrinterDefaults). */
  hwDefaults(address: string, printerId: string): Promise<unknown>;
  /** Every option list for this configuration (listQueryConfig), worked out per board. */
  hwLists(address: string, config: Record<string, unknown>): Promise<HwLists>;
  /** Motors & drivers: the default slot per motor on a board (null = none). extruderless: every toolhead has a toolboard. */
  slotLookup(address: string, boardPath: string, axes: string[], extruderless: boolean): Promise<Record<string, string | null>>;
  /** The socket per motor in Klipper's running config: "none" = no steppers yet (new install), null = no match. */
  printerSockets(address: string, boardPath: string, axes: string[], config: KlipperConfig): Promise<{ slots: Record<string, string | null> } | 'none' | null>;
  /** USB / CAN / Mix (design-comms-mode.md): the Pi's setting, this PC's copy and Klipper's parsed config. */
  comms(address: string): Promise<CommsInfo>;
  /** Saves the mode on this PC. */
  setComms(address: string, mode: CommsMode): Promise<{ onPi: boolean }>;
  /** Summary · save: your own files (your macro folder, r3dtech-own.cfg) + their include lines in printer.cfg. */
  writeOwnFiles(address: string, addons: AddonState, useOurs?: string[]): Promise<OwnWriteResult>;
  /** Q348: your files on the printer the save would leave alone (changed there / not in your folder); A13: each file's state. */
  ownCheck(address: string, addons: AddonState): Promise<OwnCheck>;
  /** Mainsail UI restore: the printer's macros, kinematics and axis limits (the card's checks). */
  mainsailInfo(address: string): Promise<MainsailPrinterInfo>;
  /** Step 10: the picked parts of the Mainsail UI file into Moonraker. */
  mainsailRestore(address: string, ui: MainsailUi): Promise<MainsailRestoreResult>;
  /** Driver tuning (Q152 = 1): TMC Autotune's motor list from the printer, its GitHub or this PC's last copy; null = never read. */
  autotuneMotors(address: string): Promise<AutotuneList | null>;
  /** T6 step 7: our save. The review rows for RavenOS.cfg + printer.cfg (compare only), boards not found, the "Make editable" switch. */
  ravenFiles(address: string, st: RavenSaveState, lists?: SaveLists, own?: OwnSave): Promise<{ rows: ConfigFile[]; missing: string[]; editable: boolean; blockNotes?: BlockNote[]; checks?: BuildCheck[] }>;
  /** Back up next to each file and write; allowed while printing. */
  ravenSave(address: string, st: RavenSaveState, overwriteFiles: string[], skipFiles: string[], mergedFiles?: MergedFile[], backups?: boolean, own?: OwnSave): Promise<{ files: RavenWriteResult[]; own?: OwnWriteResult }>;
  ravenSetEditable(address: string, editable: boolean): Promise<boolean>;
  /** Q31: restart Klipper unless a print runs. */
  ravenRestart(address: string): Promise<'restarted' | 'printing'>;
  /** §2a: installs one add-on the hardware needs on the Pi (ravenos-addon.sh): 'installed' (changed) | 'already'. */
  installAddon(address: string, id: string, onLine?: (line: string) => void): Promise<'installed' | 'already'>;
  /** A4: removes an add-on nothing uses any more: 'removed' (changed) | 'absent' (wasn't there) | 'later' (a print is running). */
  removeAddon(address: string, id: string, onLine?: (line: string) => void): Promise<'removed' | 'absent' | 'later'>;
  /** Q596: what a GitHub link brings; throws the reason when it can't be added. */
  checkGithubAddon(link: string): Promise<GithubAddonInfo>;
  installLinked(address: string, link: string, onLine?: (line: string) => void): Promise<'installed' | 'already'>;
  /** Removes add-ons whose link isn't in `links` any more. */
  removeUnlinked(address: string, links: string[]): Promise<UnlinkedRow[]>;
  /** Step 7: config file dates, to notice a saved configuration. */
  configSnapshot(address: string): Promise<ConfigSnapshot>;
  /** Step 8: where backups go unless you pick another folder. */
  backupFolder(): Promise<string>;
  /** Step 8: the system folder picker; null when cancelled. */
  chooseBackupFolder(): Promise<string | null>;
  openFolder(path: string): Promise<void>;
  /** Step 8: reboot the Pi and wait until Klipper has started again. */
  reboot(address: string, onEvent: (e: DoneEvent) => void): Promise<{ secs: number; klippyState?: string }>;
  check(address: string): Promise<CheckResult>;
  backup(address: string, printerName: string, folder: string, onEvent: (e: DoneEvent) => void): Promise<BackupResult>;
}

/** Settings for one flash (core FlashRequest without the method), plus the CAN interface. */
export type FlashOpts = Omit<FlashRequest, 'method'> & { iface?: string };
/** Q101: the flash state on the printer + whether it has a Beacon (shown as "not touched"). */
export interface RavenosFlash {
  st: UpdateFlashState;
  beacon: boolean;
}

export interface CanInterfaceInfo {
  exists: boolean;
  up: boolean;
  bitrate: number | null;
}

export type BoardFileResult = 'opened' | 'missing';
export interface CommsInfo {
  pi: CommsMode | null;
  pc: CommsMode | null;
  config: Record<string, Record<string, unknown>>;
  /** Klipper's config was read (missing or false: Klipper wasn't ready, config is empty for that reason). */
  configRead?: boolean;
}

/** Q596: what a GitHub link brings into Klipper, for the user to see before adding it. */
export type GithubAddonInfo = Omit<FoundAddon, 'addon'>;
/** An add-on whose link is off the list: removed, waits for the print, or stays because the printer's config uses it. */
export interface UnlinkedRow {
  name: string;
  state: 'removed' | 'later' | 'kept';
}

/** TMC Autotune's motor_database.cfg text: from the printer, else its GitHub (Q593), else this PC's last copy. */
export interface AutotuneList {
  text: string;
  from: 'printer' | 'github' | 'copy';
}
/** Preview only: the names TMC Autotune's list has for motors in our library (steps only; no copy of its data). */
const SAMPLE_AUTOTUNE_DB = [
  ['bondtech-42h030h-1504a-001', 200],
  ['bondtech-acc01stm41280', 200],
  ['ldo-42sth48-2504ac', 200],
  ['ldo-42sth40-1684ac', 200],
  ['ldo-42sth48-2004mah', 400],
  ['ldo-42sth48-2004ac', 200],
  ['ldo-42sth25-1404mac', 400],
  ['ldo-36sth20-1004ahg', 200],
  ['ldo-36sth17-1004ahg', 200],
  ['ldo-35sth48-1684ah', 200],
]
  .map(([n, s]) => `[motor_constants ${n}]\nsteps_per_revolution: ${s}\n`)
  .join('\n');

export interface MergedFile {
  fileName: string;
  content: string;
}

export interface SavePrinter {
  name: string;
  address: string;
  piModel?: string;
  os?: string;
}

/** Steps 3–4: this PC's defaults, drives, profiles and Build & write (desktop: image.cjs). */
export interface PcDefaults {
  timezone: string;
  locale: string;
  sshKeys: { path: string; line: string }[];
}
export interface BuildJob {
  osName: string;
  version: string;
  url: string;
  sha256: string;
  size: number;
  device: string;
  driveName: string;
  settings: BuildSettings;
  comms: CommsSetup;
  /** Save the image file here instead of writing a drive. */
  saveTo?: string;
  /** Option B: what the Pi installs (step 3 web page, step 1 Pi). */
  picks?: InstallPicks;
}
/** The official Raspberry Pi OS Lite (64-bit), from Raspberry Pi Imager's list. */
export interface OfficialOs {
  name: string;
  /** Release date, e.g. 2026-12-05 */
  version: string;
  url: string;
  sha256: string;
  size: number;
  devices: string[];
}
export interface ImageAccess {
  /** Browser preview: made-up drives and a build that only pretends. */
  simulated: boolean;
  pcDefaults(): Promise<PcDefaults>;
  /** Q18: a new key for this printer (no passphrase); `line` = the new key, picked in the field. */
  makeSshKey(hostname: string): Promise<{ keys: PcDefaults['sshKeys']; line: string }>;
  drives(): Promise<Drive[]>;
  profiles(): Promise<Profile[]>;
  saveProfile(name: string, settings: BuildSettings): Promise<{ keyring: boolean }>;
  /** The system's save dialog; null when cancelled. */
  savePath(suggested: string): Promise<string | null>;
  /** Option B: the plain Raspberry Pi OS step 6 writes. */
  officialOs(): Promise<OfficialOs>;
  build(job: BuildJob, onEvent: (e: WriteEvent) => void): Promise<void>;
  cancel(): Promise<void>;
  /** Q12/Q13: back up the drive before it's erased: the whole drive as an image file, or printer files only. */
  backup(device: string, kind: BackupKind, onEvent: (e: BackupEvent) => void): Promise<DriveBackupResult>;
  cancelBackup(): Promise<void>;
  /** Opens the file manager on a saved backup. */
  showBackup(path: string): Promise<void>;
  /**
   * eMMC (docs/design-emmc.md): waits for a Compute Module in USB boot mode, runs rpiboot and resolves once its eMMC is a
   * drive. Rejects with an EmmcError (stage = what went wrong, message = plain words).
   */
  openEmmc(onStatus: (s: EmmcStatus) => void): Promise<{ module: 'cm4' | 'cm5' | null; device: string }>;
  cancelEmmc(): Promise<void>;
}

export type EmmcError = Error & { stage: EmmcStage };
/** The main process sends "stage|message" (Electron passes only the message). */
function emmcError(e: unknown): EmmcError {
  const raw = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  const m = /^(\w+)\|([\s\S]*)$/.exec(raw);
  return Object.assign(new Error(m ? m[2] : raw), { stage: (m?.[1] ?? 'failed') as EmmcStage });
}

/** The main process asks for this computer's admin password (error = the last one was wrong); pi = the printer Pi's password instead. */
export interface AdminPasswordAsk {
  id: number;
  reason: string;
  error?: string;
  pi?: { user: string; host: string };
}

export type BackupKind = 'image' | 'files';
/** password/mount: waiting · image/files: progress (total 0 = unknown). */
export interface BackupEvent {
  phase: 'password' | 'mount' | 'image' | 'files';
  detail?: string;
  done?: number;
  total?: number;
  bytesPerSec?: number;
  file?: string;
}
export interface DriveBackupResult {
  kind: BackupKind;
  path: string;
  /** Size saved (the image: compressed). */
  bytes: number;
  files?: number;
  hostname?: string;
  secs: number;
}

/** Q15: the build saved after every step (desktop: a file per printer, passwords keyring-encrypted). */
export interface BuildStore {
  /** The newest saved build, or null when there's none or it was finished. */
  latest(): Promise<BuildRecord | null>;
  save(r: BuildRecord): Promise<void>;
}

/** Q22: step 9's choices per printer (key = the printer's name), saved as you go; cleared after the Summary saved. */
export interface ProgressStore {
  /** address = the printer: its copy on the Pi (Moonraker DB) counts too, the newer one wins (T3). */
  load(key: string, address?: string): Promise<unknown>;
  save(key: string, data: unknown, address?: string): Promise<void>;
  clear(key: string, address?: string): Promise<void>;
  /** T3: nothing saved anywhere → the printer type read from its running config (printers/<id>/<size>.cfg), best first. */
  guessPrinter(address: string): Promise<{ id: string; size: string }[]>;
}

/** Q42: "Configurator" clicked in a printer's Mainsail sidebar. host = how the PC reached the Pi; name = its hostname. */
export interface OpenLink {
  host: string;
  name: string;
}

export type AppUpdateStep = { step: 'download'; pct: number } | { step: 'install' };
/** L6: the app's own updates. Desktop only. */
export interface AppUpdateAccess {
  version(): Promise<string>;
  check(): Promise<AppUpdateCheck>;
  /** Why Install can't run now, or null. */
  blocked(): Promise<string | null>;
  install(): Promise<void>;
  cancel(): Promise<void>;
  page(): Promise<void>;
  on(cb: (s: AppUpdateStep) => void): () => void;
}

export interface Host {
  kind: 'desktop' | 'web';
  /** Links from Mainsail's "Configurator": the one the app was started with (once), then live ones. Desktop only. */
  links?: { initial(): Promise<OpenLink | null>; on(cb: (l: OpenLink) => void): () => void };
  appUpdate?: AppUpdateAccess;
  builds: BuildStore;
  progress: ProgressStore;
  /** Short text for the sidebar footer, e.g. "Linux". */
  platformLabel: string;
  loadManifest(): Promise<Manifest>;
  /** True if this release is already in the download cache. */
  isCached(sha256: string | undefined): Promise<boolean>;
  pi: PiAccess;
  image: ImageAccess;
}

/** Shape the Electron preload script puts on `window.r3dtech`. */
export interface DesktopBridge {
  platform: string;
  openLinkInitial(): Promise<OpenLink | null>;
  onOpenLink(cb: (l: OpenLink | { focus: true }) => void): () => void;
  isCached(sha256: string): Promise<boolean>;
  appVersion(): Promise<string>;
  appUpdateCheck(): Promise<AppUpdateCheck>;
  appUpdateBlocked(): Promise<string | null>;
  appUpdateInstall(): Promise<void>;
  appUpdateCancel(): Promise<void>;
  appUpdatePage(): Promise<void>;
  onAppUpdate(cb: (s: AppUpdateStep) => void): () => void;
  imgManifest(): Promise<unknown>;
  /** Q323: newest upstream versions (component name → tag), live or the last ones found. */
  imgUpstreamVersions?(): Promise<UpstreamVersions>;
  imgPcDefaults(): Promise<PcDefaults>;
  imgMakeSshKey(hostname: string): Promise<{ keys: PcDefaults['sshKeys']; line: string }>;
  imgDrives(): Promise<Drive[]>;
  imgProfiles(): Promise<Profile[]>;
  imgProfileSave(name: string, settings: BuildSettings): Promise<{ keyring: boolean }>;
  imgSavePath(suggested: string): Promise<string | null>;
  imgOfficialOs(): Promise<OfficialOs>;
  imgBuild(job: BuildJob): Promise<{ ok: boolean }>;
  imgCancel(): Promise<boolean>;
  imgBackup(device: string, kind: BackupKind): Promise<DriveBackupResult>;
  imgBackupCancel(): Promise<boolean>;
  imgBackupShow(path: string): Promise<void>;
  onImgBackupEvent(cb: (e: BackupEvent) => void): () => void;
  /** Our own admin password box: the answer (null = Cancel) for box `id`. */
  adminPassword(id: number, pw: string | null): Promise<boolean>;
  onAdminPasswordAsk(cb: (a: AdminPasswordAsk) => void): () => void;
  onAdminPasswordClose(cb: (id: number) => void): () => void;
  buildLatest(): Promise<unknown>;
  buildSave(r: BuildRecord): Promise<void>;
  progressLoad(key: string, address?: string): Promise<unknown>;
  progressSave(key: string, data: unknown, address?: string): Promise<void>;
  progressClear(key: string, address?: string): Promise<void>;
  piDetectPrinter(address: string): Promise<{ id: string; size: string }[]>;
  onImgEvent(cb: (e: WriteEvent) => void): () => void;
  emmcOpen(): Promise<{ module: 'cm4' | 'cm5' | null; device: string }>;
  emmcCancel(): Promise<boolean>;
  onEmmcEvent(cb: (s: EmmcStatus) => void): () => void;
  piResolve(name: string): Promise<string[]>;
  piProbe(host: string): Promise<FoundPrinter | null>;
  piScan(): Promise<FoundPrinter[]>;
  piScanInstalling(): Promise<InstallingPi[]>;
  piIpInUse(ip: string): Promise<IpInUse>;
  piInstallStatus(host: string): Promise<InstallStatus | null>;
  piInstallRetry(host: string): Promise<boolean>;
  piInstallLog(host: string, piece: string): Promise<string[] | null>;
  piConnect(address: string): Promise<{ summary: ConnectionSummary; clockOffsetMs?: number }>;
  printersList(): Promise<PairedPrinter[]>;
  printersSave(p: SavePrinter): Promise<PairedPrinter>;
  updatesStatus(address: string, refresh: boolean): Promise<UpdatesSnapshot>;
  updatesRun(address: string, names: string[]): Promise<UpdateRunResult>;
  onUpdatesEvent(cb: (e: UpdateEvent) => void): () => void;
  enginePrinters(address: string): Promise<LibraryPrinter[]>;
  libraryStatus(): Promise<LibraryStatus>;
  enginePrinterImage(address: string, id: string): Promise<string | null>;
  engineBoards(address: string): Promise<BoardScan>;
  engineBoardImage(address: string, id: string): Promise<string | null>;
  engineUnitImage(id: string): Promise<string | null>;
  engineBoardFile(address: string, id: string, kind: 'manual' | 'wiring'): Promise<BoardFileResult>;
  engineCaps(address: string): Promise<EngineCaps>;
  ravenosFlash(address: string, what?: UpdateFlashAction): Promise<RavenosFlash | null>;
  piToolboards(address: string, canInterface?: string): Promise<ToolScan>;
  piKlipperVersions(address: string): Promise<KlipperVersions>;
  engineFlash(address: string, boardPath: string, method: 'auto' | 'dfu' | 'can', device?: string, opts?: FlashOpts): Promise<{ uuid?: string }>;
  engineCanInterface(address: string, iface?: string): Promise<CanInterfaceInfo | null>;
  onFlashEvent(cb: (e: { line: string }) => void): () => void;
  engineDfuDetect(address: string, boardPath: string): Promise<boolean>;
  engineBoardDetect(address: string, boardPath: string, who?: BoardWho): Promise<boolean>;
  engineSdFirmware(address: string, boardPath: string, canBitrate?: number, canBridge?: boolean, who?: BoardWho): Promise<string | null>;
  engineDfuImage(address: string, boardPath: string): Promise<string | null>;
  engineHwDefaults(address: string, printerId: string): Promise<unknown>;
  engineHwLists(address: string, config: Record<string, unknown>): Promise<Record<string, unknown>>;
  engineSlotLookup(address: string, boardPath: string, axes: string[], extruderless: boolean): Promise<Record<string, string | null>>;
  enginePrinterSockets(address: string, boardPath: string, axes: string[], config: KlipperConfig): Promise<{ slots: Record<string, string | null> } | 'none' | null>;
  piComms(address: string): Promise<CommsInfo>;
  piSetComms(address: string, mode: CommsMode): Promise<{ onPi: boolean }>;
  writeOwnFiles(address: string, addons: AddonState, useOurs?: string[]): Promise<OwnWriteResult>;
  ownCheck(address: string, addons: AddonState): Promise<OwnCheck>;
  mainsailInfo(address: string): Promise<MainsailPrinterInfo>;
  mainsailRestore(address: string, ui: MainsailUi): Promise<MainsailRestoreResult>;
  ravenFiles(address: string, st: RavenSaveState, lists?: SaveLists, own?: OwnSave): Promise<{ rows: unknown; missing: string[]; editable: boolean; blockNotes?: BlockNote[]; checks?: BuildCheck[] }>;
  piAutotuneMotors(address: string): Promise<AutotuneList | null>;
  ravenSave(address: string, st: RavenSaveState, overwriteFiles: string[], skipFiles: string[], mergedFiles?: MergedFile[], backups?: boolean, own?: OwnSave): Promise<{ files: RavenWriteResult[]; own?: OwnWriteResult }>;
  ravenSetEditable(address: string, editable: boolean): Promise<boolean>;
  ravenRestart(address: string): Promise<'restarted' | 'printing'>;
  installAddon(address: string, id: string): Promise<'installed' | 'already'>;
  removeAddon(address: string, id: string): Promise<'removed' | 'absent' | 'later'>;
  checkGithubAddon(link: string): Promise<GithubAddonInfo>;
  installLinked(address: string, link: string): Promise<'installed' | 'already'>;
  removeUnlinked(address: string, links: string[]): Promise<UnlinkedRow[]>;
  onAddonEvent(cb: (e: { id: string; line: string }) => void): () => void;
  configSnapshot(address: string): Promise<ConfigSnapshot>;
  doneDefaultFolder(): Promise<string>;
  doneChooseFolder(): Promise<string | null>;
  doneOpenFolder(path: string): Promise<void>;
  doneReboot(address: string): Promise<{ secs: number; klippyState?: string }>;
  doneCheck(address: string): Promise<CheckResult>;
  doneBackup(address: string, name: string, root: string): Promise<BackupResult>;
  onDoneEvent(cb: (e: DoneEvent) => void): () => void;
}

declare global {
  interface Window {
    r3dtech?: DesktopBridge;
  }
}

/** The real images.json doesn't exist yet: the sample, unless the desktop app has a local images.json (our own build). */
async function loadManifest(bridge?: DesktopBridge): Promise<Manifest> {
  const local = bridge ? await bridge.imgManifest().catch(() => null) : null;
  const live = bridge?.imgUpstreamVersions ? await bridge.imgUpstreamVersions().catch(() => null) : null;
  return applyUpstreamVersions(parseManifest(local ?? structuredClone(SAMPLE_MANIFEST)), live);
}

const PLATFORM_LABEL: Record<string, string> = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };

export function detectHost(): Host {
  const bridge = window.r3dtech;
  if (bridge) {
    return {
      kind: 'desktop',
      links: {
        initial: () => bridge.openLinkInitial().catch(() => null),
        on: (cb) => bridge.onOpenLink((l) => {
          if ('host' in l) cb(l);
        }),
      },
      appUpdate: {
        version: () => bridge.appVersion(),
        check: () => bridge.appUpdateCheck(),
        blocked: () => bridge.appUpdateBlocked(),
        install: () => bridge.appUpdateInstall(),
        cancel: () => bridge.appUpdateCancel(),
        page: () => bridge.appUpdatePage(),
        on: (cb) => bridge.onAppUpdate(cb),
      },
      platformLabel: PLATFORM_LABEL[bridge.platform] ?? bridge.platform,
      loadManifest: () => loadManifest(bridge),
      builds: {
        latest: async () => {
          const r = await bridge.buildLatest().catch(() => null);
          return buildRecordOk(r) ? r : null;
        },
        save: (r) => bridge.buildSave(r),
      },
      progress: {
        load: (k, a) => bridge.progressLoad(k, a).catch(() => null),
        // Plain JSON first: Electron's channel refuses values it can't copy (the preview's localStorage just drops them).
        save: (k, d, a) => bridge.progressSave(k, JSON.parse(JSON.stringify(d)) as unknown, a),
        clear: (k, a) => bridge.progressClear(k, a),
        guessPrinter: (a) => bridge.piDetectPrinter(a).catch(() => []),
      },
      image: {
        simulated: false,
        pcDefaults: () => bridge.imgPcDefaults(),
        makeSshKey: (h) => bridge.imgMakeSshKey(h),
        drives: () => bridge.imgDrives(),
        profiles: () => bridge.imgProfiles(),
        saveProfile: (n, st) => bridge.imgProfileSave(n, st),
        savePath: (sg) => bridge.imgSavePath(sg),
        officialOs: () => bridge.imgOfficialOs(),
        async build(job, onEvent) {
          const off = bridge.onImgEvent(onEvent);
          try {
            await bridge.imgBuild(job);
          } finally {
            off();
          }
        },
        cancel: async () => {
          await bridge.imgCancel();
        },
        async openEmmc(onStatus) {
          const off = bridge.onEmmcEvent(onStatus);
          try {
            return await bridge.emmcOpen();
          } catch (e) {
            throw emmcError(e);
          } finally {
            off();
          }
        },
        cancelEmmc: async () => {
          await bridge.emmcCancel();
        },
        async backup(device, kind, onEvent) {
          const off = bridge.onImgBackupEvent(onEvent);
          try {
            return await bridge.imgBackup(device, kind);
          } finally {
            off();
          }
        },
        cancelBackup: async () => {
          await bridge.imgBackupCancel();
        },
        showBackup: (p) => bridge.imgBackupShow(p),
      },
      isCached: async (sha) => (sha ? bridge.isCached(sha) : false),
      pi: {
        simulated: false,
        resolve: (n) => bridge.piResolve(n),
        probe: (h) => bridge.piProbe(h),
        scan: () => bridge.piScan(),
        scanInstalling: () => bridge.piScanInstalling(),
        ipInUse: (ip) => bridge.piIpInUse(ip),
        installStatus: (h) => bridge.piInstallStatus(h),
        installRetry: async (h) => {
          await bridge.piInstallRetry(h);
        },
        installLog: (h, piece) => bridge.piInstallLog(h, piece),
        connect: (a) => bridge.piConnect(a),
        listPrinters: () => bridge.printersList(),
        savePrinter: (p) => bridge.printersSave(p),
        updates: (a, refresh) => bridge.updatesStatus(a, refresh === true),
        async runUpdates(a, names, onEvent) {
          const off = bridge.onUpdatesEvent(onEvent);
          try {
            return await bridge.updatesRun(a, names);
          } finally {
            off();
          }
        },
        printers: (a) => bridge.enginePrinters(a),
        libraryStatus: () => bridge.libraryStatus(),
        printerImage: (a, id) => bridge.enginePrinterImage(a, id),
        boards: (a) => bridge.engineBoards(a),
        boardImage: (a, id) => bridge.engineBoardImage(a, id),
        unitImage: (id) => bridge.engineUnitImage(id),
        boardFile: (a, id, k) => bridge.engineBoardFile(a, id, k),
        toolboards: (a, i) => bridge.piToolboards(a, i),
        klipperVersions: (a) => bridge.piKlipperVersions(a),
        engineCaps: (a) => bridge.engineCaps(a),
        ravenosFlash: (a, w) => bridge.ravenosFlash(a, w),
        canInterface: (a, i) => bridge.engineCanInterface(a, i),
        async flashBoard(a, p, m, d, onLine, opts) {
          const off = bridge.onFlashEvent((ev) => onLine?.(ev.line));
          try {
            return await bridge.engineFlash(a, p, m, d, opts);
          } finally {
            off();
          }
        },
        dfuDetect: (a, p) => bridge.engineDfuDetect(a, p),
        boardDetect: (a, p, who) => bridge.engineBoardDetect(a, p, who),
        sdFirmware: (a, p, c, br, who) => bridge.engineSdFirmware(a, p, c, br, who),
        dfuImage: (a, p) => bridge.engineDfuImage(a, p),
        hwDefaults: (a, id) => bridge.engineHwDefaults(a, id),
        hwLists: async (a, c) => hwListsFrom(await bridge.engineHwLists(a, c)),
        slotLookup: (a, p, axes, x) => bridge.engineSlotLookup(a, p, axes, x),
        printerSockets: (a, p, axes, c) => bridge.enginePrinterSockets(a, p, axes, c),
        comms: (a) => bridge.piComms(a),
        setComms: (a, m) => bridge.piSetComms(a, m),
        writeOwnFiles: (a, s, u) => bridge.writeOwnFiles(a, s, u ?? []),
        ownCheck: (a, s) => bridge.ownCheck(a, s),
        mainsailInfo: (a) => bridge.mainsailInfo(a),
        mainsailRestore: (a, ui) => bridge.mainsailRestore(a, ui),
        autotuneMotors: (a) => bridge.piAutotuneMotors(a),
        ravenFiles: async (a, st, lists, own) => {
          const r = await bridge.ravenFiles(a, st, lists, own);
          return { ...r, rows: configFilesFrom(r.rows) };
        },
        ravenSave: (a, st, ow, ig, mg, bk, own) => bridge.ravenSave(a, st, ow, ig, mg, bk, own),
        ravenSetEditable: (a, v) => bridge.ravenSetEditable(a, v),
        ravenRestart: (a) => bridge.ravenRestart(a),
        async installAddon(a, id, onLine) {
          const off = bridge.onAddonEvent((ev) => ev.id === id && onLine?.(ev.line));
          try {
            return await bridge.installAddon(a, id);
          } finally {
            off();
          }
        },
        async checkGithubAddon(link) {
          try {
            return await bridge.checkGithubAddon(link);
          } catch (e) {
            throw new Error((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
          }
        },
        async installLinked(a, link, onLine) {
          const off = bridge.onAddonEvent((ev) => ev.id === link && onLine?.(ev.line));
          try {
            return await bridge.installLinked(a, link);
          } finally {
            off();
          }
        },
        removeUnlinked: (a, links) => bridge.removeUnlinked(a, links),
        async removeAddon(a, id, onLine) {
          const off = bridge.onAddonEvent((ev) => ev.id === id && onLine?.(ev.line));
          try {
            return await bridge.removeAddon(a, id);
          } finally {
            off();
          }
        },
        configSnapshot: (a) => bridge.configSnapshot(a),
        backupFolder: () => bridge.doneDefaultFolder(),
        chooseBackupFolder: () => bridge.doneChooseFolder(),
        openFolder: (p) => bridge.doneOpenFolder(p),
        async reboot(a, onEvent) {
          const off = bridge.onDoneEvent(onEvent);
          try {
            return await bridge.doneReboot(a);
          } finally {
            off();
          }
        },
        check: (a) => bridge.doneCheck(a),
        async backup(a, name, folder, onEvent) {
          const off = bridge.onDoneEvent(onEvent);
          try {
            return await bridge.doneBackup(a, name, folder);
          } finally {
            off();
          }
        },
      },
    };
  }
  return {
    kind: 'web',
    platformLabel: 'browser preview',
    loadManifest: () => loadManifest(),
    isCached: async () => false,
    // Browser preview: kept in this browser only, without passwords.
    builds: {
      latest: async () => {
        try {
          const r: unknown = JSON.parse(localStorage.getItem('r3dtech-build') ?? '');
          return buildRecordOk(r) && !r.finished ? r : null;
        } catch {
          return null;
        }
      },
      save: async (r) => {
        const settings = r.settings && { ...r.settings, wifiPassword: '', password: '' };
        localStorage.setItem('r3dtech-build', JSON.stringify({ ...r, settings, savedAt: new Date().toISOString() }));
      },
    },
    // Browser preview: kept in this browser.
    progress: {
      load: async (k) => {
        // ?slowload=1: the saved progress arrives late, like a big file over IPC (step 10's auto start must wait for it).
        if (new URLSearchParams(window.location.search).get('slowload') === '1') await new Promise((r) => setTimeout(r, 1500));
        try {
          return JSON.parse(localStorage.getItem(`r3dtech-progress:${k}`) ?? '') as unknown;
        } catch {
          return null;
        }
      },
      save: async (k, d) => localStorage.setItem(`r3dtech-progress:${k}`, JSON.stringify(d)),
      clear: async (k) => localStorage.removeItem(`r3dtech-progress:${k}`),
      guessPrinter: async () => [],
    },
    pi: simulatedPi(),
    image: simulatedImage(),
  };
}

// ---- Browser preview: drives and a pretend build ------------------------------------

/**
 * The mock-up's drives: a 64 GB card in a USB reader (an old Pi image on it), a USB-NVMe enclosure and an 8 GB card.
 * ?drives=none = nothing plugged in. The build only pretends: ?write=fail stops at the write.
 */
function simulatedImage(): ImageAccess {
  const q = new URLSearchParams(window.location.search);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let cancelled = false;
  let backupCancelled = false;
  let emmcCancelled = false;
  let emmcOpen = q.get('emmc') === 'open'; // ?emmc=open: the eMMC drive is already there
  const profiles: Profile[] = [];
  return {
    simulated: true,
    async pcDefaults() {
      return { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Australia/Sydney', locale: navigator.language || 'en-AU', sshKeys: [{ path: '~/.ssh/id_ed25519.pub', line: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7previewpreviewpreviewpreviewq7 you@pc' }] };
    },
    async makeSshKey(hostname) {
      await wait(500);
      const line = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7newkeynewkeynewkeynewkeyq7 ${hostname}@pc`;
      return { keys: [{ path: '~/.ssh/id_ed25519.pub', line: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7previewpreviewpreviewpreviewq7 you@pc' }, { path: `~/.ssh/id_ed25519_${hostname}.pub`, line }], line };
    },
    async drives() {
      await wait(300);
      const emmc: Drive[] = emmcOpen ? [{ device: '/dev/sde', name: 'RPi-MSD- 0001 16 GB', size: 15634268160, transport: 'usb', removable: true, system: false, contents: [], mounts: [] }] : [];
      if (q.get('drives') === 'none') return emmc;
      return [
        ...emmc,
        { device: '/dev/sdb', name: 'SanDisk Extreme 64 GB', size: 63864569856, transport: 'usb', removable: true, system: false, contents: ['bootfs', 'rootfs'], mounts: ['/media/you/bootfs'] },
        { device: '/dev/sdc', name: 'Realtek RTL9210 256 GB', size: 256060514304, transport: 'usb', removable: false, system: false, contents: [], mounts: [] },
        { device: '/dev/sdd', name: 'Generic 8 GB', size: 7948206080, transport: 'usb', removable: true, system: false, contents: [], mounts: [] },
        { device: '/dev/nvme0n1', name: 'CT1000P1SSD8 1 TB', size: 1000204886016, transport: 'nvme', removable: false, system: true, contents: [], mounts: ['/'] },
      ];
    },
    async profiles() {
      return profiles;
    },
    async saveProfile(name, settings) {
      const i = profiles.findIndex((p) => p.name === name);
      const { hostname: _h, ...rest } = settings;
      const p = { name, settings: rest };
      if (i >= 0) profiles[i] = p;
      else profiles.unshift(p);
      return { keyring: true };
    },
    async savePath(sg) {
      return `/home/you/Downloads/${sg}`;
    },
    // ?emmc=slow (module late) · nodrive (Lite module) · fail (rpiboot fails) · nodriver (Windows driver cancelled)
    async openEmmc(onStatus) {
      emmcCancelled = false;
      const mode = q.get('emmc');
      const stop = () => {
        if (emmcCancelled) throw Object.assign(new Error('Stopped.'), { stage: 'failed' as const });
      };
      onStatus({ stage: 'starting' });
      await wait(600);
      if (mode === 'nodriver') throw Object.assign(new Error(emmcMessage({ stage: 'nodriver' })), { stage: 'nodriver' as const });
      if (emmcOpen) {
        onStatus({ stage: 'ready', device: '/dev/sde' });
        return { module: null, device: '/dev/sde' };
      }
      onStatus({ stage: 'waiting' });
      for (let i = 0; i < (mode === 'slow' ? 40 : 6); i++) {
        await wait(500);
        stop();
        if (mode === 'slow' && i === 4) onStatus({ stage: 'slow' });
      }
      onStatus({ stage: 'found', module: 'cm4' });
      for (const line of ['RPIBOOT: build-date 2026/06/01 pkg-version local', 'Loading: mass-storage-gadget64/bootfiles.bin', 'Waiting for BCM2835/6/7/2711/2712...', 'Sending bootcode.bin', 'Second stage boot server', 'File read: boot.img', 'Second stage boot server done']) {
        await wait(450);
        stop();
        onStatus({ stage: 'opening', module: 'cm4', line });
      }
      if (mode === 'fail') throw Object.assign(new Error(emmcMessage({ stage: 'failed', error: 'Failed to open the requested device' })), { stage: 'failed' as const });
      await wait(1200);
      if (mode === 'nodrive') throw Object.assign(new Error(emmcMessage({ stage: 'nodrive' })), { stage: 'nodrive' as const });
      emmcOpen = true;
      onStatus({ stage: 'ready', module: 'cm4', device: '/dev/sde' });
      return { module: 'cm4', device: '/dev/sde' };
    },
    async cancelEmmc() {
      emmcCancelled = true;
    },
    async officialOs() {
      await wait(300);
      return {
        name: 'Raspberry Pi OS Lite (64-bit)',
        version: '2026-12-05',
        url: 'https://downloads.raspberrypi.com/raspios_lite_arm64/images/raspios_lite_arm64-2026-12-05/2026-12-05-raspios-trixie-arm64-lite.img.xz',
        sha256: 'a'.repeat(64),
        size: 562261348,
        devices: ['pi5-64bit', 'pi4-64bit', 'pi3-64bit'],
      };
    },
    async build(job, onEvent) {
      cancelled = false;
      const step = async (task: WriteEvent['task'], ms: number, total: number, detail?: string) => {
        onEvent({ type: 'start', task });
        const n = 12;
        for (let i = 1; i <= n; i++) {
          if (cancelled) throw new Error('Cancelled.');
          await wait(ms / n);
          onEvent({ type: 'progress', task, done: (total * i) / n, total, bytesPerSec: total / (ms / 1000) * 40 });
        }
        onEvent({ type: 'done', task, detail, secs: Math.round(ms / 25) });
      };
      onEvent({ type: 'skip', task: 'download', detail: 'Already in the cache' });
      await step('verify', 900, job.size, 'SHA-256 matches Raspberry Pi’s published checksum');
      await step('ravenos', 400, 1, 'RavenOS · branch main @ 9520897');
      await step('unpack', 2200, job.size);
      await step('settings', 500, 1, 'user-data · network-config · pairing token');
      await step('pieces', 600, 1, 'choices.json · install script · starter printer.cfg · RavenOS copy');
      if (job.saveTo) {
        onEvent({ type: 'done', task: 'write', detail: `Saved: ${job.saveTo}` });
        onEvent({ type: 'skip', task: 'readback', detail: 'Not needed for a file' });
      } else {
        onEvent({ type: 'start', task: 'write', detail: 'Your computer asks for its admin password now' });
        await wait(800);
        if (q.get('write') === 'fail') throw new Error('The admin password was not given, so nothing was written.');
        await step('write', 3500, 4.2e9);
        await step('readback', 1800, 4.2e9, 'The drive matches the image');
      }
      await step('eject', 400, 1, job.saveTo ? 'Working copy deleted' : 'Ejected · working copy deleted: you can unplug the drive');
    },
    async cancel() {
      cancelled = true;
    },
    async backup(device, kind, onEvent): Promise<DriveBackupResult> {
      backupCancelled = false;
      const total = kind === 'image' ? 63864569856 : 2_300_000_000;
      for (let i = 1; i <= 20; i++) {
        await wait(200);
        if (backupCancelled) throw new Error('Backup cancelled.');
        onEvent({ phase: kind, done: (total * i) / 20, total, bytesPerSec: 180e6, file: kind === 'files' ? 'gcodes/benchy.gcode' : undefined });
      }
      return kind === 'image'
        ? { kind, path: `~/Raven 3D Tech Backups/drives/preview ${device.slice(5)}.img.gz`, bytes: 4_100_000_000, secs: 4 }
        : { kind, path: '~/Raven 3D Tech Backups/ravenos 2026-12-06 14-30', bytes: total, files: 173, hostname: 'ravenos', secs: 4 };
    },
    async cancelBackup() {
      backupCancelled = true;
    },
    async showBackup() {},
  };
}

// ---- Browser preview: a simulated Pi ----------------------------------------------

let dfuPolls = 0;

/**
 * "kitchen-v4" at 192.168.0.44 boots like a real first boot, compressed: on the network
 * after 4 s, Moonraker after 7 s, Klipper after 10 s. A second Moonraker ("ratrig300")
 * shows up in scans. ?boot=slow stretches it ×10 (to see the hints); ?boot=off never appears.
 */
function simulatedPi(): PiAccess {
  const q = new URLSearchParams(window.location.search);
  const mode = q.get('boot');
  const k = mode === 'slow' ? 10 : 1;
  const off = mode === 'off';
  const start = Date.now();
  const t = () => (Date.now() - start) / 1000;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const demo = (): FoundPrinter | null =>
    off || t() < 17 * k
      ? null
      : { address: 'http://192.168.0.44', ip: '192.168.0.44', hostname: 'kitchen-v4', moonrakerVersion: 'v0.11.0-12', klippyState: t() < 20 * k ? 'disconnected' : 'error' };
  // ?install=fail stops at the RavenOS folder until Retry.
  const PIECES = [
    ['system', 'System packages'],
    ['klipper', 'Klipper host MCU'],
    ['moonraker', 'Moonraker'],
    ['webui', 'Mainsail'],
    ['can', 'CAN software'],
    ['ravenos', 'RavenOS folder'],
    ['screen', 'KlipperScreen'],
    ['camera', 'Camera (crowsnest)'],
    ['timelapse', 'Timelapse'],
    ['addons', 'RavenOS System'],
    ['finish', 'Start everything + check'],
  ] as const;
  let failAt = q.get('install') === 'fail' ? 5 : -1;
  let shift = 0;
  // Q365: made-up lines for the live terminal, about 40 a second while a piece runs
  const simLines = (i: number, upTo: number): string[] => {
    const label = PIECES[i]![1];
    const n = Math.max(0, Math.min(400, Math.floor(upTo * 40)));
    return [`[10:4${i}:10] == ${label}`, ...Array.from({ length: n }, (_, j) => (j % 3 === 0 ? `Get:${j + 1} http://deb.debian.org/debian trixie/main arm64 lib-demo${j} arm64 1.0-${j} [${(j * 7) % 900} kB]` : j % 3 === 1 ? `Unpacking lib-demo${j - 1} (1.0-${j - 1}) ...` : `Setting up lib-demo${j - 2}:arm64 (1.0-${j - 2}) ...`))];
  };
  const pieceLines = (id: string): string[] | null => {
    const i = PIECES.findIndex((x) => x[0] === id);
    const secs = (t() - 4 * k - shift) / (1.3 * k);
    return i < 0 || secs < i ? null : [...simLines(i, Math.min(1, secs - i) * 1.3 * k), ...(secs >= i + 1 ? [`[10:4${i}:59] == ${PIECES[i]![1]}: done in 47 s`] : [])];
  };
  const install = (): InstallStatus | null => {
    if (off || t() < 4 * k) return null;
    const secs = (t() - 4 * k - shift) / (1.3 * k);
    const now = Math.round(Date.now() / 1000);
    const pieces: InstallPiece[] = PIECES.map(([id, label], i) => {
      const startAgo = Math.round((secs - i) * 1.3 * k * 60); // shown as minutes, like a real Pi
      if (failAt === i && secs >= i + 0.6) return { id, label, state: 'fail', start: now - startAgo, end: now - startAgo + 47 };
      if (failAt >= 0 && i > failAt) return { id, label, state: 'wait', start: null, end: null };
      if (secs >= i + 1) return { id, label, state: 'done', start: now - startAgo, end: now - startAgo + Math.round(1.3 * k * 60) };
      if (secs >= i) return { id, label, state: 'run', start: now - startAgo, end: null };
      return { id, label, state: 'wait', start: null, end: null };
    });
    const state = pieces.some((p) => p.state === 'fail') ? 'failed' : pieces.every((p) => p.state === 'done') ? 'done' : 'running';
    const cur = pieces.find((p) => p.state === 'run' || p.state === 'fail');
    const log = ['[10:41:02] run: start (choices: webUi=mainsail screen=klipperscreen camera=true can=1000000)', ...pieces.filter((p) => p.state !== 'wait').map((p) => `[10:4${PIECES.findIndex((x) => x[0] === p.id)}:10] == ${p.label}${p.state === 'done' ? ': done' : p.state === 'fail' ? ': FAILED (Retry in the app starts again here)' : ''}`)];
    if (cur?.state === 'fail') log.push('npm error code ECONNRESET', 'npm error network aborted');
    const ci = cur ? PIECES.findIndex((x) => x[0] === cur.id) : -1;
    const current = cur
      ? { id: cur.id, lines: cur.state === 'fail' ? [...simLines(ci, 0.6), 'npm error code ECONNRESET', 'npm error network aborted', `[10:4${ci}:57] == ${cur.label}: FAILED (Retry in the app starts again here)`] : simLines(ci, (secs - ci) * 1.3 * k) }
      : undefined;
    return { state, pieces, log, now, current };
  };
  const other: FoundPrinter = { address: 'http://192.168.0.61', ip: '192.168.0.61', hostname: 'ratrig300', moonrakerVersion: 'v0.9.3-41', klippyState: 'ready' };
  const KEY = 'r3dtech.preview.printers';
  const load = (): PrinterFile => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '') as PrinterFile;
    } catch {
      return EMPTY_PRINTER_FILE;
    }
  };
  return {
    simulated: true,
    async resolve(name) {
      await wait(300);
      return !off && t() >= 4 * k && sameHost(name, 'kitchen-v4') ? ['192.168.0.44'] : [];
    },
    async ipInUse(ip) {
      await wait(300);
      return ip === '192.168.0.61' ? { inUse: true, hostname: 'ratrig300' } : ip === '192.168.0.44' ? { inUse: true, hostname: 'kitchen-v4' } : { inUse: false };
    },
    async probe(host) {
      await wait(300);
      if (host.startsWith('192.168.0.61') || sameHost(host, 'ratrig300')) return other;
      return host.startsWith('192.168.0.44') || sameHost(host, 'kitchen-v4') ? demo() : null;
    },
    async installStatus(host) {
      await wait(200);
      return host.startsWith('192.168.0.44') || sameHost(host, 'kitchen-v4') ? install() : null;
    },
    async installLog(_host, piece) {
      await wait(250);
      return pieceLines(piece);
    },
    async installRetry() {
      await wait(300);
      failAt = -1;
      shift = 0;
    },
    async scan() {
      await wait(1500);
      const d = demo();
      return d ? [d, other] : [other];
    },
    async connect(address) {
      await wait(400);
      const isOther = address.includes('.61');
      return {
        clockOffsetMs: 300,
        summary: {
          address,
          hostname: isOther ? 'ratrig300' : 'kitchen-v4',
          os: isOther ? 'Debian GNU/Linux 11 (bullseye)' : 'Debian GNU/Linux 13 (trixie)',
          piModel: isOther ? 'Raspberry Pi 4 Model B Rev 1.5' : 'Raspberry Pi 5 Model B Rev 1.1',
          klipperVersion: isOther ? 'v0.12.0-402-g2817b348' : 'v0.14.0-7-ge6c3e65f',
          moonrakerVersion: isOther ? 'v0.9.3-41' : 'v0.11.0-12',
          klippyState: isOther ? 'ready' : 'error',
          klippyMessage: isOther ? 'Printer is ready' : 'mcu \'mcu\': Unable to connect',
          diskFree: isOther ? 54e9 : 86e9,
          diskTotal: isOther ? 63e9 : 90e9,
          // the 500's 128 GB A/B drive (2026-12-11); the 300 example is an older Pi without the record
          ...(isOther ? {} : { storage: { layout: 'ab' as const, disk: 128035676160, boot: 1140850688, system: 17179869184, spare: 17179869184, data: 92531999232 } }),
          failedComponents: [],
          warnings: [],
          updateManager: true,
        },
      };
    },
    async listPrinters() {
      return load().printers;
    },
    async savePrinter(p) {
      const { file, printer } = upsertPrinter(load(), p);
      localStorage.setItem(KEY, JSON.stringify(file));
      return printer;
    },
    async updates(_address, refresh) {
      await wait(refresh ? 1800 : 300);
      if (new URLSearchParams(window.location.search).get('updates') === 'off') throw new Error(UPDATE_MANAGER_OFF);
      return { status: { busy: false, version_info: structuredClone(sim.versions) }, managedServices: { 'r3dtech-configurator': ['r3dtech-configurator', 'klipper'], crowsnest: ['crowsnest'], timelapse: ['klipper', 'moonraker'] }, printState: 'standby' };
    },
    async runUpdates(_address, names, onEvent) {
      for (const name of names) {
        onEvent({ type: 'start', name });
        const lines = SIM_LINES[name] ?? [`Updating ${name}…`, 'Done'];
        for (const text of lines) {
          await wait((name === 'system' ? 900 : 500) * (mode === 'slow' ? 4 : 1));
          onEvent({ type: 'line', name, text });
        }
        if (name === 'moonraker') onEvent({ type: 'restarting', name });
        const rs = name === 'klipper' ? ['klipper'] : name === 'moonraker' ? ['moonraker'] : name === 'r3dtech-configurator' ? ['r3dtech-configurator', 'klipper'] : name === 'crowsnest' ? ['crowsnest'] : name === 'timelapse' ? ['klipper', 'moonraker'] : [];
        if (rs.includes('klipper') && name !== 'moonraker') {
          onEvent({ type: 'line', name, text: 'Waiting for Klipper to start again…' });
          await wait(1500 * (mode === 'slow' ? 4 : 1));
        }
        onEvent({ type: 'line', name, text: updateResultLine(name, rs, []) });
        const e = sim.versions[name]!;
        if (name === 'system') Object.assign(e, { package_count: 0, package_list: [] });
        else Object.assign(e, { version: e.remote_version, commits_behind: [], commits_behind_count: 0 });
        onEvent({ type: 'done', name });
      }
      onEvent({ type: 'finished', done: names, failed: [] });
      return { done: names, failed: [] };
    },
    // Step 7: our library, read by the dev server.
    async printers() {
      await wait(500);
      return printersFromFiles(await previewLibrary()).printers;
    },
    async printerImage(_address, id) {
      return previewPicture('printers', id);
    },
    // Preview: ?library=failed = a file failed our checks.
    async libraryStatus() {
      const bad = new URLSearchParams(window.location.search).get('library') === 'failed';
      return { failed: bad ? [{ file: 'configuration/boards/example/board-definition.json', reason: 'driverCount is not a number' }] : [] };
    },
    // Step 7 · Main controller: the bench Pi's board list and scan (Octopus Pro H723 V1.1).
    // ?scan=none = nothing found (a new board without Klipper).
    async boards() {
      await wait(700);
      const q = new URLSearchParams(window.location.search).get('scan');
      const none = q === 'none';
      // ?scan=skrat: the SKRat is the board found on USB (a main board with CAN pins, for the USB-to-CAN bridge screens).
      const mainId = q === 'skrat' ? 'btt-skrat-10' : 'btt-octopus-pro-h723-11';
      const boards = boardsFromFiles(await previewLibrary()).boards.map((b) => ({
        ...b,
        // ?scan=two: the SKRat as main board 2 next to the Octopus (motors on a second board).
        detected: !none && (b.id === mainId || (q === 'two' && b.id === 'btt-skrat-10')),
      }));
      boards.sort((a, b) => +(b.id === mainId) - +(a.id === mainId)); // the found main board first: it becomes the main board
      // The bench Pi has one main board. ?scan=unknown adds the mock-up's second, unnamed H723 (the "Pick the board" row).
      return { boards, unknown: q === 'unknown' ? unknownDevices(SAMPLE_UNKNOWN) : q === 'waiting' ? [{ path: '/dev/serial/by-id/usb-CanBoot_stm32f429xx_330019000851313133353932-if00', chip: 'stm32f429', waiting: true }] : [], at: new Date().toISOString() };
    },
    async boardImage(_address, id) {
      return previewPicture('boards', id);
    },
    // Preview: the unit's library photo from the dev server (vite.config.ts /__units/); none in a build.
    async unitImage(id: string) {
      return import.meta.env.DEV ? `/__units/${id}` : null;
    },
    // Step 7 · Board preparation (preview): the Pi on v0.13.0-212, the main board on an older Klipper.
    // ?flash=fail = the flash fails.
    async klipperVersions(): Promise<KlipperVersions> {
      await wait(300);
      // ?prepdemo=current: every board already runs the Pi's Klipper (read from the boards over USB)
      if (new URLSearchParams(window.location.search).get('prepdemo') === 'current')
        return { pi: 'v0.14.0-17-g9ef7a5b01', mcus: {}, usb: Object.fromEntries(['btt-octopus-pro-h723-11', 'ldo-orbitool-o2s-t0', 'ldo-orbitool-o2s-t1', 'btt-ebb36-12-t0', 'btt-ebb36-12-t1'].map((k) => [k, 'v0.14.0-17-g9ef7a5b01'])) };
      return { pi: 'v0.13.0-212-g1a2b3c4d', mcus: { mcu: 'v0.12.0-85-gd785b396' } };
    },
    // Preview: ?flashnotice=needed|waiting|flashing|manual|done|cancelled opens the Q101 dialog in that state; Start runs a pretend flash.
    async ravenosFlash(_a, what) {
      await wait(150);
      return simFlash(what);
    },
    async engineCaps() {
      // as the desktop app (our flasher); ?engine=base = USB only, controller boards only
      const base = new URLSearchParams(window.location.search).get('engine') === 'base';
      return base ? BASE_CAPS : { canFlash: true, toolboardFlash: true, canBridge: true, extraBoards: true };
    },
    // Preview: ?canbit=none = the Pi's can0 has no bitrate yet; ?canbit=<n> = that bitrate (default 1 Mbit/s).
    async canInterface() {
      const v = new URLSearchParams(window.location.search).get('canbit');
      return v === 'none' ? { exists: true, up: false, bitrate: null } : { exists: true, up: true, bitrate: v ? Number(v) : 1000000 };
    },
    async flashBoard(_a, _p, _m, _device, onLine, opts) {
      const say = (l: string) => onLine?.(l);
      await wait(mode === 'slow' ? 5000 : 2500);
      say('Firmware built. Klipper stopped: writing it to the board now.');
      await wait(700);
      say('The board left the Pi’s USB: it restarts into its bootloader to take the new firmware.');
      if (new URLSearchParams(window.location.search).get('flash') === 'fail') {
        await wait(1200);
        say('Klipper is running again.');
        throw new Error(
          'Could not flash firmware to this board: \n\n An error occured while attempting to run script: \nRunning board script /home/pi/printer_data/config/RavenOS/boards/btt-skrat-10/flash.sh\n\nFlashing failed.\n',
        );
      }
      await wait(1500);
      if (opts?.findUuid) {
        say('It’s on the CAN bus as 0a1b2c3d4e5f.');
        return { uuid: '0a1b2c3d4e5f' };
      }
      say('The board is back on the Pi’s USB with the new firmware.');
      await wait(600);
      say('Klipper is running again.');
      return {};
    },
    async dfuDetect() {
      dfuPolls++;
      return dfuPolls % 5 === 0; // "found" after about 5 s
    },
    async boardDetect() {
      return true;
    },
    // Preview: the file "opens"; ?boardfile=missing = the board has none.
    async boardFile() {
      await wait(400);
      return new URLSearchParams(window.location.search).get('boardfile') === 'missing' ? 'missing' : 'opened';
    },
    async sdFirmware() {
      await wait(2500);
      return '/media/you/SDCARD/firmware.bin';
    },
    async dfuImage() {
      return null;
    },
    // Step 7 · Hardware & add-ons (preview): from our library, as the desktop app works them out.
    async hwDefaults(_a, id) {
      await wait(300);
      return hwDefaultsFromData(await previewLibrary(), id);
    },
    async hwLists(_a, c) {
      await wait(400);
      return hwListsFrom(hwListsFromData(await previewLibrary(), c));
    },
    async slotLookup(_a, p, axes, extruderless) {
      await wait(200);
      return slotLookup(await previewLibrary(), folderOfBoardPath(p) ?? '', axes, extruderless);
    },
    async printerSockets(_a, p, axes, config) {
      await wait(100);
      return printerSockets(await previewLibrary(), folderOfBoardPath(p) ?? '', config, axes);
    },
    // Preview: ?comms=usb|can|mix = the Pi's setting; ?comms=none = nothing set and no [mcu] in the config (asks once).
    async comms(): Promise<CommsInfo> {
      const c = new URLSearchParams(window.location.search).get('comms') ?? 'usb';
      const mode = c === 'can' || c === 'mix' || c === 'usb' ? c : null;
      // ?tcfg=can: the config already has a CAN toolboard on T0 (the scan's CAN node), so it shows as a row.
      const tcfg: Record<string, Record<string, unknown>> = new URLSearchParams(window.location.search).get('tcfg') === 'can' ? { 'mcu toolboard_t0': { canbus_uuid: '81d04be6a2c3' } } : {};
      return { pi: mode, pc: previewComms.mode, configRead: true, config: c === 'none' ? {} : { mcu: { serial: '/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00' }, ...tcfg } };
    },
    async setComms(_a, mode) {
      previewComms.mode = mode;
      return { onPi: true };
    },
    // Preview: a list with the names TMC Autotune knows from our library (?autotune=none: never read; =copy: the PC's copy).
    async autotuneMotors(): Promise<AutotuneList | null> {
      await wait(300);
      const q = new URLSearchParams(window.location.search).get('autotune');
      if (q === 'none') return null;
      return { text: SAMPLE_AUTOTUNE_DB, from: q === 'copy' ? 'copy' : 'printer' };
    },
    // T6 step 7 (preview): the sample rows (?edit=on|edited = "Make editable" on, and you changed RavenOS.cfg).
    async ravenFiles(_a, st, lists) {
      await wait(500);
      const fresh = new URLSearchParams(window.location.search).get('files') === 'fresh';
      const rows = configFilesFrom(SAMPLE_FILES(fresh, previewEditable.on, new URLSearchParams(window.location.search).get('edit') === 'edited'));
      // The checks of the files as the Summary's choices leave them (as the desktop does; no includes beyond these here).
      const after = filesAfter(rows, lists ?? { overwriteFiles: [], skipFiles: [], mergedFiles: [] });
      const eff = effectiveConfig(after['printer.cfg'] ?? '', (p) => after[p] ?? null);
      const checks = buildChecks({}, st, eff.text, eff.unresolved);
      return { rows, missing: new URLSearchParams(window.location.search).get('missing') === '1' ? ['the Beacon isn’t on the Pi’s USB (plug it in, then scan again)'] : [], editable: previewEditable.on, checks };
    },
    async ravenSave(a, st, _ow, ig, mg, _bk, own) {
      await wait(1500);
      const files = ['RavenOS.cfg', 'printer.cfg'].map((fileName) => ({
        fileName,
        action: ig.includes(fileName) ? ('skipped' as const) : mg?.some((m) => m.fileName === fileName) ? ('merged' as const) : ('overwritten' as const),
        ...(ig.includes(fileName) ? {} : { backup: fileName.replace('.cfg', '-20261208_101500.cfg') }),
      }));
      return { files, ...(own ? { own: await this.writeOwnFiles(a, own.addons, own.useOurs) } : {}) };
    },
    async ravenSetEditable(_a, v) {
      await wait(300);
      previewEditable.on = v;
      return v;
    },
    async ravenRestart() {
      await wait(800);
      return new URLSearchParams(window.location.search).get('printing') === '1' ? 'printing' : 'restarted';
    },
    // ?addon=fail: the installer stops with GitHub unreachable (screenshot of the failed stage).
    async installAddon(_a, id, onLine) {
      onLine?.(`downloading the ${id} add-on`);
      await wait(1200);
      if (new URLSearchParams(window.location.search).get('addon') === 'fail') throw new Error('fatal: unable to access github.com');
      return 'installed';
    },
    async checkGithubAddon(link) {
      await wait(500);
      if (!/klipper-led_effect$/.test(link)) throw new Error('Preview: only the LED Effects link is known here.');
      return { url: link, title: 'klipper-led_effect', description: 'LED effects for Klipper.', licence: 'GPL-3.0', modules: ['led_effect'], python: false, ownScript: 'install-led_effect.sh' };
    },
    async installLinked() {
      await wait(900);
      return 'installed';
    },
    async removeUnlinked() {
      return [];
    },
    async removeAddon() {
      await wait(300);
      return 'absent';
    },
    async writeOwnFiles(_a, s) {
      await wait(800);
      const all = s.macros.flatMap((m) => m.files.map((f) => ({ ok: macroNameOk(f.name), path: `${m.dir}/${f.name}` })));
      const written = [...(s.configLines.trim() ? ['r3dtech-own.cfg'] : []), ...all.filter((f) => f.ok).map((f) => f.path), ...(s.looseFiles ?? []).map((f) => f.name)];
      return { written, removed: [], skipped: all.filter((f) => !f.ok).map((f) => f.path), printerCfg: written.length ? 'changed' : 'unchanged' };
    },
    // Mainsail UI restore: the 500's macros (enough for the card's "not on this printer" list in the preview).
    async mainsailInfo() {
      await wait(200);
      // ?starter=1: the Pi still runs its starter config (before the Summary saves ours).
      if (new URLSearchParams(window.location.search).get('starter') === '1') return { macros: ['RAVENOS_STARTER'], kinematics: 'none', axisMax: [0, 0, 0] };
      return { macros: ['LOAD_FILAMENT', 'UNLOAD_FILAMENT', 'M600', 'COLD_PULL', 'IDEX_SINGLE', 'IDEX_COPY', 'IDEX_MIRROR', 'IDEX_PARK', 'TOOLSHIFT_CONFIG', 'ENABLE_DEBUG', 'DISABLE_DEBUG', 'CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF', 'BEACON_RAVENOS_CALIBRATE'], kinematics: 'raven_hybrid_corexy', axisMax: [500, 533.65, 500] };
    },
    async mainsailRestore(_a, ui) {
      await wait(600);
      return { written: Object.keys(ui.data).filter((k) => k !== 'webcams' && k !== 'gcodeViewer'), cameras: ['Watcher'], skippedCameras: [], removedMacros: ['CHAMBER_HEATER_ON'] };
    },
    // Q348: ?ownedit=1 = a macro you changed on the printer + one only on the printer. A13: ?ownsame=1 = all already on the printer.
    async ownCheck(_a, s) {
      await wait(300);
      const q = new URLSearchParams(window.location.search);
      const m = s.macros[0];
      const paths = [...s.macros.flatMap((x) => x.files.map((f) => `${x.dir}/${f.name}`)), ...(s.looseFiles ?? []).map((f) => f.name)];
      if (q.get('ownsame') === '1') return { notes: [], states: Object.fromEntries(paths.map((p) => [p, 'same' as const])) };
      if (!m || q.get('ownedit') !== '1') return { notes: [], states: {} };
      const first = `${m.dir}/${m.files[0]?.name ?? 'macros.cfg'}`;
      return {
        notes: [
          { path: first, kind: 'edited' },
          { path: `${m.dir}/printer-only.cfg`, kind: 'extra' },
        ],
        states: { [first]: 'edited' },
      };
    },
    // Step 7 · Toolboards: the mock-up's scan (EBB36 v1.2 named for T0 on USB + one unnamed node on CAN).
    // ?tscan=none = nothing found · ?tscan=nocan = no CAN interface on the Pi · ?tscan=can = only the CAN node.
    async toolboards() {
      await wait(600);
      const t = new URLSearchParams(window.location.search).get('tscan');
      // ?tscan=500: the 500 IDEX's USB toolboards (two LDO Orbitool O2s named -t0/-t1 by their firmware), no CAN.
      const usb500 = {
        serial_devices: [
          SAMPLE_SERIAL.serial_devices[0],
          ...['t0', 't1'].map((n, i) => ({ device_type: 'usb', device_path: `/dev/ttyACM${i + 1}`, path_by_id: `/dev/serial/by-id/usb-Klipper_stm32f072xb_ldo-orbitool-o2s-${n}-if00` })),
        ],
      };
      const usb = t === 'none' || t === 'can' ? [] : fromMoonrakerSerial(t === '500' ? usb500 : SAMPLE_SERIAL);
      const can = t === 'none' || t === 'nocan' || t === '500' ? [] : fromMoonrakerCan(SAMPLE_CAN);
      return { usb, can, canState: t === 'nocan' ? 'none' : 'ok', canInterface: 'can0', at: new Date().toISOString() };
    },
    async configSnapshot() {
      return { 'printer.cfg': simConfig.printerCfg, 'moonraker.conf': 1796300000 };
    },
    async backupFolder() {
      return '/home/you/Raven 3D Tech Backups';
    },
    async chooseBackupFolder() {
      return null;
    },
    async openFolder() {},
    // ?done=fail: the check finds a problem after the reboot · ?done=flash: board firmware too old.
    async reboot(_address, onEvent) {
      const s = mode === 'slow' ? 4 : 1;
      // [stage, ms to wait, seconds shown]: a real Pi 5 takes about 45 s.
      const stages = [['down', 800, 1], ['gone', 1200, 6], ['back', 2500, 34], ['klipper', 1200, 46]] as const;
      for (const [stage, ms, secs] of stages) {
        await wait(ms * s);
        onEvent({ type: 'stage', stage, secs, state: stage === 'klipper' ? 'ready' : undefined });
      }
      return { secs: 48, klippyState: 'ready' };
    },
    async check() {
      await wait(900);
      const fail = new URLSearchParams(window.location.search).get('done') === 'fail';
      // ?done=flash: Klipper refuses boards with too-old firmware (mainline "MCU Protocol error").
      if (new URLSearchParams(window.location.search).get('done') === 'flash')
        return {
          klipperVersion: 'v0.14.0-12-g1a2b3c4d',
          checks: [
            { id: 'klipper', label: 'Klipper is ready', state: 'bad', detail: 'Klipper says “error”: MCU Protocol error' },
            {
              id: 'flash',
              label: 'Board firmware too old',
              state: 'bad',
              action: 'flash',
              detail: 'Klipper (v0.14.0-12) refuses Main board (v0.12.0-100), toolboard_t0 (v0.12.0-100). Flash them in step 9 › Board preparation; nothing else needs changing.',
            },
            {
              id: 'log',
              label: 'Klipper log',
              state: 'bad',
              detail: 'One problem since the last start:\nBoard firmware too old: Klipper refuses a board whose firmware no longer matches it. Flash it in step 9 › Board preparation.',
            },
          ],
        };
      return {
        klipperVersion: 'v0.14.0-12-g1a2b3c4d',
        checks: [
          { id: 'klipper', label: 'Klipper is ready', state: 'ok', detail: 'v0.14.0-12' },
          { id: 'mcu', label: 'Main board · STM32H723', state: 'ok', detail: 'Connected · v0.14.0-12' },
          fail
            ? { id: 'mcu toolboard_t0', label: 'toolboard_t0 · RP2040', state: 'bad', detail: 'Not connected.' }
            : { id: 'mcu toolboard_t0', label: 'toolboard_t0 · RP2040', state: 'ok', detail: 'Connected · v0.14.0-12' },
          { id: 'mcu host', label: 'Raspberry Pi (host MCU) · LINUX', state: 'ok', detail: 'Connected · v0.14.0-12' },
          fail
            ? { id: 'log', label: 'Klipper log', state: 'bad', detail: "One problem since the last start:\nmcu 'toolboard_t0': Unable to connect" }
            : { id: 'log', label: 'Klipper log', state: 'ok', detail: 'No errors since the last start' },
        ],
      };
    },
    async backup(_address, name, folder, onEvent) {
      const files = ['printer.cfg', 'moonraker.conf', 'mainsail.cfg', 'crowsnest.conf', 'KlipperScreen.conf', 'timelapse.cfg'];
      for (const [i, what] of [...files, 'Moonraker database'].entries()) {
        await wait(250);
        onEvent({ type: 'backup', n: i + 1, total: files.length + 1, what });
      }
      return { folder: `${folder}/${name}/backup-2026-12-05_0930`, files: files.length, bytes: 68_000, skipped: [], softwareSkipped: ['RatOS'] };
    },
  };
}

/** Browser preview: the stand-in configurator's Save button moves printer.cfg's date. */
export const simConfig = { printerCfg: 1796300000 };
const previewComms: { mode: CommsMode | null } = { mode: null };

/** Browser preview: what kitchen-v4's update manager reports (?updates=none → everything current, ?updates=off → no update manager). */
/** Preview of the Q101 dialog: the 500's boards, Start walks through them one poll at a time. */
let simFlashSt: UpdateFlashState | null = null;
function simFlash(what?: UpdateFlashAction): RavenosFlash | null {
  const q = new URLSearchParams(window.location.search).get('flashnotice');
  if (!q) return null;
  const B = (s: UpdateFlashState['boards']) => s;
  const all = (status: 'todo' | 'done') =>
    B([
      { role: 'mcu', name: 'Main board', what: 'stm32h723xx · USB', how: 'usb', status, seconds: status === 'done' ? 17 : undefined },
      { role: 'toolboard_t1', name: 'Toolhead T1', what: 'stm32f072xb · USB', how: 'usb', status, seconds: status === 'done' ? 19 : undefined },
      { role: 'toolboard_t0', name: 'Toolhead T0', what: 'stm32f072xb · USB', how: 'usb', status, seconds: status === 'done' ? 20 : undefined },
      { role: 'rpi', name: 'This Pi', what: 'klipper_mcu (Linux process, rebuilt)', how: 'host', status, seconds: status === 'done' ? 6 : undefined },
    ])!;
  const base = { from: 'v0.14.0-8-gf7e0207c4', to: 'v0.14.0-61-g1a2b3c4d5', since: new Date().toISOString() };
  if (!simFlashSt) {
    const s = q as UpdateFlashState['state'];
    const boards = all(s === 'done' ? 'done' : 'todo');
    if (s === 'flashing') Object.assign(boards[0]!, { status: 'done', seconds: 17 }), Object.assign(boards[1]!, { status: 'running', step: 'Flashing firmware…', pct: 62 });
    if (s === 'manual') boards.forEach((b, i) => Object.assign(b, i === 1 ? { status: 'failed', error: "It didn't come back after flashing." } : { status: 'done', seconds: 18 }));
    simFlashSt = { state: s, ...base, boards, log: ['Toolhead T1: building firmware (stm32f072, USB) … done', 'Toolhead T1: board goes into its bootloader … found', 'Toolhead T1: flashing firmware 62 %'] };
  }
  const st = simFlashSt;
  if (what === 'cancel') st.state = 'cancelled';
  else if (what === 'close') st.state = 'none';
  else if (what === 'start') {
    st.state = 'flashing';
    st.boards = all('todo');
  } else if (st.state === 'flashing' && st.boards) {
    // one step per poll: running → done, next → running
    const run = st.boards.findIndex((b) => b.status === 'running');
    if (run >= 0) Object.assign(st.boards[run]!, { status: 'done', seconds: 18, step: '', pct: null });
    const next = st.boards.find((b) => b.status === 'todo');
    if (next) Object.assign(next, { status: 'running', step: next.how === 'host' ? 'Rebuilding klipper_mcu…' : 'Flashing firmware…', pct: 50 });
    else if (!st.boards.some((b) => b.status === 'running')) st.state = 'done';
  }
  return { st: JSON.parse(JSON.stringify(st)), beacon: true };
}

const sim = {
  versions: ((): UpdateStatus['version_info'] => {
    const q = new URLSearchParams(window.location.search).get('updates');
    const SUBJECTS = ['stepcompress: Store 64bit step intervals in the history', 'motan_graph: Support ymin and ymax graph parameters', 'docs: Minor wording change in Config_Changes.md', 'toolhead: Fix rounding in lookahead', 'probe: Report the z offset after PROBE_CALIBRATE'];
    const behind = (n: number) =>
      q === 'none' ? [] : Array.from({ length: n }, (_, i) => ({ sha: (0xabc1234 + i * 77777).toString(16), author: 'Kevin O’Connor', date: String(1796200000 - i * 90000), subject: SUBJECTS[i % SUBJECTS.length] }));
    const v = (cur: string, latest: string, n: number, owner = 'Klipper3d', repo = 'klipper') => ({ configured_type: 'git_repo', channel: 'stable', version: cur, remote_version: q === 'none' ? cur : latest, commits_behind: behind(n), owner, repo_name: repo, is_valid: true });
    return {
      klipper: v('v0.14.0-7', 'v0.14.0-12', 5),
      moonraker: v('v0.11.0-12', 'v0.11.0-12', 0, 'Arksine', 'moonraker'),
      mainsail: { configured_type: 'web', channel: 'stable', version: 'v2.19.0', remote_version: q === 'none' ? 'v2.19.0' : 'v2.19.1', owner: 'mainsail-crew', repo_name: 'mainsail' },
      'r3dtech-configurator': v('v0.1.0', 'v0.1.1', 3, 'Raven3DTech', 'R3DTech-Configurator'),
      crowsnest: v('v4.1.12', 'v4.1.12', 0, 'mainsail-crew', 'crowsnest'),
      timelapse: { configured_type: 'git_repo', channel: 'dev', version: 'v0.0.1-143', remote_version: 'v0.0.1-143', is_dirty: true, is_valid: true, commits_behind: [] },
      system: q === 'none' ? { package_count: 0, package_list: [] } : { package_count: 6, package_list: ['libssl3t64', 'openssl', 'libgbm1', 'mesa-vulkan-drivers', 'raspberrypi-net-mods', 'tzdata'] },
    };
  })(),
};

const SIM_LINES: Record<string, string[]> = {
  klipper: ['Updating Repo…', 'Git Repo klipper: Fetching changes from GitHub…', 'Git Repo klipper: Moving HEAD to v0.14.0-12', 'Checking Python packages…', 'Restarting service klipper…', 'Update Finished…'],
  mainsail: ['Downloading Client: mainsail', 'Client Download Complete, extracting release to /home/pi/mainsail', 'Client Update Finished: mainsail'],
  'r3dtech-configurator': ['Updating Repo…', 'Running install script', 'Restarting r3dtech-configurator', 'Update Finished…'],
  system: ['Updating packages…', 'Reading package lists…', 'Unpacking 14 packages…', 'Setting up packages…', 'System update complete.'],
};

/** Browser preview: our library/ as the dev server reads it (vite.config.ts); a build has none (the desktop app brings its own). */
let previewFiles: Promise<Record<string, string>> | undefined;
function previewLibrary(): Promise<Record<string, string>> {
  previewFiles ??= fetch('/__library').then(async (r) => {
    if (!r.ok) throw new Error('The hardware library is only in the app and the dev preview.');
    const l = (await r.json()) as { boards: Parameters<typeof libraryFileSet>[0]; entries: Parameters<typeof libraryAsFiles>[0] };
    return libraryFileSet(l.boards, libraryAsFiles(l.entries));
  });
  return previewFiles;
}
/** A board's or printer's library picture from the dev server, or null. */
async function previewPicture(kind: 'boards' | 'printers', id: string): Promise<string | null> {
  const url = `/__pictures/${kind}/${encodeURIComponent(id)}`;
  return (await fetch(url, { method: 'HEAD' }).then((r) => r.ok, () => false)) ? url : null;
}

/** Preview: file rows as the desktop app sends them. Made-up content, for the screens only. */
const previewEditable = { on: ['on', 'edited'].includes(new URLSearchParams(window.location.search).get('edit') ?? '') };
function SAMPLE_FILES(fresh: boolean, editable = false, edited = false): unknown[] {
  const d = (name: string, minus: string[], plus: string[]) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,${minus.length} +1,${plus.length} @@\n${minus.map((l) => `-${l}`).join('\n')}${minus.length ? '\n' : ''}${plus.map((l) => `+${l}`).join('\n')}\n`;
  // Editable + edited: you added a second MCU and changed max_velocity; the configurator changed max_velocity and a current.
  const inc = '[include RavenOS/printers/v-core-4-1/v-core-4-1.cfg]';
  const base = ['# V-Core 4.1 · generated by the configurator', inc, '', '[printer]', 'max_velocity: 300', '', '[tmc5160 stepper_x]', 'run_current: 1.1', ''].join('\n');
  const mine = base.replace(inc, `${inc}\n[mcu second]\nserial: /dev/serial/by-id/usb-Klipper_stm32f446xx-if00`).replace('max_velocity: 300', 'max_velocity: 250');
  const theirs = base.replace('max_velocity: 300', 'max_velocity: 400').replace('run_current: 1.1', 'run_current: 1.4');
  const gen = 'RavenOS.cfg';
  const generated = editable
    ? edited
      ? { fileName: gen, state: 'changed', order: 0, exists: true, overwrite: false, changedOnDisk: true, diskContent: mine, newContent: theirs, lastSavedContent: base, diff: d(gen, ['[mcu second]', 'serial: /dev/serial/by-id/usb-Klipper_stm32f446xx-if00', 'max_velocity: 250', 'run_current: 1.1'], ['max_velocity: 400', 'run_current: 1.4']) }
      : { fileName: gen, state: 'changed', order: 0, exists: true, overwrite: false, changedOnDisk: false, diskContent: base, newContent: theirs, lastSavedContent: base, diff: d(gen, ['max_velocity: 300', 'run_current: 1.1'], ['max_velocity: 400', 'run_current: 1.4']) }
    : { fileName: gen, state: 'changed', order: 0, exists: true, overwrite: true, diff: d(gen, ['# placeholder'], ['# V-Core 4.1 · generated by the configurator', inc, '[include RavenOS/boards/btt-octopus-pro-h723-11/config.cfg]']) };
  return [
    generated,
    fresh
      ? { fileName: 'printer.cfg', state: 'created', order: 1, exists: false, overwrite: true, diff: d('printer.cfg', [], ['[include RavenOS.cfg]', '[beacon]', 'serial: /dev/beacon']) }
      : { fileName: 'printer.cfg', state: 'changed', order: 1, exists: true, overwrite: true, changedOnDisk: true, diff: d('printer.cfg', ['[include RavenOS.cfg]', '[gcode_macro PARK_HIGH]', 'gcode: G0 Z200 F3000'], ['[include RavenOS.cfg]', '[beacon]', 'serial: /dev/beacon']) },
  ];
}

/** The raw lists (main.cjs engine-hw-lists) → ours. */
function hwListsFrom(r: Record<string, unknown>): HwLists {
  const heads = Array.isArray(r.heads) ? (r.heads as Record<string, unknown>[]) : [];
  return {
    hotends: optionsFrom(r.hotends),
    extruders: optionsFrom(r.extruders),
    probes: optionsFrom(r.probes),
    thermistors: optionsFrom(r.thermistors),
    heads: heads.map((h) => ({
      xEndstop: optionsFrom(h.xEndstop),
      yEndstop: optionsFrom(h.yEndstop),
      partFan: optionsFrom(h.partFan),
      hotendFan: optionsFrom(h.hotendFan),
      xAccelerometer: optionsFrom(h.xAccelerometer),
      yAccelerometer: optionsFrom(h.yAccelerometer),
      filamentSensor: withAllSensors(optionsFrom(h.filamentSensor)),
    })),
    controllerFan: optionsFrom(r.controllerFan),
    chamberLighting: optionsFrom(r.chamberLighting),
    chamberAirFilter: optionsFrom(r.chamberAirFilter),
    toolheadAlignmentSystem: optionsFrom(r.toolheadAlignmentSystem),
  };
}
