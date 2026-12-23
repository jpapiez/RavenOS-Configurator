// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useState } from 'react';
import { setShowWelcomeOnStart, showWelcomeOnStart } from './steps';
import r3dLogo from './assets/raven-logo-r-green.png';
import klipperLogo from './assets/klipper-logo.png';
import ratRigLogo from './assets/brands/rat-rig.png';
import piLogo from './assets/raspberry-pi.svg';
import crowsnestLogo from './assets/crowsnest-logo.png';
import beaconLogo from './assets/beacon-logo.png';
import ksLogo from './assets/screens/klipperscreen-logo.svg';
import kalicoLogo from './assets/kalico-big.png';
import bttLogo from './assets/bigtreetech.png';
import mainsailLogo from './assets/mainsail-logo.svg';

/** Welcome (DESIGN §2 step 0b). Texts are a first draft for the user to reword. */
const THANKS: { name: string; what: string; logo?: string; mono?: string; light?: boolean }[] = [
  { name: 'Klipper', what: 'the firmware every printer here runs on', logo: klipperLogo },
  { name: 'Rat Rig', what: 'printers, and the community behind them', logo: ratRigLogo, light: true },
  { name: 'Kalico', what: 'a Klipper fork whose ideas we learn from', logo: kalicoLogo },
  { name: 'Mainsail', what: 'the web interface RavenOS builds in', logo: mainsailLogo },
  { name: 'Moonraker', what: 'the API between Klipper, the web interface and this app; update manager', mono: 'Mr' },
  { name: 'Katapult', what: 'the bootloader that flashes boards over CAN', mono: 'K' },
  { name: 'Raspberry Pi OS', what: 'the system under it all', logo: piLogo },
  { name: 'Crowsnest', what: 'the camera service', logo: crowsnestLogo },
  { name: 'KlipperScreen', what: 'the touch screen', logo: ksLogo },
  { name: 'BIGTREETECH', what: 'boards and the ViViD MMS plugin', logo: bttLogo },
  { name: 'Beacon', what: 'the probe and its Klipper plugin', logo: beaconLogo, light: true },
  { name: 'Every contributor', what: 'who shares a printer, a board, a fix or a test report', mono: '♥' },
];

const WAYS = ['Add your printer', 'Add a board', 'Test on your hardware', 'Translate', 'Write docs', 'Code'];

export function Welcome({ onStart }: { onStart(): void }) {
  const [showOnStart, setShowOnStart] = useState(showWelcomeOnStart);
  return (
    <section className="screen">
      <div className="eyebrow">Welcome</div>
      <h1 className="title">RavenOS</h1>
      <p className="wl-slogan" data-tip="Everyone else does it the complicated way. This app is our answer to that.">“Why make it easy if it can be done complicated?”</p>
      <p className="lead">
        From a blank SD card to your first print: one free app that installs, connects, configures and flashes a Klipper printer. Any brand, any board.
      </p>

      <div className="panel wl-hero">
        <img src={r3dLogo} alt="" />
        <div>
          <h2>Free, open source, made by the community, for the community</h2>
          <p>
            RavenOS is not for sale and never will be. No account, no subscription, nothing locked. The code is open: read it, change it,
            share it, and send your improvements back.
          </p>
          <div className="wl-facts">
            <span className="tag g">Free</span>
            <span className="tag g">Open source</span>
            <span className="tag" data-tip="Every brand is equal in the printer library. Options are only greyed out for a real reason, always shown.">
              Every brand equal ⓘ
            </span>
            <span className="tag">Linux · Windows (macOS later)</span>
            <span className="tag" data-tip="The same licence as Klipper.">Licence: GPL-3.0 ⓘ</span>
          </div>
        </div>
      </div>

      <div className="wl-cols">
        <div className="panel">
          <h3>Why we made it</h3>
          <p>
            Setting up a Klipper printer means juggling an imager, SSH, firmware you build by hand, DFU jumpers and config files copied from forums.
            Every printer, every board and every update brings the same steps back, and one small mistake costs an evening.
          </p>
          <p>
            We wanted <b>one place</b> that does all of it, the same way every time, and explains what it does while it does it.
          </p>
        </div>
        <div className="panel">
          <h3>What it does</h3>
          <ul>
            <li><b>Prepares the Pi:</b> picks the right OS for your Pi, adds your Wi-Fi and settings, writes the card.</li>
            <li><b>Connects by itself:</b> no IP to type, no hotspot.</li>
            <li><b>Configures the printer:</b> boards, toolheads, probe, MMU, add-ons.</li>
            <li><b>Flashes every board</b> and checks it, then backs up the working printer to your PC.</li>
          </ul>
        </div>
      </div>

      <div className="panel wl-thanks">
        <h3>Thank you</h3>
        <p className="sub">This project stands on the work of many people. None of it would exist without these projects and everyone who contributes to them:</p>
        <div className="wl-grid">
          {THANKS.map((t) => (
            <div className="wl-p" key={t.name}>
              <span className={`lg${t.light ? ' light' : ''}`}>{t.logo ? <img src={t.logo} alt="" /> : t.mono}</span>
              <div>
                <b>{t.name}</b>
                <span>{t.what}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="panel wl-join">
        <h3>Join us</h3>
        <p>
          This is a community project and there's room for you. You don't need to write code to help: a printer definition, a board, a test on your
          machine or a better sentence all count. If you'd like to work on it with us, say hello on GitHub.
        </p>
        <div className="wl-ways">
          {WAYS.map((w) => (
            <span className="tag" key={w}>{w}</span>
          ))}
          <span className="tag wl-git" data-tip="github.com/Raven3DTech: the repositories are private for now and go public at the first release.">
            GitHub: Raven3DTech ⓘ
          </span>
        </div>
      </div>

      <div className="navrow">
        <label className="chk">
          <input
            type="checkbox"
            checked={showOnStart}
            onChange={(e) => {
              setShowOnStart(e.target.checked);
              setShowWelcomeOnStart(e.target.checked);
            }}
          />
          Show this screen when the app starts
        </label>
        <button className="btn primary" onClick={onStart}>Get started: choose your OS →</button>
      </div>
    </section>
  );
}
