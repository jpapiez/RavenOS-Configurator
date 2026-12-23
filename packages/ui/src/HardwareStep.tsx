// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useState } from 'react';
import { applyPerformance, motorTuning, probeAddon, zSwitchAt, type AutotuneDb, type Motor, type MotionBoard, type ZDrive } from '@r3dtech/core';
import { MotorsPanel, type SocketMap } from './MotorsPanel';
import { boardOf, needsBoard, FAN_CHOICE_PREFIX, FAN_HELP_LIBRARY, FAN_HELP_PLAIN, FAN_HINT, cpapNotice, cpapPinFrom, withFourPin, type FanField, FILAMENT_SENSORS, ORBITER_ON_TOOLHEAD, partsOf, SENSORLESS_TUNE, sensorlessWhy, withSensorless, sensorWired, setHeadField, setPrinterField, type HeadField, type HwBoard, type HwPart, type HwLists, type HwOption, type HwRef, type HwState, type PrinterField } from '@r3dtech/core';
import { Help } from './Help';
import { Select } from './Select';

/**
 * Step 7 · inner step 5 · Hardware (mock-up `mockups/app.html#config?addon`, DESIGN §2 step 7 "Inner step 5").
 * Same selection as RatOS users know: cards, fields, order and options: "Toolhead T0 Hardware" (T1 below), Electronics, Motion.
 * Every list is worked out for your boards (hw-lists.ts). No board tags: with two boards the board is a
 * two-button strip next to the field. Filament sensors list every sensor, like the hotends; one without pins says what's missing.
 * Our part (filament changers, camera & screen, own macros …) is inner step 6 Accessories + 7 Extras & settings (AccessoriesStep.tsx; Q516/Q529).
 */
export interface HwProps {
  state: HwState | null;
  lists: HwLists | 'loading' | { error: string } | null;
  printerName: string;
  /** Main board name, for the board strip. */
  mainBoard: string;
  idex: boolean;
  /** Toolboard name per toolhead (null = wired to the main board). */
  toolboards: (string | null)[];
  /** A Beacon showed up on the Pi's USB. */
  beaconFound: boolean;
  /** 4-pin fan ports: the main board's, and each toolhead's toolboard (null = none). */
  fanPorts: { main: number; toolboards: (number | null)[] };
  onState(s: HwState): void;
  /** Motors & drivers (null while the rails/slots are read). */
  motors: Motor[] | null;
  /** Boards with motor slots: [0] main board, then extra main boards. */
  motionBoards: MotionBoard[];
  onMotors(m: Motor[]): void;
  /** The socket map the motors use, and the switches to another (Motors & drivers). */
  socketMap?: SocketMap | null;
  /** The printer can home Z on a switch (its defaults have the build guide's Z switch values). */
  zSwitch?: boolean;
  /** The printer's Z-drive options for this build (none = it has no choice). */
  zDrives?: ZDrive[];
  /** TMC Autotune's motor list (design-motor-tuning): null = couldn't be read, 'loading' = reading. */
  autotune: AutotuneDb | null | 'loading';
  autotuneFrom?: 'printer' | 'github' | 'copy';
  onBack(): void;
  onNext(): void;
}


/** Field names as RatOS shows them, for the "fitted to your boards" line. */
const LABEL: Record<string, string> = {
  hotend: 'Hotend',
  thermistor: 'Hotend Thermistor',
  extruder: 'Extruder',
  probe: 'Probe',
  filamentSensor: 'Filament Sensor',
  xEndstop: 'X Endstop',
  yEndstop: 'Y Endstop',
  partFan: 'Part cooling fan',
  hotendFan: 'Hotend fan',
  xAccelerometer: 'X axis accelerometer',
  yAccelerometer: 'Y axis accelerometer',
  controllerFan: 'MCU Cooling Fan',
  chamberLighting: 'Chamber Lighting',
  chamberAirFilter: 'Chamber Air Filter',
  toolheadAlignmentSystem: 'Toolhead Alignment System',
};

