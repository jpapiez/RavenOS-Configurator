// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useMemo, useState } from 'react';
import {
  addToolboard,
  boardLine,
  boardTitle,
  busOf,
  canCapable,
  chipLabel,
  driverPlan,
  freeHead,
  headLabel,
  headsOf,
  makersOf,
  missingHeads,
  onHead,
  pickToolboard,
  searchBoards,
  setToolRole,
  setWiring,
  toolboardsOf,
  toolDrivers,
  toolTitle,
  toolboardOffWhy,
  COMMS_LABEL,
  type BoardScan,
  type CommsMode,
  type ControllerRow,
  type Head,
  type LibraryBoard,
  type ToolRole,
  type ToolRow,
  type ToolScan,
  type WireMap,
} from '@r3dtech/core';
import type { Host } from './host';
import type { Picked } from './Configure';
import { BoardInfo, BoardNotListed, BoardPic, makerLogo, WiringGuide } from './ControllerStep';
import { stepOf } from './steps';

/**
 * Step 7 · inner step 3 · Toolboards & connection (mock-up `mockups/app.html#config` "Step 7 · 3", DESIGN §2 step 7 "Inner step 3").
 * Same look as Main controller. Rows = toolboards Moonraker sees on USB (by name), CAN toolboards already under their role in
 * the config, and toolboards added from the library. A found CAN UUID is never a row (design-comms-mode §4).
 * The comms mode decides USB / CAN; in Mix each row has its own switch.
 * Role strip: one button per toolhead (IDEX: T0 · left, T1 · right) + Ignore; never two boards on one toolhead.
 */
export interface ToolProps {
  host: Host;
  address: string;
  picked: Picked;
  /** The board scan from inner step 2: its toolboards are the library. */
  boards: BoardScan | 'loading' | { error: string } | null;
  controllers: ControllerRow[];
  scan: ToolScan | 'loading' | { error: string };
  rows: ToolRow[];
  /** USB / CAN / Mix (design-comms-mode.md), from Main controller's Communication line. */
  comms: CommsMode;
  wire: WireMap;
  onChange(rows: ToolRow[], wire: WireMap): void;
  onRescan(): void;
  onBack(): void;
  onNext(): void;
}

