// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  boardLine,
  boardTitle,
  byDrivers,
  chipLabel,
  asksBeforeSwitch,
  COMMS_LABEL,
  type CommsMode,
  chipShort,
  controllerBoards,
  driverPlan,
  extrudersOf,
  makersOf,
  motionDriversOf,
  needsToolboard,
  searchBoards,
  setRole,
  addBoard,
  pickForChip,
  type BoardRole,
  type BoardScan,
  type ControllerRow,
  type LibraryBoard,
} from '@r3dtech/core';
import { DISCORD, GITHUB_REQUESTS } from './links';
import type { Host } from './host';
import type { Picked } from './Configure';

/**
 * Step 7 · inner step 2 · Main controller (mock-up `mockups/app.html#config`, DESIGN §2 step 7).
 * Rows = what the scan found on the Pi's USB (by name, or only the chip) plus boards added from the library.
 * Toolboards are inner step 3; the Pi's own host MCU is never a row.
 */
export interface ControllerProps {
  host: Host;
  address: string;
  picked: Picked;
  scan: BoardScan | 'loading' | { error: string };
  rows: ControllerRow[];
  onRows(rows: ControllerRow[]): void;
  onRescan(): void;
  onBack(): void;
  onNext(): void;
  /** USB / CAN / Mix (design-comms-mode.md); null = not known from the Pi, ask once; undefined = still reading. */
  comms?: CommsMode | null;
  onComms?(mode: CommsMode): void;
  /** "Rebuild" in the USB → CAN question: back to step 1. */
  onRebuild?(): void;
}

