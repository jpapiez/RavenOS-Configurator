// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** Step 2 · Communications (DESIGN §2.2, mock-up comms / comms-can): how the Pi talks to the boards. */
import { useState } from 'react';
import { CAN_HATS, commsBlocker, getPiModel, type CanBitrate, type CanReach, type CommsMode, type CommsSetup } from '@r3dtech/core';
import type { OsSelectionResult } from './OsSelection';
import { STEP_COUNT, stepOf } from './steps';
import usbSvg from './assets/comms/usb.svg';
import canSvg from './assets/comms/can.svg';
import usbCanSvg from './assets/comms/usb-can.svg';
import viaAdapter from './assets/comms/via-adapter.svg';
import viaBridge from './assets/comms/via-bridge.svg';
import viaHat from './assets/comms/via-hat.svg';
import { Select } from './Select';

const MODES: { id: CommsMode; title: string; desc: string; tag: string; tip: string; img: string }[] = [
  { id: 'usb', title: 'USB', desc: 'Every board on a USB cable.', tag: 'CAN ready for later', tip: 'USB boards show up on their own. The CAN software is always included, so moving to CAN or USB & CAN later needs no new build.', img: usbSvg },
  { id: 'can', title: 'CAN bus', desc: 'Every board on CAN: mainboard and toolhead boards.', tag: 'can0 set up', tip: 'The Pi sets up the CAN interface can0 on first boot (txqueuelen 1024, bitrate below).', img: canSvg },
  { id: 'mix', title: 'USB & CAN bus', desc: 'Some on USB, some on CAN, e.g. mainboard on USB, toolhead on CAN.', tag: 'can0 set up', tip: 'The Pi sets up the CAN interface can0 on first boot (txqueuelen 1024, bitrate below).', img: usbCanSvg },
];

const REACH: { id: CanReach; title: string; desc: React.ReactNode; img: string }[] = [
  { id: 'adapter', title: 'USB-CAN adapter', desc: 'BTT U2C, Mellow UTOC, … Works out of the box.', img: viaAdapter },
  { id: 'bridge', title: 'Mainboard as USB-to-CAN bridge', desc: "Hardware config (step 9) flashes the mainboard's Klipper in bridge mode.", img: viaBridge },
  { id: 'hat', title: 'CAN HAT on the Pi', desc: <>MCP2515 on SPI. Adds a <code>dtoverlay</code> line to config.txt.</>, img: viaHat },
];

