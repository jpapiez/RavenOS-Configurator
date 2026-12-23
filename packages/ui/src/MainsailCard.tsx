// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  mainsailCanCompare,
  mainsailLeftOut,
  mainsailMissingMacros,
  mainsailOtherPrinter,
  mainsailParts,
  readMainsailFile,
  type AddonState,
  type MainsailPrinterInfo,
} from '@r3dtech/core';
import { Switch } from './BuilderStep';
import { Help } from './Help';
import type { Host } from './host';
import { stepOf } from './steps';

/**
 * Add-ons · "Mainsail UI restore" (docs/design-mainsail-restore.md), right under "Your own macros" and working the same:
 * pick the Mainsail UI file, one switch per part, written at step 10 once the printer is finished.
 */
export function MainsailCard({ host, address, state: s, onState, icon }: { host: Host; address?: string; state: AddonState; onState(s: AddonState): void; icon: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<MainsailPrinterInfo | null>(null);
  const ui = s.mainsail ?? null;

  useEffect(() => {
    if (!ui || !address) return;
    let live = true;
    host.pi.mainsailInfo(address).then(
      (i) => live && setInfo(i),
      () => live && setInfo(null),
    );
    return () => {
      live = false;
    };
  }, [host, address, !!ui]);

  const pick = async (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    const r = readMainsailFile(f.name, await f.text());
    if ('error' in r) {
      setError(r.error);
      return;
    }
    setError(null);
    onState({ ...s, mainsail: r });
  };

  const parts = ui ? mainsailParts(ui) : [];
  const compare = mainsailCanCompare(info);
  const missing = ui && compare ? mainsailMissingMacros(ui, info.macros) : [];
  const other = ui && compare ? mainsailOtherPrinter(ui, info) : false;
  const leftOut = ui ? mainsailLeftOut(ui) : [];
  const on = parts.filter((p) => !ui!.off.includes(p.id)).length;

  return (
    <div className={`prow panel ${ui ? 'crow main' : 'own'} arow`}>
      <div className="pth">{icon}</div>
      <div className="pinfo">
        <b>
          Mainsail UI restore <Help id="addon.mainsail-ui" />
        </b>
        <div className="pmeta">{ui ? `${on} of ${parts.length} parts from “${ui.name}”` : 'none'}</div>
        <div className="pdesc">
          {ui
            ? `Written to the printer at the end of step ${stepOf('done').n}, once it’s finished and checked: open Mainsail and your dashboard, buttons, presets and cameras are back.`
            : 'Bring back your Mainsail dashboard, macro buttons, temperature presets and cameras: pick the file Mainsail’s Settings → General → Backup made.'}
        </div>
        {error && (
          <div className="serr" style={{ margin: '8px 0' }}>
            ✕ {error}
          </div>
        )}
        {ui && (
          <>
            <ul className="msparts">
              {parts.map((p) => {
                const off = ui.off.includes(p.id);
                return (
                  <li key={p.id} className={off ? 'off' : ''}>
                    <Switch
                      on={!off}
                      label={p.label}
                      onChange={(v) => onState({ ...s, mainsail: { ...ui, off: v ? ui.off.filter((x) => x !== p.id) : [...ui.off, p.id] } })}
                    />
                    <span className="lb">{p.label}</span>
                    <span className="dt">{p.detail}</span>
                  </li>
                );
              })}
            </ul>
            {info && !compare && <div className="pdesc muted">Buttons and printer size are checked against your printer once the Summary has saved its configuration.</div>}
            {other && <div className="warnbox">This Mainsail UI file is from another printer (other kinematics or axis sizes). You can still use it.</div>}
            {missing.length > 0 && !ui.off.includes('macros') && (
              <div className="pdesc">
                <span style={{ fontWeight: 700 }}>Not on this printer:</span> {missing.join(', ')}. These buttons are taken out of their groups when it’s written; the rest of each group stays.
              </div>
            )}
            {leftOut.length > 0 && <div className="pdesc muted">Not brought back: {leftOut.join(', ')} (Moonraker’s own data, not Mainsail’s look).</div>}
          </>
        )}
        <input
          ref={input}
          type="file"
          hidden
          accept=".json,application/json"
          onChange={(e) => {
            void pick(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="bopts">
          {ui ? (
            <>
              <button className="sz" onClick={() => input.current?.click()}>
                Replace file…
              </button>
              <button className="sz" onClick={() => onState({ ...s, mainsail: null })}>
                Remove
              </button>
            </>
          ) : (
            <button className="btn sm" data-tip="Opens a file picker on this PC. Only .json files from Mainsail’s Backup." onClick={() => input.current?.click()}>
              ＋ Pick the Mainsail UI file…
            </button>
          )}
        </div>
      </div>
      <div className="pbadges">{ui && <span className="pfit i">Picked by you</span>}</div>
    </div>
  );
}