const LOGOS = import.meta.glob('./assets/brands/*.{png,svg}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
export const makerLogo = (maker: string) => {
  const slug = maker.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return Object.entries(LOGOS).find(([k]) => k.endsWith(`/${slug}.png`) || k.endsWith(`/${slug}.svg`))?.[1];
};


export function ControllerStep(props: ControllerProps) {
  const { scan, rows, onRows, picked } = props;
  // Screenshots/reviews: ?boards=<maker> opens the library on that maker, ?boards=chip on the found chip's boards.
  const qb = new URLSearchParams(window.location.search).get('boards');
  const chipRow0 = rows.find((r) => r.kind === 'chip' && r.device?.chip);
  const [libOpen, setLibOpen] = useState(!!qb);
  const [maker, setMaker] = useState<string | null>(qb && qb !== 'chip' ? qb : null);
  const [chip, setChip] = useState<{ key: string; chip: string } | null>(qb === 'chip' && chipRow0 ? { key: chipRow0.key, chip: chipRow0.device!.chip! } : null);
  const [query, setQuery] = useState('');
  const [askBoard, setAskBoard] = useState(false);
  const qbDone = useRef(false);
  useEffect(() => {
    if (qb === 'chip' && !qbDone.current && chipRow0) {
      qbDone.current = true;
      setChip({ key: chipRow0.key, chip: chipRow0.device!.chip! });
    }
  }, [qb, chipRow0]);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

  const ready = typeof scan === 'object' && 'boards' in scan;
  const library = useMemo(() => (ready ? controllerBoards(scan.boards).sort(byDrivers) : []), [scan, ready]);
  const need = motionDriversOf(picked.printer);
  const heads = extrudersOf(picked.printer);
  const plan = driverPlan(rows, need);
  const multi = plan.extra.length > 0;
  const fresh = ready && !rows.some((r) => r.kind !== 'added');
  const showLib = libOpen || (ready && rows.length === 0);
  const printerName = `${picked.printer.name}${picked.printer.sizes.length > 1 ? ` ${picked.size}` : ''}`;

  const openLib = (c?: { key: string; chip: string }) => {
    setLibOpen(true);
    setChip(c ?? null);
    setMaker(null);
    setQuery('');
    requestAnimationFrame(() => document.getElementById('blib')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const closeLib = () => {
    setLibOpen(false);
    setChip(null);
    setMaker(null);
    setQuery('');
  };
  const use = (b: LibraryBoard) => {
    if (chip) onRows(pickForChip(rows, chip.key, b));
    else onRows(addBoard(rows, b));
    if (rows.length) closeLib();
    else setChip(null);
  };
  const role = (key: string, r: BoardRole | 'remove') => onRows(setRole(rows, key, r));
  const single = () => onRows(rows.filter((r) => !(r.kind === 'added' && r.role === 'extra')).map((r) => (r.role === 'extra' ? { ...r, role: 'ignore' as const } : r)));
  const multiOn = () => {
    if (multi) return;
    const spare = rows.find((r) => r.role === 'ignore' && r.board);
    if (spare) role(spare.key, 'extra');
    else openLib();
  };

  if (scan === 'loading')
    return (
      <div className="cs">
        <Head />
        <div className="cfg-wait">
          <span className="spinner" /> Scanning the Pi’s USB ports for controller boards…
        </div>
      </div>
    );
  if (!ready)
    return (
      <div className="cs">
        <Head />
        <div className="warnbox">Couldn’t scan for boards: {scan.error}</div>
        <div className="navrow">
          <button className="btn" onClick={props.onBack}>← Printer</button>
          <button className="btn" onClick={props.onRescan}>Scan again</button>
        </div>
      </div>
    );

  const secs = Math.max(0, Math.round((Date.now() - Date.parse(scan.at)) / 1000));
  const ago = secs < 60 ? `${secs} s ago` : `${Math.round(secs / 60)} min ago`;
  const usbCount = rows.filter((r) => r.kind !== 'added').length;
  const sugWhy = !plan.main
    ? 'pick your main board first, from the board library.'
    : plan.suggestMulti
      ? `because the ${printerName} needs ${need} motion drivers and the main board gives ${plan.mainD}${usbCount > 1 ? ', and the scan found a second controller board' : '; add a second board from the library'}.`
      : `because the main board already gives the ${need} motion drivers needed.`;
  const n = Math.max(need, plan.have);

  return (
    <div className="cs">
      <Head />
      <div className="panel scanbar">
        <span className={`dot${fresh ? ' warn' : ' ok'}`} />
        <b>Scan finished</b>
        <span className="hint">controller boards · {usbCount ? `USB ${usbCount}` : 'none found'} · {ago}</span>
        <span className="acts">
          <WiringGuide printer={picked.printer} />
          {!showLib && (
            <button className="btn sm ghost" onClick={() => openLib()} data-tip="For a board the scan can’t see, e.g. a new one without Klipper.">
              ＋ Add from the board library
            </button>
          )}
          <button className="btn sm" onClick={props.onRescan}>Scan again</button>
        </span>
      </div>

      <CommsBar {...props} />

      <div className="crows">
        {rows.map((r) => (
          <Row key={r.key} {...props} r={r} library={library} onRole={role} onPick={(b) => onRows(pickForChip(rows, r.key, b))} onAllChip={(c) => openLib({ key: r.key, chip: c })} onBus={(bus) => onRows(rows.map((x) => (x.key === r.key ? { ...x, bus } : x)))} />
        ))}
      </div>

      {showLib && (
        <div className="panel blib" id="blib">
          <div className="blibh">
            <span className="k">Board library</span>
            <span className="hint">
              {library.length} boards · {makersOf(library).length} makers
            </span>
            {rows.length > 0 && <button className="btn sm ghost" onClick={closeLib}>Close</button>}
          </div>
          <div className="blibintro">
            {rows.length === 0 ? (
              <>
                <b>Nothing found on USB.</b> A new board has no Klipper yet, so it can’t tell us its name. Pick its maker, then the board. It gets Klipper in Board preparation.
              </>
            ) : fresh ? (
              'Add another board, e.g. a second board for more drivers.'
            ) : (
              'Board not found, or a new one without Klipper? Pick it here.'
            )}
          </div>
          <div className="ps-search libsearch">
            <span className="qwrap">
              <span className="mag">⌕</span>
              <input className="inp" value={query} placeholder="Search a board or chip: Octopus, Spider, M8P, H723 …" spellCheck={false} autoComplete="off" aria-label="Search the board library" onChange={(e) => setQuery(e.target.value)} />
            </span>
          </div>
          <Library {...props} library={library} query={query} maker={maker} chip={chip?.chip ?? null} rows={rows} need={need} heads={heads} onMaker={(m) => (setMaker(m), setChip(null), setQuery(''))} onUse={use} onNotListed={() => setAskBoard(true)} />
        </div>
      )}

      <h3 className="ch3">How many controller boards?</h3>
      <div className="hint">
        {plan.main ? (
          <>
            Suggested: <b className="acc">{plan.suggestMulti ? 'main board + 1 extra MCU' : 'single main board'}</b>, {sugWhy}
          </>
        ) : (
          `No main board yet: ${sugWhy}`
        )}
      </div>
      <div className="mcuchoice">
        <button className={`opt${multi ? '' : ' sel'}`} onClick={single}>
          <b>
            Single main board{plan.main && !plan.suggestMulti && <span className="sug">suggested</span>}
          </b>
          One board drives all motors. Toolboards are added in the next step.
        </button>
        <button className={`opt${multi ? ' sel' : ''}`} onClick={multiOn}>
          <b>
            Main board + extra MCU(s){plan.main && plan.suggestMulti && <span className="sug">suggested</span>}
          </b>
          A second board for more drivers or pins, e.g. a big IDEX or a 4-Z printer.
        </button>
      </div>

      <div className="panel drvpanel">
        <div className="dh">
          <span className="k">Stepper drivers</span>
          <span className={`pfit${plan.fit ? '' : ' w'}`}>{plan.fit ? 'Enough' : `Short by ${need - plan.have}`}</span>
        </div>
        <b>
          {printerName} needs {need} motion drivers · you have {plan.have}
        </b>
        <div className="dbar">
          {Array.from({ length: n }, (_, i) => (
            <i key={i} className={i < plan.mainD ? 'f' : i < plan.have ? 'x' : 'm'} style={i >= need && i < plan.have ? { opacity: 0.35 } : undefined} />
          ))}
        </div>
        <div className="dleg">
          <span>
            <i style={{ background: 'var(--accent)' }} />
            Main board {plan.mainD}
          </span>
          {multi && (
            <span>
              <i style={{ background: 'var(--info)' }} />
              Extra MCU {plan.extraD}
              {plan.extra.some((r) => !r.board) ? ' (pick the board to count it)' : ''}
            </span>
          )}
          {plan.have > need && (
            <span>
              <i style={{ background: 'var(--border-2)' }} />
              dim = spare
            </span>
          )}
          {!plan.fit && (
            <span>
              <i style={{ background: 'rgba(245,158,11,.2)', border: '1px solid var(--warn)' }} />
              missing
            </span>
          )}
        </div>
        <div className="hint dnote">
          Information only: you can continue either way. The {heads} extruder driver{heads > 1 ? 's are' : ' is'} counted in Toolboards &amp; connection (toolboard or main board).
        </div>
      </div>
      <div className="cnote">ⓘ&nbsp; A board that isn’t flashed yet shows up as “DFU mode” (STM32 0483:df11) or not at all. Pick it from the board library; it gets flashed in Board preparation.</div>

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>← Printer</button>
        <button className="btn primary" disabled={!plan.main?.board || props.comms === null} onClick={props.onNext} data-tip={props.comms === null ? 'Pick how your boards talk to the Pi first' : plan.main?.board ? undefined : 'Pick your main board first'}>
          Next: Toolboards &amp; connection →
        </button>
      </div>

      {askBoard && <BoardNotListed onClose={() => setAskBoard(false)} />}
    </div>
  );
}

function Head() {
  return (
    <>
      <div className="eyebrow">Main controller · 2 of 8</div>
      <h2>Confirm your main controller</h2>
      <p className="hint cs-lead">
        We scanned the Pi’s USB ports for controller boards (toolboards come in the next step). Confirm what we found, or pick a new board from the library, and tell us if the
        printer uses more than one controller board.
      </p>
    </>
  );
}

const ROLES: [BoardRole | 'remove', string][] = [
  ['main', 'Main board'],
  ['extra', 'Extra MCU'],
  ['ignore', 'Ignore'],
];

function Row({ host, address, r, library, onRole, onPick, onAllChip, onBus, comms }: ControllerProps & { r: ControllerRow; library: LibraryBoard[]; onRole(k: string, r: BoardRole | 'remove'): void; onPick(b: LibraryBoard): void; onAllChip(chip: string): void; onBus(bus: 'USB' | 'CAN'): void }) {
  const b = r.board;
  const can = r.bus === 'CAN';
  const path = can ? `canbus_uuid: ${r.uuid ?? 'read right after flashing, in Board preparation'}` : r.device?.waiting ? r.device.path : r.kind === 'found' && b ? (r.device?.path ?? `/dev/serial/by-id/usb-Klipper_…_${b.id}-if00`) : r.kind === 'chip' ? r.device!.path : 'not running Klipper yet · shows up after Board preparation';
  const name = b ? boardTitle(b) : `${chipLabel(r.device?.chip) || 'Unknown chip'} ${r.device?.waiting ? 'waiting in its bootloader' : 'running Klipper'}`;
  const sameChip = r.kind === 'chip' && r.device?.chip ? library.filter((x) => x.chip === r.device!.chip) : [];
  const roles = r.kind === 'added' ? ROLES.map(([k, l]) => (k === 'ignore' ? (['remove', 'Remove'] as [BoardRole | 'remove', string]) : [k, l] as [BoardRole | 'remove', string])) : ROLES;
  const badge =
    r.device?.waiting && b ? (
      <span className="pfit i" data-tip="It’s on the Pi’s USB in its bootloader, not running Klipper yet.">Waiting</span>
    ) : r.kind === 'found' ? (
      <span className="pfit" data-tip="The board told us its name: its firmware was built with this board selected.">Exact match</span>
    ) : r.kind === 'added' ? (
      <span className="pfit i" data-tip="Picked from the board library. Not seen by the scan yet: it has no Klipper until Board preparation.">Added by you</span>
    ) : b ? (
      <span className="pfit" data-tip="Picked by hand from the boards with this chip.">Picked by you</span>
    ) : (
      <span className="pfit w" data-tip="Only the chip is known. Pick the board below; nothing is locked until you do.">Pick the board</span>
    );
  const why =
    r.device?.waiting && b
      ? `Waiting in its bootloader. It gets Klipper over USB in Board preparation. ${boardLine(b)}`
      : r.kind === 'found'
      ? 'Named by its own firmware (flashed with Klipper before).'
      : r.kind === 'added'
        ? `Added by you from the board library. It gets Klipper in Board preparation; after that the scan finds it by name. ${b ? boardLine(b) : ''}`
        : b
          ? `Picked by you · ${b.drivers} drivers. The board name goes into the firmware when it’s flashed in Board preparation, so next time it’s found by name.`
          : 'Chip known, board not. Same chip on these boards; pick yours so its pins and drivers are right:';
  const meta = [
    can ? 'CAN' : 'USB',
    b?.chip ? chipLabel(b.chip) : '',
    b ? `${b.drivers} driver${b.drivers === 1 ? '' : 's'}` : 'drivers once the board is picked',
  ].filter(Boolean);
  return (
    <div className={`prow crow${r.role === 'main' ? ' main' : ''}${r.kind === 'added' ? ' added' : ''}`}>
      <div className="pth">{b ? <BoardPic host={host} address={address} b={b} /> : <span className="chipimg">{chipShort(r.device?.chip)}</span>}</div>
      <div className="pmain">
        <b>{name}</b>
        <div className="cmeta">
          {meta.join(' · ')}
          {r.role === 'main' ? <> · <span className="acc">main board</span></> : r.role === 'extra' ? <> · <span className="inf">extra MCU</span></> : null}
        </div>
        <div className="ppath" data-tip={path}>{path}</div>
        <div className="pdesc">
          {why}
          {comms === 'mix' && (
            <div className="bopts" data-tip="Mix: pick how this board talks to the Pi.">
              <span className="pl">Talks to the Pi over:</span>
              {(['USB', 'CAN'] as const).filter((x) => x === 'USB' || !b || !!b.can).map((x) => (
                <button key={x} className={`sz${(r.bus ?? 'USB') === x ? ' on' : ''}`} onClick={() => onBus(x)}>
                  {x}
                </button>
              ))}
            </div>
          )}
          {r.kind === 'chip' && r.device?.chip && (
            <div className="bopts">
              <span className="pl">{b ? 'Change:' : 'Which board?'}</span>
              {sameChip.slice(0, 4).map((x) => (
                <button key={x.id} className={`sz${b?.id === x.id ? ' on' : ''}`} onClick={() => onPick(x)}>
                  {boardTitle(x)}
                </button>
              ))}
              {sameChip.length > 4 && (
                <button className="sz more" onClick={() => onAllChip(r.device!.chip!)}>
                  All {sameChip.length} {chipLabel(r.device.chip).replace('STM32', '')} boards →
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="pbadges">{badge}</div>
      <div className="seg">
        {roles.map(([k, l]) => (
          <button key={k} className={r.role === k ? 'on' : ''} onClick={() => onRole(r.key, k)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function Library(props: ControllerProps & { library: LibraryBoard[]; query: string; maker: string | null; chip: string | null; need: number; heads: number; onMaker(m: string | null): void; onUse(b: LibraryBoard): void; onNotListed(): void }) {
  const { library, query, maker, chip, rows } = props;
  const makers = makersOf(library);
  const q = query.trim();
  const list = q ? searchBoards(library, q) : chip ? library.filter((b) => b.chip === chip) : maker ? library.filter((b) => b.maker === maker) : null;
  if (!list)
    return (
      <div className="ps-tiles btiles">
        {makers.map((m) => (
          <button key={m.name} className="ps-tile" onClick={() => props.onMaker(m.name)}>
            <span className="logo">{makerLogo(m.name) ? <img src={makerLogo(m.name)} alt={m.name} /> : <span className="wordmark">{m.name}</span>}</span>
            <b>{m.name}</b>
            <span className="hint">
              {m.count} board{m.count === 1 ? '' : 's'}
            </span>
          </button>
        ))}
        <div className="ps-tile own bown">
          <b>My board isn’t listed</b>
          <span className="hint">Send us its details and we’ll add it to the library.</span>
          <button className="btn sm" onClick={props.onNotListed}>Help us add it →</button>
        </div>
      </div>
    );
  const chipRow = chip ? rows.find((r) => r.kind === 'chip' && r.device?.chip === chip && !r.board) : undefined;
  return (
    <div className="ps-list blist">
      {!q && (
        <div className="ps-brandbar">
          {chip ? <span className="chipimg sm">{chipShort(chip)}</span> : maker && makerLogo(maker) ? <span className="blogo"><img src={makerLogo(maker)} alt="" /></span> : null}
          <b>{chip ? `Boards with an ${chipLabel(chip)}` : maker}</b>
          <span className="hint">
            {list.length} {list.length === 1 ? 'board' : 'boards'} · {chip ? 'the chip the scan found' : 'most drivers first'}
          </span>
          <button className="btn sm" onClick={() => props.onMaker(null)}>← All makers</button>
        </div>
      )}
      {list.map((b) => (
        <LibRow key={b.id} {...props} b={b} chipHit={!!chipRow || (!!chip && b.chip === chip)} />
      ))}
      {!list.length && (
        <p className="hint ps-none">
          No board called “{query}” in the library yet. Use <b>My board isn’t listed</b>.
        </p>
      )}
    </div>
  );
}

function LibRow({ host, address, b, rows, need, heads, chipHit, onUse }: ControllerProps & { b: LibraryBoard; need: number; heads: number; chipHit: boolean; onUse(b: LibraryBoard): void }) {
  const inUse = rows.some((r) => r.board?.id === b.id);
  const plan = driverPlan(rows, need);
  // Each board is judged on its own drivers (an IDEX needs 7 for motion; a 5-driver SKR 3 is short by 2), never
  // on top of the board already in use: that made every row say "Enough" once a main board was set.
  const alone = b.drivers;
  const together = plan.main ? plan.have + b.drivers : b.drivers;
  const toolboard = needsToolboard(b, need, heads);
  return (
    <div className={`prow brow${inUse ? ' on' : ''}`} role="button" tabIndex={0} onClick={() => !inUse && onUse(b)} onKeyDown={(e) => e.key === 'Enter' && !inUse && onUse(b)}>
      <div className="pth">
        <BoardPic host={host} address={address} b={b} />
      </div>
      <div className="pmain">
        <b>{boardTitle(b)}</b>
        <span className="mono">
          {chipLabel(b.chip)} · {b.drivers} drivers · main board
        </span>
        <span className="pdesc">{boardLine(b)}</span>
        <BoardInfo host={host} address={address} b={b} />
      </div>
      <div className="pbadges">
        {toolboard && (
          <span className="pfit w" data-tip={`This board has ${b.drivers} drivers; the printer needs ${need + heads} with the extruder${heads > 1 ? 's' : ''}. It runs extruderless: the extruder motor goes on a toolboard, which you add in the next step.`}>
            Needs a toolboard
          </span>
        )}
        {chipHit && <span className="pfit" data-tip="Same chip as the board the scan found but couldn’t name.">Matches the found chip</span>}
        {need > 0 && (
          <span
            className={`pfit${alone >= need ? '' : ' w'}`}
            data-tip={`This board has ${alone} drivers; the printer needs ${need} for motion.${alone < need && plan.main && together >= need ? ` As a second board next to the ${plan.main.board ? boardTitle(plan.main.board) : 'main board'} you’d have ${together}.` : ''}`}
          >
            {alone >= need ? 'Enough drivers' : `Short by ${need - alone}`}
          </span>
        )}
      </div>
      <button className={`btn sm${inUse ? '' : ' primary'}`} disabled={inUse} onClick={(e) => (e.stopPropagation(), onUse(b))}>
        {inUse ? '✓ In use' : 'Use this board'}
      </button>
    </div>
  );
}

/** Opens the maker's own wiring guide for the picked printer (Q583). Rat Rig only for now; greyed where Rat Rig has no page. */
export function WiringGuide({ printer }: { printer: Picked['printer'] }) {
  if (printer.wiringGuide)
    return (
      <a className="btn sm ghost" href={printer.wiringGuide} target="_blank" rel="noreferrer" data-tip={`${printer.brand}’s own wiring guide for this printer, opened in your browser.`}>
        {printer.brand} wiring guide ↗
      </a>
    );
  if (printer.brand !== 'Rat Rig') return null;
  return (
    <span data-tip={`Rat Rig has no wiring guide for the ${printer.name}.`}>
      <button className="btn sm ghost" disabled>Rat Rig wiring guide</button>
    </span>
  );
}

/**
 * The board's documentation link, manual (PDF) and wiring diagram, from our library.
 * Every link is listed; one the board data doesn't have is greyed with the reason.
 */
export function BoardInfo({ host, address, b }: { host: Host; address: string; b: LibraryBoard }) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<'manual' | 'wiring' | null>(null);
  const open = async (kind: 'manual' | 'wiring') => {
    setBusy(kind);
    setNote(null);
    try {
      const r = await host.pi.boardFile(address, b.id, kind);
      if (r === 'missing') setNote(`Our library has no ${kind === 'manual' ? 'manual' : 'wiring diagram'} for this board.`);
    } catch {
      setNote('Couldn’t download the file from GitHub (no internet?).');
    } finally {
      setBusy(null);
    }
  };
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <span className="binfo" onClick={stop} onKeyDown={stop}>
      {b.docs ? (
        <a href={b.docs} target="_blank" rel="noreferrer">Documentation ↗</a>
      ) : (
        <span className="off" data-tip="Our library has no documentation page for this board.">Documentation</span>
      )}
      {b.manualLink ? (
        <a href={b.manualLink} target="_blank" rel="noreferrer" data-tip="The maker’s own manual for this board, opened in your browser.">Manual ↗</a>
      ) : (
        <button className="linkbtn" disabled={!b.hasManual || busy !== null} data-tip={b.hasManual ? 'The maker’s manual, opened in your PDF viewer.' : 'Our library has no manual for this board.'} onClick={() => void open('manual')}>
          {busy === 'manual' ? 'Opening…' : 'Manual (PDF)'}
        </button>
      )}
      <button className="linkbtn" disabled={!b.hasWiring || busy !== null} data-tip={b.hasWiring ? 'Where each part plugs in, opened in your image viewer.' : 'Our library has no wiring diagram for this board.'} onClick={() => void open('wiring')}>
        {busy === 'wiring' ? 'Opening…' : 'Wiring diagram'}
      </button>
      {note && <span className="binote">{note}</span>}
    </span>
  );
}

/** The board's photo (`unit`: else that unit's), or a board drawn from its driver count (marked "drawn"). */
export function BoardPic({ host, address, b, unit }: { host: Host; address: string; b: LibraryBoard; unit?: string }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // Add-on boards the board list leaves out (ViViD, its buffer) still have their photo in our library: always ask for it.
    const own = b.hasImage || b.addon ? host.pi.boardImage(address, b.id).catch(() => null) : Promise.resolve(null);
    void own
      .then((u) => u ?? (unit ? host.pi.unitImage(unit) : null))
      .then((u) => live && setSrc(u), () => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [host, address, b, unit]);
  if (src) return <img src={src} alt="" />;
  return (
    <>
      <span className="bdraw" dangerouslySetInnerHTML={{ __html: boardSvg(b.drivers) }} />
      {src === null && <span className="lbl" data-tip="No photo in the library yet. Drawn from the board’s definition (number of drivers).">drawn</span>}
    </>
  );
}

/** Setup progress side panel: the controller boards on this Pi (found by the scan), then the ones you added (mock-up #foundlist). */
export function SideFound({ host, address, rows }: { host: Host; address: string; rows: ControllerRow[] }) {
  const found = rows.filter((r) => r.kind !== 'added');
  const added = rows.filter((r) => r.kind === 'added');
  const item = (r: ControllerRow, line: string) => (
    <div className="found" key={r.key}>
      {r.board ? (
        <span className="fpic">
          <BoardPic host={host} address={address} b={r.board} />
        </span>
      ) : (
        <span className="chipimg sm">{chipShort(r.device?.chip)}</span>
      )}
      <div>
        <b>{r.board ? boardTitle(r.board).replace(/^BTT /, '') : `${chipLabel(r.device?.chip)} board`}</b>
        <span>{line}</span>
      </div>
    </div>
  );
  return (
    <>
      <div className="spsub">Controller boards on this Pi</div>
      {found.length ? (
        found.map((r) => item(r, r.board ? `USB · ${r.board.drivers} drivers${r.kind === 'chip' ? ' · picked by you' : ''}` : 'USB · board not known yet'))
      ) : (
        <div className="found">
          <span className="chipimg sm none">–</span>
          <div>
            <b>No controller board found</b>
            <span>new boards show up after Board preparation</span>
          </div>
        </div>
      )}
      {added.length > 0 && (
        <>
          <div className="spsub plain">Added by you</div>
          {added.map((r) => item(r, `${chipLabel(r.board?.chip)} · ${r.board?.drivers} drivers · flashed in Board preparation`))}
        </>
      )}
    </>
  );
}

/** A board drawn from its number of drivers (mock-up boardSvg). */
function boardSvg(n: number): string {
  const per = Math.min(5, Math.ceil(n / 2)) || 1;
  const rowsN = Math.ceil(n / per);
  let s = '';
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / per);
    const c = i % per;
    const x = 14 + c * 19;
    const y = 12 + r * 20;
    s += `<rect x="${x}" y="${y}" width="14" height="14" rx="1.5" fill="#262b36" stroke="#3b4252"/><path d="M${x + 3} ${y + 4}h8M${x + 3} ${y + 7}h8M${x + 3} ${y + 10}h8" stroke="#4b5563" stroke-width="1"/>`;
  }
  return `<svg viewBox="0 0 120 80" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="114" height="72" rx="5" fill="#16301f" stroke="#2f6b47" stroke-width="1.5"/>${s}<rect x="${14 + per * 19}" y="${rowsN > 1 ? 24 : 14}" width="16" height="16" rx="1.5" fill="#0d0f13" stroke="#374151"/><rect x="0" y="56" width="10" height="8" rx="1" fill="#9ca3af"/><circle cx="9" cy="10" r="2" fill="none" stroke="#2f6b47"/><circle cx="111" cy="70" r="2" fill="none" stroke="#2f6b47"/></svg>`;
}

/** "My board isn't listed": same route as printers (decision 55b, Discord only for now). */
export function BoardNotListed({ onClose, kind = 'board' }: { onClose(): void; kind?: 'board' | 'toolboard' }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel box" role="dialog" aria-labelledby="bnl-t">
        <div className="eyebrow">My {kind} isn’t listed</div>
        <h2 id="bnl-t">Help us add your {kind}</h2>
        <p>
          Not every {kind} can be set up yet. <b>We’re looking into it.</b>
        </p>
        <p>
          Tell us the <b>manufacturer and the product name</b> in <b>#printer-submissions</b> on our Discord, or on GitHub. We find the maker’s documents and add it to
          our library.
        </p>
        <div className="dn-actions">
          <a className="btn" href={DISCORD} target="_blank" rel="noreferrer">
            Open our Discord
          </a>
          <a className="btn" href={GITHUB_REQUESTS} target="_blank" rel="noreferrer">
            Ask on GitHub
          </a>
          <button className="btn primary" onClick={onClose} autoFocus>
            Back to the library
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Communication line (design-comms-mode.md §2): the mode picked in step 2 or found on the Pi, with Change. Not known =
 * ask once here. USB → CAN / Mix asks first: every image already has CAN0 + Katapult, so no new image is needed.
 */
function CommsBar({ comms, onComms, onRebuild }: ControllerProps) {
  const [open, setOpen] = useState(false);
  // Screenshots/reviews: ?commsask=can|mix opens the USB → CAN question.
  const [ask, setAsk] = useState<CommsMode | null>(() => { const q = new URLSearchParams(window.location.search).get('commsask'); return q === 'can' || q === 'mix' ? q : null; });
  if (comms === undefined) return null;
  const pick = (m: CommsMode) => {
    setOpen(false);
    if (comms && asksBeforeSwitch(comms, m)) setAsk(m);
    else if (m !== comms) onComms?.(m);
  };
  const choices = (
    <div className="seg">
      {(['usb', 'can', 'mix'] as const).map((m) => (
        <button key={m} className={comms === m ? 'on' : ''} onClick={() => pick(m)}>
          {COMMS_LABEL[m]}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <div className={`panel scanbar${comms === null ? ' warnbar' : ''}`}>
        <b>Communication</b>
        {comms === null ? (
          <span className="hint">How do your boards talk to the Pi? We couldn’t read it from this Pi, so pick it once.</span>
        ) : (
          <span className="hint">
            {COMMS_LABEL[comms]} · {comms === 'usb' ? 'every board on USB' : comms === 'can' ? 'every board on CAN (main board as USB-to-CAN bridge)' : 'pick USB or CAN per board'}
          </span>
        )}
        <span className="acts">
          {comms === null || open ? choices : (
            <button className="btn sm" onClick={() => setOpen(true)}>Change</button>
          )}
        </span>
      </div>
      {ask && (
        <div className="modal" onClick={(e) => e.target === e.currentTarget && setAsk(null)}>
          <div className="panel box" role="dialog" aria-labelledby="can-t">
            <div className="eyebrow">Switch to {COMMS_LABEL[ask]}</div>
            <h2 id="can-t">CAN is already fully working on your device</h2>
            <p>You don’t need to rebuild the image to use it. Would you like to change the hardware only, or do a full restart?</p>
            <div className="dn-actions" style={{ gap: '.5rem' }}>
              <button className="btn" onClick={() => (setAsk(null), onRebuild?.())} data-tip="Back to step 1 to build a new image from the start.">Rebuild</button>
              <button className="btn primary" onClick={() => (onComms?.(ask), setAsk(null))} data-tip="Switch now and go on with your boards; Board preparation flashes them for CAN.">Change</button>
              <button className="btn ghost" onClick={() => setAsk(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
