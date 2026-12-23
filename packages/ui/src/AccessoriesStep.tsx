// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import type { ReactNode } from 'react';
import { willInstall, type AddonState, type AutotuneDb } from '@r3dtech/core';
import { AccessoriesPanel, EmptyGroup, ExtrasPanel, type UnitBoard } from './AddonsPanel';
import type { Host } from './host';

/**
 * Step 7 · inner step 6 · Accessories (Q516, mock-up `mockups/accessories.html#accessories`, design
 * docs/design-q516-accessories-page.md): add-on hardware that needs flashing or setting up, one group per accessory
 * category our library has parts for. Non-hardware items are inner step 7, Extras & settings (Q529 = 1).
 */
export function AccessoriesStep(props: {
  addons: AddonState;
  onAddons(a: AddonState): void;
  /** Toolhead names: ['T0'] or ['T0', 'T1']. */
  heads: string[];
  /** "Firmware for this add-on" box for a unit whose boards aren't flashed yet. */
  flashBox?(unit: number): ReactNode;
  /** A unit's boards (name, flashed) for its row's "Boards:" line. */
  unitBoards?(unit: number): UnitBoard[];
  host: Host;
  onBack(): void;
  onNext(): void;
}) {
  return (
    <div className="cs">
      <div className="eyebrow">Accessories · 6 of 8</div>
      <h2>Accessories</h2>
      <p className="hint cs-lead">Add-on hardware that needs flashing or setting up. Add as many units as you have; each one’s boards are flashed here. Software a part needs comes with it.</p>

      <AccessoriesPanel host={props.host} state={props.addons} onState={props.onAddons} heads={props.heads} flashBox={props.flashBox} unitBoards={props.unitBoards} />
      <EmptyGroup name="Filament buffers" />
      <EmptyGroup name="Thermistor boards" />

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>
          ← Hardware
        </button>
        <button className="btn primary" onClick={props.onNext} data-tip="You can go on and flash a unit’s boards later; Klipper only connects to them once they run the same version.">
          Next: Extras &amp; settings →
        </button>
      </div>
    </div>
  );
}

/** Step 7 · inner step 7 · Extras & settings (Q529 = 1, mock-up `#extras`): everything that isn't add-on hardware. */
export function ExtrasStep(props: {
  addons: AddonState;
  onAddons(a: AddonState): void;
  /** Toolhead probes (the Beacon brings its plugin). */
  probes: (string | null)[];
  /** The motors' drivers (a library driver like the TMC4671 brings its plugin). */
  drivers?: string[];
  /** What the Pi runs (Moonraker's update manager), null while read. */
  components: string[] | null;
  /** TMC Autotune's motor list ('loading' while read). */
  autotune?: AutotuneDb | null | 'loading';
  host: Host;
  /** The printer's address (Mainsail UI restore). */
  address?: string;
  onBack(): void;
  onNext(): void;
}) {
  const plugins = willInstall(props.addons, props.probes, props.drivers);
  return (
    <div className="cs">
      <div className="eyebrow">Extras &amp; settings · 7 of 8</div>
      <h2>Extras &amp; settings</h2>
      <p className="hint cs-lead">Everything that isn’t add-on hardware: camera &amp; screen, your own macros and Mainsail settings, and anything else on this printer.</p>

      <ExtrasPanel
        host={props.host}
        state={props.addons}
        onState={props.onAddons}
        heads={props.probes.map((_, i) => `T${i}`)}
        components={props.components}
        plugins={plugins}
        autotune={props.autotune === 'loading' ? null : props.autotune}
        address={props.address}
      />

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>
          ← Accessories
        </button>
        <button className="btn primary" onClick={props.onNext}>
          Next: Summary →
        </button>
      </div>
    </div>
  );
}