/** The two boards a toolhead's parts can sit on (only when it has a toolboard). */
interface Boards {
  /** Shown on the buttons: the main board's name (e.g. Octopus) and "Toolhead T0" / "Toolhead T1" for the toolboard. */
  label: Record<HwBoard, string>;
  /** The board's own name, in the tooltip. */
  name: Record<HwBoard, string>;
}

/**
 * A labelled drop-down: one entry per part (no board tags). When the toolhead has two boards and the part can sit on
 * a board, the board is picked next to the label, the same two-button strip as T0 / T1; a board without the pins is greyed with the reason.
 */
function Dd(props: { label: string; help?: string; helpId?: string; hint?: string; options: HwOption[]; value?: string; none?: string; boards?: Boards | null; tags?: Boards; prefer?(id: string): HwBoard | null; onPick(o: HwOption | null): void }) {
  const { options, value, none, boards, tags } = props;
  const cur = options.find((o) => o.key === value) ?? (value ? options.find((o) => o.unwired && o.id === value.split('@')[0]) : undefined) ?? null;
  const parts = partsOf(options);
  const part = cur ? parts.find((p) => p.title === cur.title) : undefined;
  const at = cur ? boardOf(cur) : null;
  const onBoard = (p: HwPart, b: HwBoard | null) => p.variants.find((o) => boardOf(o) === b);
  const showBoards = !!boards && !!part && (part.variants.some((o) => boardOf(o) !== null) || !!cur?.unwired);
  // Where it goes, as RatOS: the board the chosen option is wired to, as a tag inside the field (user, 2026-12-05).
  const tag = tags && at && !cur?.unwired ? tags.label[at] : null;
  return (
    <div className="fld">
      <span className="fl">
        <span>
          {props.label}
          {props.help && <span data-tip={props.help}> ⓘ</span>}
          {props.helpId && <Help id={props.helpId} />}
        </span>
        {showBoards && (
          <span className="seg bsw">
            {(['controlboard', 'toolboard'] as const).map((b) => {
              const v = onBoard(part!, b);
              return (
                <button
                  key={b}
                  type="button"
                  className={at === b ? 'on' : ''}
                  disabled={!v}
                  data-tip={v ? `${boards!.label[b]} · ${boards!.name[b]}` : `${boards!.label[b]} · the ${boards!.name[b]} has no pins for this in its board data`}
                  onClick={() => v && props.onPick(v)}
                >
                  {boards!.label[b]}
                </button>
              );
            })}
          </span>
        )}
      </span>
      <span className={`fsel${tag ? ' hb' : ''}`}>
        <Select
          value={part ? part.title : ''}
          onChange={(e) => {
            const p = parts.find((x) => x.title === e.target.value);
            const pref = p && props.prefer ? props.prefer(p.variants[0]!.id) : null;
            props.onPick(p ? ((pref ? onBoard(p, pref) : undefined) ?? onBoard(p, at) ?? p.variants.find((o) => !o.unwired) ?? p.variants[0]!) : null);
          }}
        >
          {none !== undefined ? <option value="">{none}</option> : !cur && <option value="" disabled>Pick…</option>}
          {parts.map((p) => {
            const why = p.variants.every((o) => o.why) ? p.variants[0]!.why : undefined;
            return (
              <option key={p.title} value={p.title} disabled={!!why}>
                {p.title}
                {why ? ` · ${why}` : ''}
              </option>
            );
          })}
        </Select>
        {tag && (
          <span className={`pinb ${at === 'toolboard' ? 't' : 'm'}`} data-tip={`Wired to ${tags!.name[at!]}`}>
            {tag}
          </span>
        )}
      </span>
      {props.hint && <span className="fhint">{props.hint}</span>}
    </div>
  );
}