export function CommsStep({ selection, initial, onBack, onNext }: { selection: OsSelectionResult | null; initial: CommsSetup; onBack(): void; onNext(c: CommsSetup): void }) {
  const [c, setC] = useState<CommsSetup>(initial);
  const set = (p: Partial<CommsSetup>) => setC((x) => ({ ...x, ...p }));
  const blocker = commsBlocker(c);
  const eyebrow = selection ? ` · ${selection.choice.entry.name} v${selection.choice.release?.version} · ${getPiModel(selection.piId).label}` : '';

  return (
    <section className="screen ib">
      <div className="eyebrow">Step {stepOf('comms').n} of {STEP_COUNT}{eyebrow}</div>
      <h1 className="title">How does the Pi talk to your boards?</h1>
      <p className="lead">This only prepares the Pi. Which board sits on which bus is found after first boot.</p>

      <div className="oslist three" role="radiogroup" aria-label="Communications">
        {MODES.map((m) => (
          <button key={m.id} className={`os pic${c.mode === m.id ? ' sel' : ''}`} role="radio" aria-checked={c.mode === m.id} onClick={() => set({ mode: m.id })}>
            <img className="diagram" src={m.img} alt="" />
            <div>
              <h3>{m.title}</h3>
              <p>{m.desc}</p>
              <div className="facts">
                <span className="tag" data-tip={m.tip}>
                  {m.tag}
                </span>
              </div>
            </div>
            <span className="radio" />
          </button>
        ))}
      </div>

      {c.mode !== 'usb' && (
        <div className="panel sect canpanel">
          <h3>CAN bus</h3>
          <div className="sub">How the Pi reaches the CAN bus</div>
          <div className="lay three" role="radiogroup" aria-label="How the Pi reaches the CAN bus">
            {REACH.map((r) => (
              <button key={r.id} className={`opt${c.reach === r.id ? ' sel' : ''}`} role="radio" aria-checked={c.reach === r.id} onClick={() => set({ reach: r.id })}>
                <img className="diagram" src={r.img} alt="" />
                <b>{r.title}</b>
                {r.desc}
              </button>
            ))}
          </div>

          {c.reach === 'hat' && (
            <div className="hatrow">
              <div className="field">
                <label htmlFor="hat">CAN HAT</label>
                <Select id="hat" className="inp" value={c.hatId ?? ''} onChange={(e) => set({ hatId: e.target.value || undefined })}>
                  <option value="">Pick your HAT…</option>
                  {CAN_HATS.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.label}
                    </option>
                  ))}
                  <option value="other">Other HAT (enter its chip, crystal and interrupt pin)</option>
                </Select>
              </div>
              {c.hatId === 'other' && (
                <div className="three-f">
                  <div className="field">
                    <label htmlFor="hchip">Chip</label>
                    <Select id="hchip" className="inp" value={c.hat?.chip ?? 'mcp2515'} onChange={(e) => set({ hat: { oscillator: c.hat?.oscillator ?? 0, interrupt: c.hat?.interrupt ?? 25, chip: e.target.value as 'mcp2515' | 'mcp251xfd' } })}>
                      <option value="mcp2515">MCP2515</option>
                      <option value="mcp251xfd">MCP2517FD / MCP2518FD</option>
                    </Select>
                  </div>
                  <div className="field">
                    <label htmlFor="hosc">Crystal (MHz)</label>
                    <input id="hosc" className="inp" inputMode="numeric" value={c.hat?.oscillator ? c.hat.oscillator / 1e6 : ''} placeholder="12" onChange={(e) => set({ hat: { chip: c.hat?.chip ?? 'mcp2515', interrupt: c.hat?.interrupt ?? 25, oscillator: Math.round(Number(e.target.value) * 1e6) || 0 } })} />
                  </div>
                  <div className="field">
                    <label htmlFor="hint">Interrupt GPIO</label>
                    <input id="hint" className="inp" inputMode="numeric" value={c.hat?.interrupt ?? 25} onChange={(e) => set({ hat: { chip: c.hat?.chip ?? 'mcp2515', oscillator: c.hat?.oscillator ?? 0, interrupt: Number.parseInt(e.target.value, 10) } })} />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="rowline">
            <span className="lbl">Bitrate</span>
            <div className="seg" role="radiogroup" aria-label="CAN bitrate">
              {([1000000, 500000] as CanBitrate[]).map((b) => (
                <button key={b} role="radio" aria-checked={c.bitrate === b} className={c.bitrate === b ? 'on' : ''} data-tip={b === 1000000 ? 'Default. Most toolhead boards (EBB, SB2209…) ship ready for 1 Mbit/s.' : undefined} onClick={() => set({ bitrate: b })}>
                  {b === 1000000 ? '1 Mbit/s' : '500 kbit/s'}
                </button>
              ))}
            </div>
            <span className="hint">Every board's firmware must use the same value. Hardware config (step 9) flashes them with it.</span>
          </div>
        </div>
      )}

      <div className="navrow">
        <button className="btn" onClick={onBack}>
          ← Back
        </button>
        <span className="navright">
          {blocker && <span className="hint">{blocker}</span>}
          <button className="btn primary" disabled={!!blocker} onClick={() => onNext(c)}>
            Next: Interface →
          </button>
        </span>
      </div>
    </section>
  );
}
