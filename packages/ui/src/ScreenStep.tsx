// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 4 · Screen (PROCESS.md, user 2026-12-06): No screen / KlipperScreen, both selectable (HelixScreen removed, Q321); camera on/off;
 * timelapse on/off under the camera (Q296).
 * Only collects the choice; step 6 builds it in. Logos and pictures are the projects' own
 * (KlipperScreen/KlipperScreen styles/icon.svg + docs/img/panels/main_panel.png, AGPL-3.0).
 */
import { useState } from 'react';
import { PRINTER_SCREENS, SCREEN_ROTATIONS, getPiModel, type DisplayChoice, type PrinterScreen, type WebUiId } from '@r3dtech/core';
import type { OsSelectionResult } from './OsSelection';
import { Switch } from './BuilderStep';
import { Help } from './Help';
import { STEP_COUNT, stepOf } from './steps';
import ksLogo from './assets/screens/klipperscreen-logo.svg';
import ksHome from './assets/screens/klipperscreen-home.png';
import ksRight from './assets/screens/klipperscreen-portrait-right.png';
import ksLeft from './assets/screens/klipperscreen-portrait-left.png';
import mainsailLogo from './assets/mainsail-logo.svg';

/** Portrait pictures for the turned buttons: right = the user's KlipperScreen_1.png, left = it flipped. */
const ROT_SHOT: Partial<Record<number, string>> = { 90: ksLeft, 270: ksRight };

const LOOK: Record<Exclude<PrinterScreen, 'none'>, { logo: string; shot: string; caption: string }> = {
  klipperscreen: { logo: ksLogo, shot: ksHome, caption: 'KlipperScreen home screen' },
};

interface Props {
  selection: OsSelectionResult | null;
  /** Step 3's pick: shown on the No screen card and in the camera line. */
  webUi: WebUiId;
  initial: DisplayChoice;
  onBack(): void;
  onNext(d: DisplayChoice): void;
}

export function ScreenStep({ selection, webUi, initial, onBack, onNext }: Props) {
  const [d, setD] = useState<DisplayChoice>(initial);
  const ui = { name: 'Mainsail', logo: mainsailLogo };
  const eyebrow = selection ? ` · ${selection.choice.entry.name} v${selection.choice.release?.version} · ${getPiModel(selection.piId).label}` : '';

  return (
    <section className="screen ib">
      <div className="eyebrow">
        Step {stepOf('screen').n} of {STEP_COUNT}
        {eyebrow}
      </div>
      <h1 className="title">Is there a screen on the printer?</h1>
      <p className="lead">The touch screen on the printer itself. {ui.name} in the browser works either way. Both work on every Pi.</p>

      <div className="oslist three scr" role="radiogroup" aria-label="Printer screen">
        {PRINTER_SCREENS.map((p) => {
          const look = p.id === 'none' ? undefined : LOOK[p.id];
          return (
            <button key={p.id} className={`os scrcard${d.screen === p.id ? ' sel' : ''}`} role="radio" aria-checked={d.screen === p.id} onClick={() => setD({ ...d, screen: p.id })}>
              <div className="scrhead">
                {look ? <img className="logo" src={look.logo} alt="" /> : <div className="logo txt">—</div>}
                <div>
                  <h3>{p.label}</h3>
                  <p>{p.desc}</p>
                </div>
              </div>
              <div className="scrshot">
                {look ? (
                  <img src={look.shot} alt={look.caption} />
                ) : (
                  <div className="scrnone">
                    <img src={ui.logo} alt="" />
                    <span>{ui.name} in the browser</span>
                  </div>
                )}
              </div>
              <span className="radio" />
            </button>
          );
        })}
      </div>

      {d.screen === 'klipperscreen' && (
        <div className="panel sect rotrow">
          <div className="rothead">
            Screen rotation <Help id="screen.rotation" />
            <span className="hint">Pick how your screen is mounted; the picture shows what you'll see. The small tab is the screen's own bottom edge (usually where the cable is). The touch input turns with the picture. You can change it later on the printer.</span>
          </div>
          <div className="rotopts" role="radiogroup" aria-label="Screen rotation">
            {SCREEN_ROTATIONS.map((o) => (
              <button key={o.deg} className={`rotopt${d.rotation === o.deg ? ' sel' : ''}`} role="radio" aria-checked={d.rotation === o.deg} onClick={() => setD({ ...d, rotation: o.deg })}>
                {/* the screen as mounted (frame turned, tab = its own bottom edge), the content upright as you'll see it */}
                <span className="rotframe">
                  <span className={`rotdev r${o.deg}`}>
                    <img src={ROT_SHOT[o.deg] ?? LOOK.klipperscreen.shot} alt="" />
                    <i className="rottab" />
                  </span>
                </span>
                <span className="rotlabel">{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="panel sect">
        <div className="toggle">
          <span>
            Camera (crowsnest)
            <span className="hint">Streams a USB or Pi camera to {ui.name}. Built in now, works from the first boot.</span>
          </span>
          <Switch on={d.camera} label="Camera" onChange={(v) => setD({ ...d, camera: v })} />
        </div>
        {d.camera && (
          <div className="toggle">
            <span>
              Timelapse <Help id="screen.timelapse" />
              <span className="hint">Films every print with the camera, one picture per layer. Settings in {ui.name} → Settings → Timelapse.</span>
            </span>
            <Switch on={d.timelapse} label="Timelapse" onChange={(v) => setD({ ...d, timelapse: v })} />
          </div>
        )}
      </div>

      <div className="navrow">
        <button className="btn" onClick={onBack}>
          ← Interface
        </button>
        <span className="navright">
          <button className="btn primary" onClick={() => onNext(d)}>
            Next: Connection &amp; Login →
          </button>
        </span>
      </div>
    </section>
  );
}