export function ToolStep(props: ToolProps) {
  const { scan, rows, wire, picked, boards, onChange } = props;
  // Screenshots/reviews: ?tlib=<maker> opens the toolboard library on that maker, ?tlib=open on the maker tiles.
  const ql = new URLSearchParams(window.location.search).get('tlib');
  const [libOpen, setLibOpen] = useState(!!ql);
  const [maker, setMaker] = useState<string | null>(ql && ql !== 'open' ? ql : null);
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [ask, setAsk] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);

  const library = useMemo(() => (boards && typeof boards === 'object' && 'boards' in boards ? toolboardsOf(boards.boards) : []), [boards]);
  const heads = headsOf(picked.printer);
  // Ask "toolboard or wired" only for a toolhead that has no toolboard found or added yet.
  const askWire = heads.some((h) => !(wire[h] === 'board' && onHead(rows, h)));
  const idex = heads.length > 1;
  const ready = typeof scan === 'object' && 'usb' in scan;
  const showLib = libOpen || (ready && rows.length === 0);

  const openLib = (forKey?: string) => {
    setLibOpen(true);
    setPickFor(forKey ?? null);
    setMaker(null);
    setQuery('');
    requestAnimationFrame(() => document.getElementById('tlib')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const closeLib = () => {
    setLibOpen(false);
    setPickFor(null);
    setMaker(null);
    setQuery('');
  };
  const use = (b: LibraryBoard) => {
    if (pickFor) onChange(pickToolboard(rows, pickFor, b, heads, wire), wire);
    else onChange(addToolboard(rows, b, heads, wire), wire);
    if (rows.length) closeLib();
    else setPickFor(null);
  };
  const role = (key: string, r: ToolRole | 'remove') => onChange(setToolRole(rows, key, r), wire);
  const wiring = (h: Head, w: 'board' | 'main') => {
    const n = setWiring(rows, wire, h, w);
    onChange(n.rows, n.wire);
  };

  if (scan === 'loading' || boards === 'loading' || boards === null)
    return (
      <div className="cs">
        <Head />
        <div className="cfg-wait">
          <span className="spinner" /> Looking for toolboards on CAN and USB…
        </div>
      </div>
    );
  if (!ready || !(typeof boards === 'object' && 'boards' in boards))
    return (
      <div className="cs">
        <Head />
        <div className="warnbox">Couldn’t look for toolboards: {!ready ? (scan as { error: string }).error : (boards as { error: string }).error}</div>
        <div className="navrow">
          <button className="btn" onClick={props.onBack}>← Main controller</button>
          <button className="btn" onClick={props.onRescan}>Scan again</button>
        </div>
      </div>
    );

  const secs = Math.max(0, Math.round((Date.now() - Date.parse(scan.at)) / 1000));
  const ago = secs < 60 ? `${secs} s ago` : `${Math.round(secs / 60)} min ago`;
  // Where the scan found them (not the bus they're going to): CAN = a UUID, USB = a device path.
  const nCan = rows.filter((r) => r.kind !== 'added' && !!r.uuid).length;
  const nUsb = rows.filter((r) => r.kind !== 'added' && !!r.path).length;
  const plan = driverPlan(props.controllers, 0);
  const toolD = toolDrivers(rows, heads, wire);
  const need = picked.printer.drivers;
  const have = plan.mainD + plan.extraD + toolD;
  const fit = have >= need;
  const n = Math.max(need, have);
  const base = plan.mainD + plan.extraD;
  const missing = missingHeads(rows, heads, wire);
  const fh = freeHead(rows, heads, wire);
  const mainName = plan.main?.board ? boardTitle(plan.main.board) : 'main board';
  const printerName = `${picked.printer.name}${picked.printer.sizes.length > 1 ? ` ${picked.size}` : ''}`;
  const usesCan = rows.some((r) => r.bus === 'CAN' && (r.kind !== 'added' || r.role !== 'ignore'));
  const usesUsb = rows.some((r) => r.bus === 'USB');
  const noCan = scan.canState === 'none';

  return (
    <div className="cs">
      <Head />
      <div className="panel scanbar">
        <span className={`dot${rows.some((r) => r.kind !== 'added') ? ' ok' : ' warn'}`} />
        <b>Scan finished</b>
        <span className="hint" data-tip={noCan ? `The Pi has no ${scan.canInterface} interface: no USB-CAN adapter, or CAN isn’t set up yet (step ${stepOf('comms').n}, Communications).` : undefined}>
          toolboards · {noCan ? `no CAN interface (${scan.canInterface})` : `CAN ${nCan}`} · USB {nUsb} · {ago}
        </span>
        <span className="acts">
          <WiringGuide printer={picked.printer} />
          {!showLib && (
            <button className="btn sm ghost" onClick={() => openLib()} data-tip="For a toolboard the scan can’t see, e.g. a new one without Klipper.">
              ＋ Add from the toolboard library
            </button>
          )}
          <button className="btn sm" onClick={props.onRescan}>Scan again</button>
        </span>
      </div>
      {typeof scan.canState === 'object' && <div className="warnbox">Couldn’t ask the CAN bus: {scan.canState.error}</div>}
      {idex && missing.length > 0 && (
        <div className="panel idexguide">
          <b>IDEX: one toolboard per carriage, picked one at a time.</b>
          <ol>
            {heads.map((h) => {
              const r = onHead(rows, h);
              return (
                <li key={h} className={r || wire[h] === 'main' ? 'done' : ''}>
                  <b>{headLabel(h, idex)}</b>:{' '}
                  {wire[h] === 'main' ? (
                    <>✓ wired to the main board</>
                  ) : r ? (
                    <>✓ {toolTitle(r)}</>
                  ) : h === fh ? (
                    <>
                      press <b>＋ Add from the toolboard library</b> and click its board. Same model as the other side? Click the same board again.
                    </>
                  ) : (
                    <>next, the same way</>
                  )}
                </li>
              );
            })}
          </ol>
          <span className="hint">A board on the wrong side? Switch it with the T0 / T1 buttons on its row.</span>
        </div>
      )}

      <div className="crows">
        {rows.map((r) => (
          <Row key={r.key} {...props} r={r} heads={heads} idex={idex} library={library} onRole={role} onPick={(b) => onChange(pickToolboard(rows, r.key, b, heads, wire), wire)} onAll={() => openLib(r.key)} onBus={(bus) => onChange(rows.map((x) => (x.key === r.key ? { ...x, bus } : x)), wire)} />
        ))}
      </div>

      {showLib && (
        <div className="panel blib" id="tlib">
          <div className="blibh">
            <span className="k">Toolboard library</span>
            <span className="hint">
              {library.length} toolboards · {makersOf(library).length} makers
            </span>
            {rows.length > 0 && <button className="btn sm ghost" onClick={closeLib}>Close</button>}
          </div>
          <div className="blibintro">
            {rows.length === 0 ? (
              <>
                <b>No toolboard found on CAN or USB.</b> A new toolboard has no Klipper yet, so it can’t tell us its name. Pick its maker, then the board. It gets Klipper in Board
                preparation.
              </>
            ) : pickFor ? (
              <>Which toolboard is it? Pick it so its pins are right.</>
            ) : (
              <>
                Toolboard not found, or a new one without Klipper? Click it below{fh ? <>; it goes on <b>{fh}</b></> : null}.
                {idex && fh && <> Two of the same model? Click the same board again for the other toolhead.</>}
              </>
            )}
          </div>
          <div className="ps-search libsearch">
            <span className="qwrap">
              <span className="mag">⌕</span>
              <input className="inp" value={query} placeholder="Search a toolboard or chip: EBB36, SB2209, Nitehawk, RP2040 …" spellCheck={false} autoComplete="off" aria-label="Search the toolboard library" onChange={(e) => setQuery(e.target.value)} />
            </span>
          </div>
          <Library {...props} library={library} query={query} maker={maker} forHead={pickFor ? null : fh ?? null} onMaker={(m) => (setMaker(m), setQuery(''))} onUse={use} onNotListed={() => setAsk(true)} />
        </div>
      )}

      {/* Only asked for a toolhead with no toolboard found or added; a toolhead that has one just shows it. */}
      <h3 className="ch3">{askWire ? 'How is each toolhead connected?' : 'Toolheads'}</h3>
      {askWire && <div className="hint">
        Suggested:{' '}
        {idex ? (
          <>
            <b className="acc">a toolboard on each carriage</b>, because an IDEX moves two toolheads; one CAN or USB cable each instead of two thick looms.
          </>
        ) : (
          <>
            <b className="acc">a toolboard</b>: one CAN or USB cable to the toolhead instead of a thick loom.
          </>
        )}
      </div>}
      <div className="mcuchoice heads">
        {heads.map((h) => {
          const r = onHead(rows, h);
          const w = wire[h];
          return (
            <div key={h} className={`opt${w === 'board' && !r ? ' nohead' : ' sel'}`}>
              <b>{headLabel(h, idex, true)}</b>
              <div className="hl">
                {w === 'main' ? (
                  `Hotend, fan and thermistor wired to the ${mainName}. Uses one of its drivers, no toolboard.`
                ) : r ? (
                  <>
                    <span className="hlname">{toolTitle(r)}</span> · {r.bus}
                    {r.kind === 'added' ? ' · not flashed yet, gets Klipper in Board preparation' : r.board ? ' · found by the scan' : ' · found by the scan, pick the board above'}
                  </>
                ) : (
                  <>
                    <span className="warnc">No toolboard yet:</span> set one to {idex ? h : 'Toolhead'} above, or add one from the toolboard library.
                    {h === fh && !showLib && (
                      <>
                        {' '}
                        <button className="btn sm primary" onClick={() => openLib()}>Pick the toolboard for {idex ? h : 'the toolhead'}</button>
                      </>
                    )}
                  </>
                )}
              </div>
              {!(w === 'board' && r) && (
                <div className="seg">
                  <button className={w === 'board' ? 'on' : ''} onClick={() => wiring(h, 'board')}>Toolboard</button>
                  <button className={w === 'main' ? 'on' : ''} onClick={() => wiring(h, 'main')}>Wired to the main board</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="panel drvpanel">
        <div className="dh">
          <span className="k">Stepper drivers</span>
          <span className={`pfit${fit ? '' : ' w'}`}>{fit ? 'Enough' : `Short by ${need - have}`}</span>
        </div>
        <b>
          {printerName} needs {need} · you have {have}
        </b>
        <div className="dbar">
          {Array.from({ length: n }, (_, i) => (
            <i key={i} className={i < plan.mainD ? 'f' : i < base ? 'x' : i < have ? 't' : 'm'} style={i >= need && i < have ? { opacity: 0.35 } : undefined} />
          ))}
        </div>
        <div className="dleg">
          <span>
            <i style={{ background: 'var(--accent)' }} />
            Main board {plan.mainD}
          </span>
          {plan.extraD > 0 && (
            <span>
              <i style={{ background: 'var(--info)' }} />
              Extra MCU {plan.extraD}
            </span>
          )}
          <span>
            <i style={{ background: '#a78bfa' }} />
            Toolboards {toolD}
          </span>
          {have > need && (
            <span>
              <i style={{ background: 'var(--border-2)' }} />
              dim = spare
            </span>
          )}
          {!fit && (
            <span>
              <i style={{ background: 'rgba(245,158,11,.2)', border: '1px solid var(--warn)' }} />
              missing
            </span>
          )}
        </div>
        <div className="hint dnote">
          Information only: you can continue either way
          {missing.length ? `. ${missing.join(' and ')} still need${missing.length > 1 ? '' : 's'} a toolboard` : ''}.
        </div>
      </div>

      <div className="panel drvpanel conn">
        <div className="dh">
          <span className="k">Connection</span>
          <span className="pfit">{COMMS_LABEL[props.comms]}</span>
        </div>
        <div className="ckv">
          {(usesCan || !usesUsb) && (
            <div>
              <span>CAN bus</span>
              <b className={noCan ? 'warnc' : undefined}>{noCan ? `no ${scan.canInterface} on this Pi yet` : `${scan.canInterface} · answering`}</b>
            </div>
          )}
          {usesCan && (
            <div>
              <span>Bus end</span>
              <b data-tip="The CAN cable needs a 120 Ω resistor at both ends. The adapter’s end is usually on already; the jumper on the last toolboard of the cable closes the other end.">120 Ω jumper on the last toolboard ⓘ</b>
            </div>
          )}
          {usesUsb && (
            <div>
              <span>USB toolboards</span>
              <b>plugged into the Pi, no CAN setting</b>
            </div>
          )}
        </div>
        <div className="hint dnote">{props.comms === 'mix' ? 'Mix: pick USB or CAN on each toolboard above. ' : ''}Change the mode with Communication in Main controller.</div>
      </div>
      <div className="cnote">ⓘ&nbsp; A CAN toolboard is never picked by its UUID. Add it from the toolboard library and set its toolhead; Board preparation flashes it for CAN, reads its UUID and puts it under that toolhead ([mcu toolboard_t0] / [mcu toolboard_t1]).</div>

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>← Main controller</button>
        <button className="btn primary" onClick={props.onNext}>Next: Board preparation →</button>
      </div>

      {ask && <BoardNotListed kind="toolboard" onClose={() => setAsk(false)} />}
    </div>
  );
}

function Head() {
  return (
    <>
      <div className="eyebrow">Toolboards &amp; connection · 3 of 8</div>
      <h2>Confirm your toolboards</h2>
      <p className="hint cs-lead">
        We looked for toolboards on the CAN bus and the Pi’s USB ports. Set each one to its toolhead, add a new one from the library, or wire a toolhead straight to the main board.
      </p>
    </>
  );
}

function Row({ host, address, r, heads, idex, library, onRole, onPick, onAll, onBus, comms }: ToolProps & { r: ToolRow; heads: Head[]; idex: boolean; library: LibraryBoard[]; onRole(k: string, r: ToolRole | 'remove'): void; onPick(b: LibraryBoard): void; onAll(): void; onBus(bus: 'USB' | 'CAN'): void }) {
  const b = r.board;
  const path =
    r.bus === 'CAN'
      ? r.uuid
        ? `canbus_uuid: ${r.uuid}`
        : 'canbus_uuid: filled in by Board preparation after its CAN flash'
      : (r.path ?? 'not running Klipper yet · shows up after Board preparation');
  const offWhy = b ? toolboardOffWhy(b, comms) : null;
  const canWhy = b && !canCapable(b) ? `The ${boardTitle(b).replace(/^BTT /, '')} talks USB only.` : null;
  const usbWhy = b && busOf(b) === 'CAN' ? `The ${boardTitle(b).replace(/^BTT /, '')} talks CAN only.` : null;
  const quick = r.kind === 'chip' ? library.filter((x) => (r.bus === 'CAN' ? canCapable(x) : true)).slice(0, 4) : []; // library is in TOOLBOARD_ORDER
  const roles: [ToolRole | 'remove', string][] = [...heads.map((h) => [h, headLabel(h, idex)] as [ToolRole, string]), r.kind === 'added' ? ['remove', 'Remove'] : ['ignore', 'Ignore']];
  const badge =
    r.kind === 'found' ? (
      <span className="pfit" data-tip="The board told us its name: its firmware was built with this board selected.">Exact match</span>
    ) : r.kind === 'added' ? (
      <span className="pfit i" data-tip="Picked from the toolboard library. Not seen by the scan yet: it has no Klipper until Board preparation.">Added by you</span>
    ) : b ? (
      <span className="pfit" data-tip="Picked by hand.">Picked by you</span>
    ) : (
      <span className="pfit w" data-tip="CAN only gives the board’s UUID, not its name. Pick the toolboard; nothing is locked until you do.">Pick the board</span>
    );
  const why =
    r.kind === 'found'
      ? `Named by its own firmware.${b?.accel ? ` Its ${b.accel} is offered for input shaping in Hardware.` : ''}`
      : r.kind === 'added'
        ? `Added by you from the toolboard library. It gets Klipper in Board preparation.${b?.accel ? ` ${b.accel} on board.` : ''}`
        : b
          ? 'Picked by you. Its pins and driver come from this board.'
          : `${r.app === 'Katapult' ? 'Only Katapult is on it so far; it gets Klipper in Board preparation. ' : ''}A CAN toolboard gives its UUID, not its name. Pick yours so its pins are right:`;
  const hn = r.role !== 'ignore' ? headLabel(r.role, idex) : null;
  const meta = [r.bus, b?.chip ? chipLabel(b.chip) : '', b ? `${b.drivers} driver${b.drivers === 1 ? '' : 's'}` : '', b?.accel ? `${b.accel} on board` : ''].filter(Boolean);
  return (
    <div className={`prow crow${hn ? ' main' : ''}${r.kind === 'added' ? ' added' : ''}`}>
      <div className="pth">{b ? <BoardPic host={host} address={address} b={b} /> : <span className="chipimg">{r.bus}</span>}</div>
      <div className="pmain">
        <b>{toolTitle(r)}</b>
        <div className="cmeta">
          {meta.join(' · ')}
          {hn && (
            <>
              {' '}
              · <span className="acc">{hn}</span>
            </>
          )}
        </div>
        <div className="ppath" data-tip={path}>{path}</div>
        <div className="pdesc">
          {why}
          {offWhy && <div className="warnc">{offWhy}</div>}
          {comms === 'mix' && (
            <div className="bopts" data-tip="Mix: pick how this toolboard talks to the Pi.">
              <span className="pl">Talks to the Pi over:</span>
              {(['USB', 'CAN'] as const).filter((x) => !(x === 'CAN' ? canWhy : usbWhy)).map((x) => {
                // Only what the toolboard can do is shown: a USB-only board has no CAN button (and the other way round).
                const tip = x === 'CAN' ? usbWhy : canWhy;
                return (
                  <button key={x} className={`sz${r.bus === x ? ' on' : ''}`} data-tip={tip ?? undefined} onClick={() => onBus(x)}>
                    {x}
                  </button>
                );
              })}
            </div>
          )}
          {r.kind === 'chip' && (
            <div className="bopts">
              <span className="pl">{b ? 'Change:' : 'Which toolboard?'}</span>
              {quick.map((x) => (
                <button key={x.id} className={`sz${b?.id === x.id ? ' on' : ''}`} onClick={() => onPick(x)}>
                  {boardTitle(x)}
                </button>
              ))}
              <button className="sz more" onClick={onAll}>All toolboards →</button>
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

function Library(props: ToolProps & { library: LibraryBoard[]; query: string; maker: string | null; forHead: Head | null; onMaker(m: string | null): void; onUse(b: LibraryBoard): void; onNotListed(): void }) {
  const { library, query, maker, rows } = props;
  const q = query.trim();
  const list = q ? searchBoards(library, q) : maker ? library.filter((b) => b.maker === maker) : null;
  if (!list)
    return (
      <div className="ps-tiles btiles">
        {makersOf(library).map((m) => (
          <button key={m.name} className="ps-tile" onClick={() => props.onMaker(m.name)}>
            <span className="logo">{makerLogo(m.name) ? <img src={makerLogo(m.name)} alt={m.name} /> : <span className="wordmark">{m.name}</span>}</span>
            <b>{m.name}</b>
            <span className="hint">
              {m.count} toolboard{m.count === 1 ? '' : 's'}
            </span>
          </button>
        ))}
        <div className="ps-tile own bown">
          <b>My toolboard isn’t listed</b>
          <span className="hint">Send us its details and we’ll add it to the library.</span>
          <button className="btn sm" onClick={props.onNotListed}>Help us add it →</button>
        </div>
      </div>
    );
  return (
    <div className="ps-list blist">
      {!q && maker && (
        <div className="ps-brandbar">
          {makerLogo(maker) && (
            <span className="blogo">
              <img src={makerLogo(maker)} alt="" />
            </span>
          )}
          <b>{maker}</b>
          <span className="hint">
            {list.length} {list.length === 1 ? 'toolboard' : 'toolboards'}
          </span>
          <button className="btn sm" onClick={() => props.onMaker(null)}>← All makers</button>
        </div>
      )}
      {list.map((b) => {
        // A model can sit on two toolheads (IDEX with two EBB36s): only blocked when no toolhead is free and it's already in use.
        const inUse = !props.forHead && rows.some((r) => r.board?.id === b.id);
        const bus = busOf(b);
        // Hardware decides: a toolboard that can't talk in this comms mode is greyed with the reason, never hidden.
        const off = toolboardOffWhy(b, props.comms);
        const no = inUse || !!off;
        return (
          <div key={b.id} className={`prow brow${inUse ? ' on' : ''}${off ? ' off' : ''}`} role="button" tabIndex={0} data-tip={off ?? undefined} onClick={() => !no && props.onUse(b)} onKeyDown={(e) => e.key === 'Enter' && !no && props.onUse(b)}>
            <div className="pth">
              <BoardPic host={props.host} address={props.address} b={b} />
            </div>
            <div className="pmain">
              <b>{boardTitle(b)}</b>
              <span className="mono">
                {[chipLabel(b.chip), `${b.drivers} driver${b.drivers === 1 ? '' : 's'}`, b.accel ? `${b.accel} on board` : ''].filter(Boolean).join(' · ')}
              </span>
              <span className="pdesc">{boardLine(b)}</span>
              <BoardInfo host={props.host} address={props.address} b={b} />
            </div>
            <div className="pbadges">
              <span className={`pfit${bus === 'USB' ? ' i' : ''}`} data-tip={bus === 'USB' ? 'Plugs into a USB port of the Pi; no CAN needed.' : 'Runs on the CAN bus set up in step 2, or on USB.'}>
                {bus}
              </span>
            </div>
            <button className={`btn sm${no ? '' : ' primary'}`} disabled={no} data-tip={off ?? undefined} onClick={(e) => (e.stopPropagation(), props.onUse(b))}>
              {inUse ? '✓ In use' : off ? (props.comms === 'can' ? 'USB only' : 'CAN only') : props.forHead ? `Use for ${props.forHead}` : 'Use this board'}
            </button>
          </div>
        );
      })}
      {!list.length && (
        <p className="hint ps-none">
          No toolboard called “{query}” in the library yet. Use <b>My toolboard isn’t listed</b>.
        </p>
      )}
    </div>
  );
}

/** Setup progress side panel: the toolboards on this Pi (found on CAN/USB), then the ones you added. */
export function SideTools({ host, address, rows }: { host: Host; address: string; rows: ToolRow[] }) {
  const found = rows.filter((r) => r.kind !== 'added');
  const added = rows.filter((r) => r.kind === 'added');
  const item = (r: ToolRow, line: string) => (
    <div className="found" key={r.key}>
      {r.board ? (
        <span className="fpic">
          <BoardPic host={host} address={address} b={r.board} />
        </span>
      ) : (
        <span className="chipimg sm">{r.bus}</span>
      )}
      <div>
        <b>{r.board ? boardTitle(r.board).replace(/^BTT /, '') : `Toolboard on ${r.bus}`}</b>
        <span>{line}</span>
      </div>
    </div>
  );
  return (
    <>
      <div className="spsub">Toolboards on this Pi</div>
      {found.length ? (
        found.map((r) => item(r, `${r.bus}${r.board ? ` · ${r.board.drivers} driver` : ' · board not picked yet'}${r.role !== 'ignore' ? ` · ${r.role}` : ''}`))
      ) : (
        <div className="found">
          <span className="chipimg sm none">–</span>
          <div>
            <b>No toolboard found</b>
            <span>new toolboards show up after Board preparation</span>
          </div>
        </div>
      )}
      {added.length > 0 && (
        <>
          <div className="spsub plain">Added by you</div>
          {added.map((r) => item(r, `${r.bus} · ${r.board?.drivers} driver · flashed in Board preparation`))}
        </>
      )}
    </>
  );
}
