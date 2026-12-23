// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** Step 3 · Interface (PROCESS.md, user 2026-12-06): Mainsail only (Fluidd dropped, Q49 = 3). Shows what step 6 builds in. */
import { useState } from 'react';
import { WEB_UIS, getPiModel, type WebUiId } from '@r3dtech/core';
import type { OsSelectionResult } from './OsSelection';
import { STEP_COUNT, stepOf } from './steps';
import mainsailLogo from './assets/mainsail-logo.svg';

/** Mainsail's own logo (mainsail-crew/mainsail public/img/logo.svg). */
const LOGOS: Record<WebUiId, string> = { mainsail: mainsailLogo };

export function InterfaceStep({ selection, initial, onBack, onNext }: { selection: OsSelectionResult | null; initial: WebUiId; onBack(): void; onNext(ui: WebUiId): void }) {
  const [ui, setUi] = useState<WebUiId>(initial);
  const eyebrow = selection ? ` · ${selection.choice.entry.name} v${selection.choice.release?.version} · ${getPiModel(selection.piId).label}` : '';

  return (
    <section className="screen">
      <div className="eyebrow">
        Step {stepOf('interface').n} of {STEP_COUNT}
        {eyebrow}
      </div>
      <h1 className="title">Web interface</h1>
      <p className="lead">This is what you open in the browser to run the printer: start prints, move the axes, edit the config. RavenOS builds in Mainsail, with our Raven 3D Tech theme.</p>

      <div className="oslist" role="radiogroup" aria-label="Web interface">
        {WEB_UIS.map((u) => (
          <button key={u.id} className={`os${ui === u.id ? ' sel' : ''}`} role="radio" aria-checked={ui === u.id} onClick={() => setUi(u.id)}>
            <img className="logo" src={LOGOS[u.id]} alt="" />
            <div>
              <h3>
                {u.name}
              </h3>
              <p>{u.desc}</p>
              <div className="facts">
                <span className={`tag${ui === u.id ? ' g' : ''}`}>{u.version}</span>
                {u.facts.map((f) => (
                  <span key={f} className="tag">
                    {f}
                  </span>
                ))}
              </div>
              {u.note && <div className="note">{u.note}</div>}
            </div>
            <span className="radio" />
          </button>
        ))}
      </div>

      <div className="navrow">
        <button className="btn" onClick={onBack}>
          ← Communications
        </button>
        <span className="navright">
          <button className="btn primary" onClick={() => onNext(ui)}>
            Next: Screen →
          </button>
        </span>
      </div>
    </section>
  );
}
