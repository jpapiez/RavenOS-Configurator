// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import {
  boardLabels,
  boardOfMotor,
  driverOf,
  freeDrivers,
  integratedDriver,
  libraryDriverOf,
  motorName,
  motorStatus,
  motorTuning,
  autotuneTuning,
  noFixedText,
  tuningCounts,
  tuningLine,
  type AutotuneDb,
  type MotorStepper,
  TUNING_GOALS,
  setAllMotion,
  setMotor,
  slotClashes,
  slotId,
  splitSlot,
  STEPPERS,
  stepperOf,
  supportedVoltages,
  TOOLBOARD,
  type MotionBoard,
  type Motor,
  type MotorField,
} from '@r3dtech/core';
import { Help } from './Help';
import { DISCORD, GITHUB_REQUESTS } from './links';
import { Select } from './Select';

/**
 * Motion → Advanced: "Motors & drivers" (DESIGN §2 step 7 "Inner step 5"; layout from RatOS's stepper cards, user 2026-12-05).
 * One card per motor inside the Motion section: name + where it sits, Motor slot, Driver, Motor model, Voltage + Current,
 * a Tuning goal where TMC Autotune tunes the motor, and a status box at the bottom (tuned by TMC Autotune / no tuning /
 * over the motor's rating / over the driver's maximum / no slot / slot used twice). Board tag inside the slot field.
 * Driver tuning (docs/design-motor-tuning.md, Q156 = 2): TMC Autotune for every motor its list on the printer knows,
 * Klipper's defaults for the rest. No "RatOS" wording on this screen (user 2026-12-09).
 */
/** The socket map the motors use ("Voron build guide (…)", "the board’s default map (RatOS)" …) and the switches to another. */
export interface SocketMap {
  label: string;
  actions: { text: string; use(): void }[];
}

