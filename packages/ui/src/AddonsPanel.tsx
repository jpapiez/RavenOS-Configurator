// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useState, type ReactNode } from 'react';
import { Help } from './Help';
import {
  addRow,
  cameraScreen,
  githubName,
  linkedAddons,
  shortVersion,
  mmuKinds,
  mmuKind,
  MAX_ROW_UNITS,
  mmuRows,
  removeRow,
  rowName,
  rowTools,
  setRow,
  setRowUnits,
  type AddonState,
  type AutotuneDb,
  macroLabel,
  macroSets,
  type MacroSet,
  type MmuRow,
  type MmuType,
  type WillInstall,
} from '@r3dtech/core';
import type { GithubAddonInfo, Host } from './host';
import { MainsailCard } from './MainsailCard';
import { OwnMacrosRow } from './OwnMacros';
import { FlashRows, useFlasher, type FlashProps } from './PrepStep';
import { stepOf } from './steps';
import { Select } from './Select';

/**
 * Hardware & add-ons, the part after the hardware cards (mock-up `#config?addon2…7`): Filament changers (MMU), Camera & screen,
 * Anything else (your own macros, something not in the lists) and "Will also install on the Pi".
 */
export interface AddonsProps {
  host: Host;
  state: AddonState;
  onState(s: AddonState): void;
  /** Toolhead names: ['T0'] or ['T0', 'T1'] (IDEX: a unit picks the toolhead it feeds). */
  heads: string[];
  /** What the Pi runs (Moonraker's update manager), for Camera & screen; null while read. */
  components: string[] | null;
  plugins: WillInstall[];
  /** The "Firmware for this add-on" box under a unit with its own boards (ViViD). */
  flashBox?(unit: number): ReactNode;
  /** TMC Autotune's motor list on the Pi: own macro files must not redefine its motors. */
  autotune?: AutotuneDb | null;
  /** The printer's address (Mainsail UI restore reads its macros for the "not on this printer" list). */
  address?: string;
}

const G = 'var(--accent)';
const M = '#4b5563';
function Ico({ kind }: { kind: 'mmu' | 'box' }) {
  return kind === 'mmu' ? (
    <svg viewBox="0 0 104 70">
      <rect x="10" y="22" width="84" height="34" rx="5" fill="#1f2430" stroke={M} strokeWidth="2" />
      {['#ef4444', '#e5e7eb', '#38bdf8', G].map((c, i) => (
        <circle key={c} cx={25 + i * 18} cy="39" r="7" fill="none" stroke={c} strokeWidth="3" />
      ))}
    </svg>
  ) : (
    <svg viewBox="0 0 104 70">
      <rect x="18" y="12" width="68" height="48" rx="5" fill="#1f2430" stroke={M} strokeWidth="2" />
      <path d="M30 46h44M30 36h30" stroke={M} strokeWidth="2" />
      <circle cx="70" cy="28" r="6" fill="none" stroke={G} strokeWidth="2" />
    </svg>
  );
}

/** A unit's photo from our library; the drawn unit while there is none. */
function UnitPic({ host, id }: { host: Host; id: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    void host.pi.unitImage(id).then((u) => live && setSrc(u), () => undefined);
    return () => {
      live = false;
    };
  }, [host, id]);
  return src ? <img src={src} alt="" /> : <Ico kind="mmu" />;
}