/** The fan help, plus why "Digital PWM on 4-pin port" is greyed when it is. */
const fanHelp = (L: HwOption[]) => {
  const gap = L.find((o) => o.why && o.whyLong);
  const base = L.some((o) => o.id.startsWith(FAN_CHOICE_PREFIX)) ? `${FAN_HELP_PLAIN}\n\n${FAN_HELP_LIBRARY}` : FAN_HELP_PLAIN;
  return gap ? `${base}\n\n${gap.title}: ${gap.whyLong}` : base;
};

const keyOfRef = (r: HwRef | null) => (r ? `${r.id}@${r.connectedTo}` : undefined);
const refOf = (o: HwOption | null): HwRef | null => (o ? { id: o.id, connectedTo: o.connectedTo ?? 'controlboard' } : null);

export function HardwareStep(props: HwProps) {
  const { state: s, lists, idex } = props;
  // ?adv=1 opens Motion → Advanced (screenshots / reviews).
  const [adv, setAdv] = useState(() => new URLSearchParams(window.location.search).get('adv') === '1');
  if (!s || lists === null || lists === 'loading')
    return (
      <div className="cs">
        <Head />
        <div className="cfg-wait">
          <span className="spinner" /> Reading the hardware lists for your boards from the Pi…
        </div>
      </div>
    );
  if ('error' in lists)
    return (
      <div className="cs">
        <Head />
        <div className="warnbox">Couldn’t read the hardware lists: {lists.error}</div>
      </div>
    );
  const L = lists;
  const head = (i: number, f: HeadField, v: unknown) => props.onState(setHeadField(s, i, f, v, L));
  const pr = (f: PrinterField, v: unknown) => props.onState(setPrinterField(s, f, v));
  const fitted = (prefix: string) =>
    s.moved
      .filter((m) => (prefix ? m.startsWith(prefix) : !m.includes('.')))
      .map((m) => LABEL[m.split('.').pop()!] ?? m)
      .join(', ');

  const card = (i: number) => {
    const h = s.heads[i]!;
    const hl = L.heads[i];
    const T = `T${i}`;
    const tb = props.toolboards[i];
    // No MCU wording here (flashing is done by now): the main board by its name, the toolboard as "Toolhead T0 / T1".
    const boards: Boards | null = tb
      ? { label: { controlboard: props.mainBoard.split(' ')[0]!, toolboard: `Toolhead ${T}` }, name: { controlboard: props.mainBoard, toolboard: tb } }
      : null;
    const tags: Boards = {
      label: { controlboard: props.mainBoard.split(' ')[0]!, toolboard: `Toolhead ${T}` },
      name: { controlboard: props.mainBoard, toolboard: tb ?? 'the toolboard' },
    };
    const fs = h.filamentSensor;
    const fsInfo = fs && !sensorWired(fs, hl?.filamentSensor ?? []) ? FILAMENT_SENSORS.find((c) => c.id === fs.id) : undefined;
    const hot = L.hotends.find((o) => o.id === h.hotend);
    const tbPorts = props.fanPorts.toolboards[i];
    const ports = { main: { name: props.mainBoard, count: props.fanPorts.main }, toolboard: tb ? { name: tb, count: tbPorts ?? 0 } : null };
    const use = { controllerFan: s.controllerFan, hotendFans: s.heads.filter((_, j) => j !== i).map((x) => x.hotendFan) };
    const fans = (f: FanField, list: HwOption[]) => withFourPin(list, f, ports, use);
    const whyX = sensorlessWhy('x', idex, props.motors, props.motionBoards);
    const whyY = sensorlessWhy('y', idex, props.motors, props.motionBoards);
    const partFans = fans('partFan', hl?.partFan ?? []);
    // Q619: CPAP BLOWER picked → say at once which pin it gets
    const blower = h.partFan?.startsWith(FAN_CHOICE_PREFIX) ? partFans.find((o) => o.id === h.partFan) : undefined;
    const cpap = blower ? cpapNotice(i, cpapPinFrom(blower.ports, s.heads, i)) : null;
    const hotFans = fans('hotendFan', hl?.hotendFan ?? []);
    const fit = fitted(`${T}.`);
    // Accelerometers come without a board; "controlboard" / "toolboard" say it themselves (for the tag).
    const accOpts = (L: HwOption[]) => L.map((o) => (o.id === 'controlboard' || o.id === 'toolboard' ? { ...o, connectedTo: o.id } : o));
    const accelNone = (v: string | null) => (v === null || v === 'none' ? 'none' : v);
    return (
      <div className="panel rcard" key={T}>
        <div className="rch">
          <b>Toolhead {T} Hardware</b>
          <span>Configure the hardware installed on the {idex ? (i ? 'right toolhead' : 'left toolhead') : 'toolhead'}</span>
        </div>
        <div className="rcs">
          <Dd label="Hotend" options={L.hotends} value={h.hotend} onPick={(o) => head(i, 'hotend', o?.id)} />
          <Dd label="Hotend Thermistor" options={L.thermistors} value={h.thermistor} onPick={(o) => head(i, 'thermistor', o?.id)} />
          <Dd
            label="Nozzle Type"
            options={[
              { key: 'Regular', id: 'Regular', title: 'Regular' },
              { key: 'CHT', id: 'CHT', title: 'CHT' },
            ]}
            value={h.nozzleType}
            onPick={(o) => head(i, 'nozzleType', o?.id ?? 'Regular')}
          />
          <label className="fld">
            <span className="fl">Nozzle Diameter</span>
            <span className="fsel">
              <span className="nstep">
                <NozzleInput value={h.nozzle} onChange={(v) => head(i, 'nozzle', v)} />
                <span className="nb">
                  <button type="button" aria-label="Up" onClick={() => h.nozzle < 1.8 && head(i, 'nozzle', Math.round((h.nozzle + 0.1) * 10) / 10)}>
                    <svg viewBox="0 0 10 6"><path d="M1 5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                  <button type="button" aria-label="Down" onClick={() => h.nozzle > 0.2 && head(i, 'nozzle', Math.round((h.nozzle - 0.1) * 10) / 10)}>
                    <svg viewBox="0 0 10 6"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                </span>
              </span>
            </span>
          </label>
          <Dd label="Extruder" options={L.extruders} value={h.extruder} onPick={(o) => head(i, 'extruder', o?.id)} />
          <Dd label="Probe" options={L.probes} value={h.probe ?? undefined} none={i > 0 ? 'None' : undefined} onPick={(o) => head(i, 'probe', o?.id ?? null)} />
          <Dd label="Filament Sensor" options={hl?.filamentSensor ?? []} value={keyOfRef(h.filamentSensor)} none="None" boards={boards} tags={tags} prefer={(id) => (tb && ORBITER_ON_TOOLHEAD.includes(id) ? 'toolboard' : null)} onPick={(o) => head(i, 'filamentSensor', refOf(o))} />
          {needsBoard(fs) && (
            <div className="awarn full">
              <b>⚠ Pick the board the {FILAMENT_SENSORS.find((c) => c.id === fs!.id)?.title ?? 'filament sensor'} is plugged into</b>
              <br />
              {tb ? `The ${props.mainBoard.split(' ')[0]} or Toolhead ${T}. ` : ''}RavenOS writes its pins only for the board you pick, and this step can&rsquo;t be saved until you do.
            </div>
          )}
          {fsInfo && (
            <div className="awarn full">
              <b>⚠ No board here has the pins for the {fsInfo.title}</b>
              <br />
              It needs {fsInfo.needs}; the board data of the {tb ? `${props.mainBoard} and the ${tb}` : props.mainBoard} doesn&rsquo;t have them yet. It stays picked: our board data adds the missing
              pin, and it can only be saved once it&rsquo;s wired.
            </div>
          )}
        </div>
        <div className="rcs">
          <Dd label="X Endstop" helpId="endstop.xy" hint={h.xEndstop === 'sensorless' ? whyX?.long : undefined} options={withSensorless(hl?.xEndstop ?? [], whyX)} value={h.xEndstop} boards={boards} tags={tags} onPick={(o) => head(i, 'xEndstop', o?.id)} />
          <Dd label="Y Endstop" helpId="endstop.xy" hint={h.yEndstop === 'sensorless' ? whyY?.long : undefined} options={withSensorless(hl?.yEndstop ?? [], whyY)} value={h.yEndstop} boards={boards} tags={tags} onPick={(o) => head(i, 'yEndstop', o?.id)} />
          {((h.xEndstop === 'sensorless' && !whyX) || (h.yEndstop === 'sensorless' && !whyY)) && (
            <div className="awarn full">
              <b>⚠ Sensorless homing needs tuning</b>
              <br />
              {SENSORLESS_TUNE}
            </div>
          )}
        </div>
        <div className="rcs">
          <Dd label="Part cooling fan" help={fanHelp(partFans)} hint={FAN_HINT} options={partFans} value={h.partFan} boards={boards} tags={tags} onPick={(o) => head(i, 'partFan', o?.id)} />
          <Dd label="Hotend fan" help={fanHelp(hotFans)} hint={FAN_HINT} options={hotFans} value={h.hotendFan} boards={boards} tags={tags} onPick={(o) => head(i, 'hotendFan', o?.id)} />
          {cpap && (
            <div className="awarn full">
              <b>⚠ {cpap.title}</b>
              <br />
              {cpap.text}
            </div>
          )}
        </div>
        <div className="rcs">
          <div className="rcsub full">
            <b>Accelerometers</b>
            <span>Needed only for input shaper measurements. One sensor can measure X and Y. No sensor? Leave it on None; you can add one later.</span>
          </div>
          <Dd label="X axis accelerometer" tags={tags} options={accOpts(hl?.xAccelerometer ?? [])} value={accelNone(h.xAccelerometer)} onPick={(o) => head(i, 'xAccelerometer', o?.id ?? null)} />
          <Dd label="Y axis accelerometer" tags={tags} options={accOpts(hl?.yAccelerometer ?? [])} value={accelNone(h.yAccelerometer)} onPick={(o) => head(i, 'yAccelerometer', o?.id ?? null)} />
        </div>
        <div className="rcfoot">
          {hot ? `${hot.title} · thermistor default ${hot.thermistor ?? '–'}` : ''}
          {probeAddon(h.probe) === 'beacon' && props.beaconFound && (
            <>
              {' · '}
              <span className="pfit" data-tip="A Beacon showed up on the Pi’s USB in the scan.">Beacon found on the Pi</span>
            </>
          )}
          {fit && (
            <>
              {' · '}
              <span className="pfit w" data-tip="The printer’s default for these needs a connector your boards don’t have, so the nearest option that fits is set. Check it.">
                Fitted to your boards: {fit}
              </span>
            </>
          )}
        </div>
      </div>
    );
  };

  const elFit = fitted('');
  const ctrlFans = withFourPin(L.controllerFan, 'controllerFan', { main: { name: props.mainBoard, count: props.fanPorts.main }, toolboard: null }, { controllerFan: s.controllerFan, hotendFans: s.heads.map((h) => h.hotendFan) });
  const mainTags: Boards = { label: { controlboard: props.mainBoard.split(' ')[0]!, toolboard: 'Toolhead T0' }, name: { controlboard: props.mainBoard, toolboard: 'the toolboard' } };
  return (
    <div className="cs">
      <Head />
      <div className="panel scanbar">
        <span className="dot" />
        <b>Filled in from the {props.printerName}</b>
        <span className="hint">{props.beaconFound ? 'and the scan: Beacon found on USB' : 'and your boards'}</span>
      </div>

      <div className="rgrid">{s.heads.map((_, i) => card(i))}</div>

      <div className="panel rcard">
        <div className="rch">
          <b>Electronics</b>
          <span>Configure miscellaneous electronics settings</span>
        </div>
        <div className="rcs">
          <Dd label="MCU Cooling Fan" tags={mainTags} help={fanHelp(ctrlFans)} hint={FAN_HINT} options={ctrlFans} value={s.controllerFan} onPick={(o) => pr('controllerFan', o?.id)} />
          <Dd label="Chamber Lighting" tags={mainTags} options={L.chamberLighting} value={keyOfRef(s.chamberLighting)} none="None" onPick={(o) => pr('chamberLighting', refOf(o))} />
          <Dd label="Chamber Air Filter" tags={mainTags} options={L.chamberAirFilter} value={keyOfRef(s.chamberAirFilter)} none="None" onPick={(o) => pr('chamberAirFilter', refOf(o))} />
          {idex && (
            <Dd
              label="Toolhead Alignment System"
              tags={mainTags}
              options={L.toolheadAlignmentSystem}
              value={keyOfRef(s.toolheadAlignmentSystem)}
              none="None"
              onPick={(o) => pr('toolheadAlignmentSystem', refOf(o))}
            />
          )}
        </div>
        {elFit && (
          <div className="rcfoot">
            <span className="pfit w">Fitted to your boards: {elFit}</span>
          </div>
        )}
      </div>

      <div className="panel rcard">
        <div className="rch rchx">
          <div>
            <b>Motion</b>
            <span>Configure your stepper motor and driver settings</span>
          </div>
          <span className="mswitch">
            <span className={adv ? '' : 'on'}>Simple</span>
            <button type="button" role="switch" aria-checked={adv} aria-label="Advanced" className={`tsw${adv ? ' on' : ''}`} onClick={() => setAdv(!adv)} />
            <span className={adv ? 'on' : ''}>Advanced</span>
          </span>
        </div>
        <div className="rcs one">
          {!!props.zDrives?.length && (
            <div className="fld">
              <span className="fl">
                <span>
                  Z drive
                  <span data-tip="Sets every Z motor’s rotation distance (the build checks show it before anything is saved). A wrong one moves Z too far or not far enough."> ⓘ</span>
                </span>
              </span>
              <span className="fsel">
                <Select value={s.zDrive ?? ''} onChange={(e) => e.target.value && pr('zDrive', e.target.value)} aria-label="Z drive">
                  {!props.zDrives.some((d) => d.id === s.zDrive) && <option value="">Pick your Z drive</option>}
                  {props.zDrives.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </Select>
              </span>
            </div>
          )}
          {props.zSwitch && (!!s.heads[0]?.probe || s.zHome === 'switch') && (
            <div className="fld">
              <span className="fl">
                <span>
                  Z homes on
                  <span data-tip="The build guide’s Z switch homes Z; the probe then only levels (the gantry or the bed) and maps the bed."> ⓘ</span>
                </span>
              </span>
              <span className="fsel">
                <Select value={s.zHome ?? 'probe'} onChange={(e) => pr('zHome', e.target.value)} aria-label="Z homes on">
                  <option value="probe">The probe</option>
                  <option value="switch" disabled={!!L?.probes.find((o) => o.id === s.heads[0]?.probe)?.homesZ}>
                    The Z switch
                  </option>
                </Select>
              </span>
            </div>
          )}
          {props.zSwitch && s.zHome === 'switch' && (
            <label className="fld">
              <span className="fl">
                <span>
                  Nozzle over the Z switch (X,Y)
                  <span data-tip="Where the nozzle sits right above the switch’s pin, in mm. Z homes there."> ⓘ</span>
                </span>
              </span>
              <span className="fsel">
                <input className="inp" value={s.zSwitchXY ?? ''} placeholder="e.g. 233.5,358" aria-invalid={!zSwitchAt(s.zSwitchXY)} onChange={(e) => pr('zSwitchXY', e.target.value)} />
              </span>
            </label>
          )}
          <Tog
            label="Performance mode"
            help="motion.performance"
            desc="More motor current, higher speed and acceleration. Get the printer running without it first. The motor drivers need a fan blowing on them."
            on={s.performanceMode}
            onChange={(v) => {
              pr('performanceMode', v);
              if (props.motors) props.onMotors(applyPerformance(props.motors, v));
            }}
          />
          <Tog
            label="Stealthchop"
            desc={`Very quiet motors, but the printer is held to 135 mm/s and prints less precisely. Only pick it when noise matters most.${
              props.motors && props.autotune !== 'loading' && props.motors.some((m) => motorTuning(m, props.autotune as AutotuneDb | null).kind === 'autotune')
                ? ' Motors tuned by TMC Autotune follow their tuning goal instead.'
                : ''
            }`}
            on={s.stealthchop}
            onChange={(v) => pr('stealthchop', v)}
          />
          <Tog
            label="Standstill Stealth"
            desc="No motor hum while the printer stands still. Some drivers lose steps with it, which shifts the print. If that happens, switch it off."
            on={s.standstillStealth}
            onChange={(v) => pr('standstillStealth', v)}
          />
        </div>
        {adv &&
          (props.motors ? (
            <MotorsPanel
              motors={props.motors}
              boards={props.motionBoards}
              printerName={props.printerName}
              autotune={props.autotune}
              autotuneFrom={props.autotuneFrom}
              onMotors={props.onMotors}
              socketMap={props.socketMap}
            />
          ) : (
            <div className="rcs one cfg-wait">
              <span>
                <span className="spinner" /> Reading the motors and slots for your boards from the Pi…
              </span>
            </div>
          ))}
      </div>

      <div className="cnote">
        ⓘ&nbsp; Lists come from your boards. Where a toolhead has a toolboard, the two buttons next to a field pick where it&rsquo;s wired: the {props.mainBoard.split(' ')[0]} or that toolhead&rsquo;s own board (Toolhead T0 / Toolhead T1); a greyed board has no pins for it. The Pi&rsquo;s own pins (SPI, I²C) are always
        available.
      </div>

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>← Board preparation</button>
        <button className="btn primary" onClick={props.onNext}>
          Next: Accessories →
        </button>
      </div>
    </div>
  );
}

function Tog({ label, desc, on, onChange, help }: { label: string; desc: string; on: boolean; onChange(v: boolean): void; help?: string }) {
  return (
    <div className="rtog">
      <div>
        <b>
          {label}
          {help && <Help id={help} />}
        </b>
        <span>{desc}</span>
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={`tsw${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
    </div>
  );
}

function Head() {
  return (
    <>
      <div className="eyebrow">Hardware · 5 of 8</div>
      <h2>Hardware</h2>
      <p className="hint cs-lead">Toolheads, probe, sensors, fans, lights and motors. Filled in from your printer and the scan; change what differs. Filament changers and other add-ons come next.</p>
    </>
  );
}

/**
 * Nozzle diameter box (run 5: typing 0.6 over 0.4 gave "0.41"). Clicking into it selects the value, so typing replaces it;
 * while typing, the box keeps your own text (half-typed "0." stays), and only a valid size (0.1–2 mm) is taken.
 * Leaving the box shows the stored value again.
 */
function NozzleInput({ value, onChange }: { value: number; onChange(v: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      step={0.1}
      min={0.2}
      max={1.8}
      value={draft ?? value}
      onFocus={(e) => {
        setDraft(String(value));
        e.currentTarget.select();
      }}
      onMouseUp={(e) => e.preventDefault()} // keep the selection the click made
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value !== '' && v >= 0.1 && v <= 2) onChange(Math.round(v * 100) / 100);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