export function MotorsPanel(props: {
  motors: Motor[];
  boards: MotionBoard[];
  printerName: string;
  /** TMC Autotune's motor list (from the printer, or this PC's last copy); null = couldn't be read; 'loading' = reading. */
  autotune: AutotuneDb | null | 'loading';
  /** Where the list came from: 'copy' = the printer couldn't be read, this PC's last copy is used. */
  autotuneFrom?: 'printer' | 'github' | 'copy';
  onMotors(m: Motor[]): void;
  socketMap?: SocketMap | null;
}) {
  const { motors: R, boards } = props;
  const db = props.autotune === 'loading' ? null : props.autotune;
  const labels = boardLabels(boards.map((b) => b.name));
  const clash = slotClashes(R);
  const usedBy = (slot: string, axis: string) => R.find((m) => m.slot === slot && m.axis !== axis);
  const set = (axis: string, f: MotorField, v: string | number) => props.onMotors(setMotor(R, axis, f, v, boards));
  const slotTitle = (slot: string) => {
    const s = splitSlot(slot);
    return s ? (boards[s.board]?.slots.find((x) => x.key === s.key)?.title ?? s.key) : slot;
  };
  const drivers = freeDrivers();
  const main = boards[0];

  const status = (m: Motor): { cls: string; head: string; text: string } => {
    const d = driverOf(m.driver);
    const s = stepperOf(m.stepper);
    const st = motorStatus(m);
    if (!m.slot) return { cls: 'w', head: 'Pick a slot', text: 'Every motor needs a slot on a board before the configuration can be saved.' };
    if (clash.has(m.slot)) {
      const other = clash.get(m.slot)!.filter((t) => t !== m.title);
      return { cls: 'bad', head: 'Slot used twice', text: `${slotTitle(m.slot)} is also used by ${other.join(' and ')}. Every motor needs its own slot.` };
    }
    if (st.kind === 'bad') return { cls: 'bad', head: 'Over the driver’s maximum', text: `The ${d?.title} can drive at most ${st.max} A, but you’re using ${m.current} A. Lower the current to save.` };
    if (st.kind === 'warn')
      return { cls: 'w', head: 'Stepper overcurrent', text: `Your motor is rated for ${st.rms} A RMS (${s?.maxPeakCurrent} A peak), but you’re using ${m.current} A. It will run hot.` };
    const name = motorName(m.stepper);
    if (props.autotune === 'loading') return { cls: 'n', head: 'Checking driver tuning…', text: 'Reading TMC Autotune’s motor list.' };
    const t = motorTuning(m, db);
    if (t.kind === 'fixed') {
      const r = t.registers;
      return {
        cls: 'ok',
        head: 'Fixed driver values',
        text: `TBL ${r.tbl} · TOFF ${r.toff} · HEND ${r.hend} · HSTRT ${r.hstrt} for the ${name} on the ${driverOf(m.driver)?.title ?? m.driver} at ${m.voltage}\u00a0V and ${m.current}\u00a0A. Performance mode switches them together with the current.${m.tuning === 'autotune' ? ' This motor has its own values, so TMC Autotune isn’t applied.' : ''}`,
      };
    }
    if (t.kind === 'nofixed') return { cls: 'n', head: 'Klipper’s defaults', text: noFixedText(m.current) };
    if (t.kind === 'autotune')
      return { cls: 'ok', head: 'Tuned by TMC Autotune', text: `Klipper TMC Autotune sets this driver up for the ${name} at ${m.voltage}\u00a0V each time Klipper starts.` };
    if (t.kind === 'driver') return { cls: 'n', head: 'No tuning', text: `TMC Autotune can’t tune a ${t.type} driver, so Klipper’s default driver settings are used.` };
    if (t.kind === 'nolist')
      return {
        cls: 'i',
        head: 'Motor list not read',
        text: 'TMC Autotune’s motor list couldn’t be read from the printer or GitHub, so the app can’t tell yet whether it knows this motor. The save reads it again; a motor it doesn’t know runs on Klipper’s defaults.',
      };
    return {
      cls: 'n',
      head: 'No tuning',
      text: `TMC Autotune doesn’t know the ${name}, so Klipper’s default driver settings are used. Pick your real motor above if it’s listed.`,
    };
  };

  /** Motor model list: this printer's default first, then by brand; peak current and an Autotune tag per motor (Q155). */
  const brandOf = (x: MotorStepper) => (x.id === 'generic' ? 'Other' : (x.title.split(/[- ]/)[0] ?? 'Other').replace(/^BONDTECH$/i, 'Bondtech'));
  const modelOption = (x: MotorStepper) => (
    <option key={x.id} value={x.id} data-label={motorName(x.id)} data-sub={`${x.maxPeakCurrent} A`} data-tags={autotuneTuning({ axis: 'x', driver: '', stepper: x.id }, db).kind === 'autotune' ? 'Autotune' : ''}>
      {motorName(x.id)} · {x.maxPeakCurrent} A
    </option>
  );
  const modelOptions = (def: string) => {
    const rest = STEPPERS.filter((x) => x.id !== def);
    const n = (b: string) => rest.filter((x) => brandOf(x) === b).length;
    // Biggest brand first, "Other" (the generic motor) last.
    const brands = [...new Set(rest.map(brandOf))].sort((a, b) => +(a === 'Other') - +(b === 'Other') || n(b) - n(a));
    const first = stepperOf(def);
    return [
      ...(first ? [<optgroup key="def" label="This printer’s default">{modelOption(first)}</optgroup>] : []),
      ...brands.map((b) => (
        <optgroup key={b} label={b}>
          {rest.filter((x) => brandOf(x) === b).map(modelOption)}
        </optgroup>
      )),
    ];
  };
  const listFoot = (
    <>
      Not listed? Ask for it on <a href={DISCORD} target="_blank" rel="noreferrer">Discord</a> or <a href={GITHUB_REQUESTS} target="_blank" rel="noreferrer">GitHub</a>: maker and part number are enough.
    </>
  );
  const card = (m: Motor) => {
    const d = driverOf(m.driver);
    // A4: a driver from our library (the Ouroboros' built-in TMC4671): fixed, only its linked motors, current from the add-on.
    const ld = libraryDriverOf(m.driver);
    const ldBoard = ld ? boardOfMotor(m, boards)?.name : undefined;
    const onTb = m.slot === TOOLBOARD;
    const fixed = onTb || !!integratedDriver(m, boards);
    const volts = onTb ? [24] : supportedVoltages(boardOfMotor(m, boards)?.voltages ?? [24], m.driver);
    const head = m.axis === 'extruder1' ? 'T1' : 'T0';
    const sp = splitSlot(m.slot);
    const st = status(m);
    const tune = props.autotune === 'loading' ? null : motorTuning(m, db);
    // What TMC Autotune could do with this motor, whatever is picked: the "Autotune" tag.
    const at = props.autotune === 'loading' ? null : autotuneTuning(m, db);
    const known = at?.kind === 'autotune';
    return (
      <div className={`mcard ${st.cls}`} key={m.axis}>
        <div className="mch">
          <b>{m.title}</b>
          <span>{m.where}</span>
        </div>
        <label className="fld full">
          <span className="fl">
            <span>Motor slot<Help id="motor.slot" /></span>
          </span>
          {onTb ? (
            <span className="ffix" data-tip="The extruder motor is on the toolhead board's own driver.">
              Toolhead board&rsquo;s own driver <span className="pinb t">Toolhead {head}</span>
            </span>
          ) : (
            <span className={`fsel${sp ? ' hb' : ''}`}>
              <Select
                className={m.slot && clash.has(m.slot) ? 'warn' : ''}
                value={m.slot ?? ''}
                onChange={(e) => set(m.axis, 'slot', e.target.value)}
                data-tip="The motor port on the board this motor is plugged into."
              >
                {!m.slot && (
                  <option value="" disabled>
                    Pick…
                  </option>
                )}
                {boards.map((b, bi) => {
                  const opts = b.slots.map((x) => {
                    const id = slotId(bi, x.key);
                    const other = usedBy(id, m.axis);
                    return (
                      <option key={id} value={id}>
                        {x.title}
                        {other ? ` · used by ${other.title}` : ''}
                      </option>
                    );
                  });
                  return boards.length > 1 ? (
                    <optgroup key={bi} label={labels[bi]}>
                      {opts}
                    </optgroup>
                  ) : (
                    opts
                  );
                })}
              </Select>
              {sp && (
                <span className="pinb m" data-tip={boards[sp.board]?.name}>
                  {labels[sp.board]}
                </span>
              )}
            </span>
          )}
        </label>
        <label className="fld full">
          <span className="fl">
            <span>Driver<Help id={ld ? 'motor.driver.builtin' : 'motor.driver'} /></span>
          </span>
          {fixed ? (
            <span className="ffix" data-tip={ld ? `Built into the ${ldBoard ?? 'board'}, so it can't be changed.` : "Built into the board, so it can't be changed."}>
              {ld ? `${ld.id} · built in` : (d?.title ?? m.driver)} <span className="pinb n">integrated</span>
              {onTb && <span className="pinb t">Toolhead {head}</span>}
            </span>
          ) : (
            <span className="fsel">
              <Select value={m.driver} onChange={(e) => set(m.axis, 'driver', e.target.value)}>
                {!drivers.some((x) => x.id === m.driver) && <option value={m.driver}>{d?.title ?? m.driver}</option>}
                {drivers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </Select>
            </span>
          )}
        </label>
        <label className="fld full">
          <span className="fl">
            <span>Motor model<Help id={ld ? 'motor.model.linked' : 'motor.model'} /></span>
          </span>
          <span className={`fsel${known ? ' ha' : ''}`}>
            <Select value={m.stepper} onChange={(e) => set(m.axis, 'stepper', e.target.value)} foot={listFoot}>
              {ld
                ? ld.motors.map((l) => stepperOf(l.motor)).filter((x): x is NonNullable<typeof x> => !!x).map(modelOption)
                : modelOptions(m.def.stepper)}
            </Select>
            {known && (
              <span className="pinb at" data-tip="TMC Autotune's motor list has this motor.">
                Autotune
              </span>
            )}
          </span>
        </label>
        {ld && <span className="goal-hint">Only motors with a {ld.id} motor profile. The current comes from the add-on&rsquo;s motor profile.</span>}
        {!ld && <div className="mvc">
          <label className="fld">
            <span className="fl">
              <span>Voltage<Help id="motor.voltage" /></span>
            </span>
            <span className="fsel">
              <Select
                value={String(m.voltage)}
                onChange={(e) => set(m.axis, 'voltage', Number(e.target.value))}
                data-tip={volts.length < 2 ? `The ${d?.title ?? 'driver'} on this board runs at 24 V only.` : 'The motor supply voltage of the driver.'}
              >
                {volts.map((v) => (
                  <option key={v} value={v}>
                    {v} V
                  </option>
                ))}
              </Select>
            </span>
          </label>
          <label className="fld">
            <span className="fl">
              <span>Current (A RMS)<Help id="motor.current" /></span>
            </span>
            <span className="fsel">
              <span className="nstep">
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max={d?.maxCurrent}
                  value={m.current}
                  aria-label={`Current for ${m.title}`}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0) set(m.axis, 'current', Math.round(v * 1000) / 1000);
                  }}
                />
                <span className="nb">
                  <button type="button" aria-label="Up" onClick={() => set(m.axis, 'current', Math.round((m.current + 0.05) * 100) / 100)}>
                    <svg viewBox="0 0 10 6">
                      <path d="M1 5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                  <button type="button" aria-label="Down" onClick={() => set(m.axis, 'current', Math.max(0, Math.round((m.current - 0.05) * 100) / 100))}>
                    <svg viewBox="0 0 10 6">
                      <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                </span>
              </span>
            </span>
          </label>
        </div>}
        {!ld && (
          <label className="fld full">
            <span className="fl">
              <span>Driver tuning<Help id="motor.tuning" /></span>
            </span>
            <span className="fsel">
              <Select value={m.tuning ?? 'fixed'} onChange={(e) => set(m.axis, 'tuning', e.target.value)} data-tip="How this motor’s driver is set up.">
                <option value="fixed">Fixed values</option>
                <option value="autotune">
                  TMC Autotune
                </option>
              </Select>
            </span>
          </label>
        )}
        {!ld && tune?.kind === 'autotune' && (
          <label className="fld full">
            <span className="fl">
              <span>Tuning goal<Help id="motor.goal" /></span>
            </span>
            <span className="fsel">
              <Select value={tune.goal} onChange={(e) => set(m.axis, 'goal', e.target.value)} data-tip="What TMC Autotune tunes this driver for.">
                {TUNING_GOALS.map((g) => (
                  <option key={g} value={g}>
                    {g === 'performance' ? 'Performance' : 'Silent'}
                  </option>
                ))}
              </Select>
            </span>
            <span className="goal-hint">Set once when Klipper starts, never switched while printing.</span>
          </label>
        )}
        <div className={`mstat ${st.cls}`}>
          <b>
            {st.cls === 'ok' ? '✓' : st.cls === 'bad' ? '✕' : st.cls === 'w' ? '⚠' : 'ⓘ'} {st.head}
          </b>
          <span>{st.text}</span>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="rcs one">
        <div className="rcsub">
          <b>Motors &amp; drivers</b>
          <span>
            {R.length} motors · {props.printerName} defaults · motors from our motor library ({STEPPERS.length} models). Microsteps, rotation distance and homing speed come from the printer&rsquo;s
            definition.
          </span>
        </div>
        {props.socketMap && (
          <div className="mall">
            <span className="pl">Sockets: {props.socketMap.label}</span>
            {props.socketMap.actions.map((a) => (
              <button key={a.text} type="button" className="btn sm" onClick={a.use}>
                {a.text}
              </button>
            ))}
          </div>
        )}
        <div className="mall">
          <span className="pl">
            Set all X / Y / Z motors<Help id="motor.setall" />
          </span>
          <Select value="" onChange={(e) => e.target.value && props.onMotors(setAllMotion(R, 'driver', e.target.value, boards))}>
            <option value="">Driver…</option>
            {drivers.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </Select>
          <Select value="" onChange={(e) => e.target.value && props.onMotors(setAllMotion(R, 'stepper', e.target.value, boards))}>
            <option value="">Motor model…</option>
            {STEPPERS.map((x) => (
              <option key={x.id} value={x.id}>
                {motorName(x.id)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div className="mgrid">{R.map(card)}</div>
      {[...new Set(R.map((m) => libraryDriverOf(m.driver)).filter((d) => !!d?.tuning.afterStart))].map((d) => (
        <div className="pf-info" key={d!.id} style={{ marginTop: '.8rem' }}>
          <b>{d!.id}:</b> {d!.tuning.afterStart}<Help id="motor.afterstart" />
        </div>
      ))}
      <div className="rcfoot">
        The voltage list follows the driver and the board{main ? ` (${labels[0]}: ${main.voltages.join(' / ')} V)` : ''}.
        {props.autotune !== 'loading' && ` ${tuningLine(tuningCounts(R, db))}.`}
        {props.autotuneFrom === 'copy' && ' TMC Autotune’s motor list: this PC’s last copy (neither the printer nor GitHub could be read).'}
        {boards.length > 1 && ' A motor on another main board is wired to that board’s port.'}
      </div>
    </>
  );
}