/** Labelled drop-down, as the mock-up's strip(). */
function Pick(props: { label: string; value: string | null; options: [string, string][]; onPick(v: string): void; wide?: boolean }) {
  return (
    <label className={props.wide ? 'fld w' : 'fld'}>
      <span className="fl">{props.label}</span>
      <span className="fsel">
        <Select value={props.value ?? ''} onChange={(e) => e.target.value && props.onPick(e.target.value)}>
          {props.value === null && (
            <option value="" disabled>
              Pick…
            </option>
          )}
          {props.options.map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </Select>
      </span>
    </label>
  );
}

const YOU = <span className="pfit i">Picked by you</span>;
const DEF = (
  <span className="pfit" data-tip="The default. Change it if you want it different.">
    Printer default
  </span>
);

/** Board of a unit for its row's "Boards:" line (from Board preparation's list), flashed or not. */
export interface UnitBoard {
  name: string;
  done: boolean;
}

/**
 * Inner step 6 · Accessories (Q516, mock-up `mockups/accessories.html#accessories`): one group per accessory category
 * our library has parts for (Q531: none = hidden). AMS / MMU: one row per kind with a Units counter (Q536); an MMU and
 * its buffer are one set (Q534), shown in one picture.
 */
export function AccessoriesPanel(props: Omit<AddonsProps, 'components' | 'plugins' | 'autotune' | 'address'> & { unitBoards?(unit: number): UnitBoard[] }) {
  const { state: s, onState, heads } = props;
  const idex = heads.length > 1;
  const rows = mmuRows(s.mmus);
  if (!mmuKinds().length) return null;
  // Every MMU in our library is listed (user 2026-12-18): its rows, or one row at Units 0 (= not used).
  const shown: MmuRow[] = mmuKinds().flatMap((k) => {
    const own = rows.filter((r) => r.type === k.id);
    return own.length ? own : [{ type: k.id, feed: 0, first: -1, count: 0 }];
  });
  const setUnits = (r: MmuRow, n: number) => {
    if (r.count === 0) {
      if (n < 1) return;
      const added = addRow(s, r.type, heads.length);
      const first = added.mmus.length - 1;
      const pick = s.macroPick?.[r.type];
      onState(setRowUnits(pick ? setRow(added, first, { macros: pick }) : added, first, n));
    } else onState(n < 1 ? removeRow(s, r.first) : setRowUnits(s, r.first, n));
  };

  const rowView = (r: MmuRow) => {
    const k = mmuKind(r.type);
    if (!k) return null;
    const used = r.count > 0;
    const t = used ? rowTools(s.mmus, r) : { first: 0, last: 0, slots: 0 };
    const per = used ? s.mmus[r.first]!.slots : k.slots[0]!;
    const head = heads[r.feed] ?? 'T0';
    const sets = macroSets(k);
    const units = Array.from({ length: r.count }, (_, i) => r.first + i);
    const boards = units.flatMap((u) => (props.unitBoards?.(u) ?? []).map((b) => ({ ...b, name: r.count > 1 || r.first > 0 ? `${b.name} ${u + 1}` : b.name })));
    const allDone = boards.length > 0 && boards.every((b) => b.done);
    return (
      <div className="mmuunit" key={`${r.type}-${r.feed}-${r.first}`}>
        <div className={`prow panel crow arow mmu${used ? ' main' : ''}`}>
          <div className="pth set">
            <UnitPic host={props.host} id={k.id} />
          </div>
          <div className="pinfo">
            <b>{used ? rowName(s.mmus, r) : k.name}</b>
            <div className="pmeta">
              {used ? (
                <>
                  {r.count} unit{r.count === 1 ? '' : 's'} × {per} slots{r.count > 1 ? ` = ${t.slots} slots` : ''} · {r.count > 1 ? 'each with its buffer' : 'with its buffer'} · feeds {head}
                  {idex ? (r.feed === 0 ? ' (left)' : ' (right)') : ''} · tools T{t.first}–T{t.last}
                </>
              ) : (
                `${per} slots per unit · each unit with its buffer`
              )}
            </div>
            <div className="pdesc">
              Slot → tool map is a variable: change it any time (Mainsail, MMU panel). Installs the maker’s plugin ({k.addon.name}){sets.length > 1 ? '; macros: ours or the maker’s, your pick.' : ' and config as they ship.'}
              <Help id="addon.unit" />
            </div>
            <label className="fld n">
              <span className="fl">
                Units <Help id="addon.units" />
              </span>
              <span className="fsel">
                <Select value={String(r.count)} onChange={(e) => setUnits(r, Number(e.target.value))}>
                  {Array.from({ length: MAX_ROW_UNITS + 1 }, (_, i) => (
                    <option key={i} value={String(i)}>
                      {i}
                    </option>
                  ))}
                </Select>
              </span>
            </label>
            {used && idex && (
              <Pick
                label="Feeds"
                value={String(r.feed)}
                options={heads.map((h, i) => [String(i), `${h} · ${i ? 'right' : 'left'}`])}
                onPick={(v) => onState(setRow(s, r.first, { feed: Number(v) }))}
              />
            )}
            {sets.length > 1 && (
              <label className="fld w">
                <span className="fl">
                  Macros <Help id="addon.macros" />
                </span>
                <span className="fsel">
                  <Select
                    value={(used ? s.mmus[r.first]!.macros : undefined) ?? s.macroPick?.[r.type] ?? 'maker'}
                    onChange={(e) => {
                      const m = e.target.value as MacroSet;
                      const kept = { ...s, macroPick: { ...s.macroPick, [r.type]: m } };
                      onState(used ? setRow(kept, r.first, { macros: m }) : kept);
                    }}
                  >
                    {sets.map((m) => (
                      <option key={m} value={m}>
                        {macroLabel(k, m)}
                      </option>
                    ))}
                  </Select>
                </span>
              </label>
            )}
            {boards.length > 0 && (
              <div className="flashline">
                {boards.length === 1 ? 'Board' : 'Boards'}: {boards.map((b) => b.name).join(', ')} ·{' '}
                {allDone ? <span className="pfit">Flashed</span> : <span className="pfit w">Not flashed yet · flash below</span>}
              </div>
            )}
          </div>
          <div className="pbadges">{used ? YOU : null}</div>
        </div>
        {!allDone && k.boards.length > 0 && units.map((u) => <div key={u}>{props.flashBox?.(u)}</div>)}
      </div>
    );
  };

  const total = s.mmus.length;
  return (
    <details className="agroup" open>
      <summary className="ch3">
        AMS / MMU <span className="cnt">{total ? `${total} unit${total === 1 ? '' : 's'}` : 'none yet'}</span>
      </summary>
      <div className="crows">
        {shown.map(rowView)}
      </div>
    </details>
  );
}

/**
 * The other two agreed groups (Q530: AMS / MMU · Filament buffers · Thermistor boards), always shown (user
 * 2026-12-18); empty while our library has no part for them. Their rows come with the first profiled part.
 */
export function EmptyGroup({ name }: { name: string }) {
  return (
    <details className="agroup">
      <summary className="ch3">
        {name} <span className="cnt">none in our library yet</span>
      </summary>
      <div className="crows" />
    </details>
  );
}

/**
 * Q596 · An add-on by its GitHub link: Check reads the repo and shows what it brings into Klipper, Add puts it on the list,
 * the save installs it. Whatever its maker's page says about settings goes under Own config lines.
 */
function GithubAddons({ host, state: s, onState }: { host: Host; state: AddonState; onState(a: AddonState): void }) {
  const [url, setUrl] = useState('');
  const [check, setCheck] = useState<'busy' | { found: GithubAddonInfo } | { error: string } | null>(null);
  const gh = githubName(url);
  const has = !!gh && s.github.some((g) => githubName(g)?.toLowerCase() === gh.toLowerCase());
  const run = () => {
    if (!gh || has) return;
    setCheck('busy');
    host.pi.checkGithubAddon(`https://github.com/${gh}`).then(
      (found) => setCheck({ found }),
      (e: unknown) => setCheck({ error: e instanceof Error ? e.message : String(e) }),
    );
  };
  const found = check && typeof check === 'object' && 'found' in check ? check.found : null;
  return (
    <div className="ghadd">
      <label className="fld" style={{ width: '100%' }}>
        <span className="fl">GitHub link</span>
        <span className="fsel">
          <input
            value={url}
            placeholder="https://github.com/owner/repo"
            disabled={check === 'busy'}
            onChange={(e) => {
              setUrl(e.target.value);
              setCheck(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && run()}
          />
          <button className="btn sm" disabled={!gh || has || check === 'busy'} data-tip={!url ? 'Paste a GitHub link first' : !gh ? 'Not a GitHub repository link' : has ? 'Already on the list' : undefined} onClick={run}>
            {check === 'busy' ? 'Checking…' : 'Check'}
          </button>
        </span>
      </label>
      {check && typeof check === 'object' && 'error' in check && (
        <div className="serr" style={{ marginTop: '.5rem' }}>✕ {check.error}</div>
      )}
      {found && (
        <div className="panel ghbox">
          <b>{found.title}</b> <span className="ctag">Community · not checked by us</span>
          {found.description && <div className="pdesc">{found.description}</div>}
          <div className="pmeta">
            Klipper modules: {found.modules.join(', ')} · Licence: {found.licence}
          </div>
          {found.python && <div className="pmeta">Needs its own Python packages; they go into Klipper&rsquo;s Python on the Pi.</div>}
          {found.ownScript && <div className="pmeta">It has its own install script ({found.ownScript}). The app doesn&rsquo;t run it: it installs the Klipper modules only.</div>}
          <div className="awarn" style={{ margin: '.5rem 0' }}>
            ⚠ It runs inside Klipper on your printer, so add it only if you trust its maker. {' '}
            Its settings go under Own config lines, as its page says.
          </div>
          <button
            className="btn sm"
            onClick={() => {
              onState({ ...s, github: [...s.github, found.url] });
              setUrl('');
              setCheck(null);
            }}
          >
            Add
          </button>{' '}
          <button className="lnk" onClick={() => setCheck(null)}>
            Cancel
          </button>
        </div>
      )}
      {linkedAddons(s).length > 0 && (
        <div className="mfiles">
          {linkedAddons(s).map((g) => (
            <span key={g}>
              {githubName(g)}{' '}
              <button className="lnk" aria-label={`Remove ${g}`} data-tip="Take it off: the next save removes it from the printer." onClick={() => onState({ ...s, github: s.github.filter((x) => x !== g) })}>
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Inner step 7 · Extras & settings (Q529 = 1, mock-up `#extras`): everything that isn't add-on hardware: camera &
 * screen, your own files (macros, Mainsail settings), anything else, and what will also be installed on the Pi.
 */
export function ExtrasPanel(props: AddonsProps) {
  const { state: s, onState } = props;
  const [extra, setExtra] = useState<'part' | 'github' | 'lines' | null>(s.configLines ? 'lines' : linkedAddons(s).length ? 'github' : null);
  const cs = props.components ? cameraScreen(props.components) : null;
  return (
    <>
      <h3 className="ch3">Camera &amp; screen</h3>
      <div className="crows">
        <div className="prow panel crow arow">
          <div className="pth">
            <Ico kind="box" />
          </div>
          <div className="pinfo">
            <b>Camera &amp; screen</b>
            <div className="pmeta">{cs ? `Camera: ${cs.camera} · Screen: ${cs.screen}` : 'Reading what the Pi runs…'}</div>
            <div className="pdesc">
              Picked in step {stepOf('screen').n}. The screen (KlipperScreen) is built into the image you wrote, like the host MCU; the camera is installed at first boot. Change them in step {stepOf('screen').n} or later in
              Mainsail.
            </div>
          </div>
          <div className="pbadges">
            <span className="ctag">From the Screen step</span>
          </div>
        </div>
      </div>

      <h3 className="ch3">Your own files</h3>
      <div className="crows">
        <OwnMacrosRow state={s} onState={onState} autotune={props.autotune} icon={<Ico kind="box" />} />

        <MainsailCard host={props.host} address={props.address} state={s} onState={onState} icon={<Ico kind="box" />} />
      </div>

      <h3 className="ch3">Anything else</h3>
      <div className="crows">

        <div className="prow panel own arow">
          <div className="pth">
            <Ico kind="box" />
          </div>
          <div className="pinfo">
            <b>Something not in the lists?</b>
            <div className="pdesc">A part the library doesn&rsquo;t have yet, or a Klipper extra the catalogue doesn&rsquo;t list.</div>
            <div className="bopts msel">
              <span className="pl">Add:</span>
              <button
                className={`sz${extra === 'part' ? ' on' : ''}`}
                data-tip="Motor, driver, hotend, sensor… with its values (e.g. current, thermistor, pins). Saved as an override in your config, and offered to the library with 'Share it'."
                onClick={() => setExtra(extra === 'part' ? null : 'part')}
              >
                A part by hand
              </button>
              <button
                className={`sz${extra === 'github' ? ' on' : ''}`}
                data-tip="Paste a GitHub link, e.g. Klipper LED Effects. The app shows what it brings before you add it; the save installs it and Mainsail updates it."
                onClick={() => setExtra(extra === 'github' ? null : 'github')}
              >
                An add-on from GitHub
              </button>
              <button
                className={`sz${extra === 'lines' ? ' on' : ''}`}
                data-tip="Free text for printer.cfg: written to a separate include file, so updates never overwrite it."
                onClick={() => setExtra(extra === 'lines' ? null : 'lines')}
              >
                Own config lines
              </button>
            </div>
            {extra === 'part' && (
              <div className="hint" style={{ marginTop: '.5rem' }}>
                The part form comes with the Summary step. Until then, add the part&rsquo;s config under <b>Own config lines</b>; it is kept as it is.
              </div>
            )}
            {extra === 'github' && <GithubAddons host={props.host} state={s} onState={onState} />}
            {extra === 'lines' && (
              <label className="fld" style={{ width: '100%' }}>
                <span className="fl">Own config lines · written to r3dtech-own.cfg, included from printer.cfg, never overwritten</span>
                <textarea spellCheck={false} value={s.configLines} placeholder={'[gcode_macro MY_MACRO]\ngcode:\n  M117 Hello'} onChange={(e) => onState({ ...s, configLines: e.target.value })} />
              </label>
            )}
          </div>
        </div>
      </div>

      <div className="panel drvpanel">
        <div className="dh">
          <span className="k">Will also install on the Pi</span>
          <span className="pfit">after the Summary</span>
        </div>
        {props.plugins.length ? (
          <div className="plist">
            {props.plugins.map((p) => (
              <div key={p.repo}>
                <b>
                  {p.name}
                  {p.beta && (
                    <span className="pinb at" style={{ marginLeft: '.4rem' }} data-tip="Its makers call it beta: it works, but may still change.">
                      BETA
                    </span>
                  )}
                  {p.beta && <Help id="addon.beta" />}
                </b>
                <span>{p.repo}</span>
                <span className="pw">{p.community ? 'Community · not checked by us' : `for: ${p.forWhat}`}</span>
                <span className="pfit" data-tip="Registers itself with Moonraker's update manager, so Updates check and Mainsail's update page see it.">
                  updates ✓
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="hint" style={{ marginTop: '.4rem' }}>
            Nothing extra for this hardware.
          </div>
        )}
        <div className="hint" style={{ marginTop: '.4rem' }}>
          Installed when you save. Add or remove add-ons here any time, then save again.
        </div>
      </div>
    </>
  );
}

/**
 * "Firmware for this add-on" (decision 27): the add-on's boards with the same rows, method and check as Board preparation,
 * and Flash both. Next stays possible (flash later).
 */
export function AddonFlash(props: FlashProps) {
  const f = useFlasher(props);
  const n = props.boards.length;
  const all = f.all;
  const busy = props.boards.some((b) => ['flash', 'wait'].includes(f.st(b).st));
  const pi = shortVersion(props.versions?.pi);
  return (
    <div className="aflash">
      <div className="afh">
        <span className="k">Firmware for this add-on</span>
        <span className="hint">
          {all
            ? `✓ ${n === 2 ? 'Both' : 'All'} of its boards ${f.flashed ? 'flashed & checked' : 'up to date'}`
            : `${n === 1 ? 'Its board needs' : n === 2 ? 'Its two boards need' : 'Its boards need'} the Pi’s Klipper${pi ? ` ${pi}` : ''}. Flashed here, nothing sends you back.`}
        </span>
        {!all && (
          <button className="btn sm primary" disabled={busy || f.running || !f.todo.length} onClick={() => void f.flashAll()} data-tip={f.todo.length ? undefined : 'Nothing the app can flash right now (hover a board’s methods for why)'}>
            {f.done ? 'Flash the rest' : n === 2 ? 'Flash both' : 'Flash all'}
          </button>
        )}
      </div>
      {props.versions && props.caps ? (
        <FlashRows props={props} f={f} />
      ) : (
        <div className="cfg-wait">
          <span className="spinner" /> Reading Klipper versions from the Pi…
        </div>
      )}
    </div>
  );
}
