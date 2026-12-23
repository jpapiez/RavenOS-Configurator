// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useRef, useState } from 'react';
import { defaultSettings, DEFAULT_COMMS, DEFAULT_DISPLAY, DEFAULT_WEB_UI, type DisplayChoice, type WebUiId, PI_MODELS, defaultChoice, evaluateChoices, type BuildSettings, type Channel, type CommsSetup, type Drive, type Manifest, type PiModelId } from '@r3dtech/core';
import type { Host, OpenLink } from './host';
import { FirstBoot, type Connected } from './FirstBoot';
import { OsSelection, type OsSelectionResult } from './OsSelection';
import { InterfaceStep } from './InterfaceStep';
import { CommsStep } from './CommsStep';
import { ScreenStep } from './ScreenStep';
import { BuilderStep } from './BuilderStep';
import { WriteStep } from './WriteStep';
import { DestinationStep } from './DestinationStep';
import { Updates } from './Updates';
import { Done } from './Done';
import { Configure } from './Configure';
import { Welcome } from './Welcome';
import { AdminPasswordBox } from './AdminPasswordBox';
import { AppUpdateBar, AppVersion, useAppUpdate } from './AppUpdate';
import { FlashBar, FlashDialog, useFlashNotice } from './FlashNotice';
import { buildQuestion, type BuildRecord } from './build-record';
import { STEPS, STEP_COUNT, neighbour, showWelcomeOnStart, stepOf, type ScreenId } from './steps';
import wordmark from './assets/ravenos-logo-white.svg';
import { DISCORD } from './links';

/**
 * Browser preview: ?pi=pi3&channel=beta opens step 1 in that state; ?screen=<id> opens a screen (for screenshots and reviews).
 * ?name=<hostname> fills step 5's printer name (until Connection & Login passes it on). The desktop app takes only screen + name
 * (set by R3DTECH_SCREEN / R3DTECH_NAME for screenshots).
 */
function previewParams(host: Host): { startPi?: PiModelId; startChannel?: Channel; screen?: ScreenId; name?: string } {
  const q = new URLSearchParams(window.location.search);
  const name = q.get('name') ?? undefined;
  if (host.kind !== 'web') return { screen: STEPS.find((s) => s.id === q.get('screen'))?.id, name };
  const pi = PI_MODELS.find((m) => m.id === q.get('pi'))?.id;
  const ch = q.get('channel');
  const sc = STEPS.find((s) => s.id === q.get('screen'))?.id ?? (pi || ch ? 'os' : undefined);
  return { startPi: pi, startChannel: ch === 'beta' || ch === 'stable' ? ch : undefined, screen: sc, name };
}

/** Below the steps (user 2026-12-19). Not online yet: "Coming soon" only; give them a link when they are. */
const MORE = [
  { name: 'Documentation', icon: 'M12 6.5C10 5 7 4.5 3.5 5v13.5c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zm0 0V20' },
  { name: 'How-to videos', icon: 'M3.5 5.5h17v13h-17zM10 9v6l5-3z' },
];

export function App({ host }: { host: Host }) {
  const [preview] = useState(() => previewParams(host));
  const [screen, setScreen] = useState<ScreenId>(() => preview.screen ?? (showWelcomeOnStart() ? 'welcome' : 'os'));
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<OsSelectionResult | null>(null);
  const [connected, setConnected] = useState<Connected | null>(null);
  // Steps 2–5: kept here so going back and forth keeps every answer.
  const [display, setDisplay] = useState<DisplayChoice>(DEFAULT_DISPLAY);
  const [webUi, setWebUi] = useState<WebUiId>(DEFAULT_WEB_UI);
  const [comms, setComms] = useState<CommsSetup>(DEFAULT_COMMS);
  const [settings, setSettings] = useState<BuildSettings | null>(null);
  const [drive, setDrive] = useState<Drive | null>(null);
  // Step 6: false = Destination (pick the drive), true = writing it (after the Erase dialog).
  const [writing, setWriting] = useState(false);
  // Q15: the saved build, offered on start ("Continue the build for …?"). 'ask' = still looking, null = nothing to offer.
  // Screenshot sessions that open straight on a later step (?screen=builder) neither ask nor save.
  const jumped = (!!preview.screen && preview.screen !== 'os' && preview.screen !== 'welcome');
  const [resume, setResume] = useState<BuildRecord | null | 'ask'>(() => (jumped ? null : 'ask'));
  const autoRan = useRef(false); // Q327: step 10 already ran by itself this session
  const linked = useRef(false); // opened from Mainsail's "Configurator": no "Continue the build?" question on top of step 9
  // User 2026-12-12: "Start a new build" = a new setup; step 9 must not pick up settings saved by an earlier build. Only "Continue →" restores them.
  const continued = useRef(false);

  useEffect(() => {
    host.loadManifest().then(setManifest, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [host]);

  // Q42: "Configurator" in a printer's Mainsail sidebar opens this app on step 9 with that printer and its saved settings.
  const [linkMsg, setLinkMsg] = useState<string | null>(null);
  useEffect(() => {
    const links = host.links;
    if (!links) return;
    const open = async (l: OpenLink) => {
      const label = l.name || l.host;
      setLinkMsg(`Connecting to ${label}…`);
      try {
        const { summary } = await host.pi.connect(l.host);
        const printer = await host.pi.savePrinter({ name: summary.hostname ?? label, address: l.host, piModel: summary.piModel, os: summary.os });
        linked.current = true;
        setResume(null);
        setConnected({ printer, summary });
        setScreen('config');
        setLinkMsg(null);
      } catch (e) {
        setLinkMsg(`Couldn’t reach ${label} from this PC: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    void links.initial().then((l) => l && open(l));
    return links.on((l) => void open(l));
  }, [host]);

  useEffect(() => {
    if (resume !== 'ask') return;
    host.builds.latest().then(
      (r) => setResume(r && r.selection && !linked.current ? r : null),
      () => setResume(null),
    );
  }, [host]); // eslint-disable-line react-hooks/exhaustive-deps

  function continueBuild(r: BuildRecord) {
    continued.current = true;
    setSelection(r.selection);
    setComms(r.comms);
    setWebUi(DEFAULT_WEB_UI); // older records may hold 'fluidd' (dropped, Q49)
    // records from before Q296 have no timelapse; older ones may hold 'helixscreen' (removed, Q321) → KlipperScreen
    const d = { ...DEFAULT_DISPLAY, ...r.display };
    setDisplay((d.screen as string) === 'helixscreen' ? { ...d, screen: 'klipperscreen' } : d);
    setSettings(r.settings);
    setConnected(r.connected);
    setDrive(null);
    setWriting(false); // step 6 reopens on the Destination: the drive is picked again
    const sc = STEPS.find((x) => x.id === r.screen)?.id ?? 'os';
    setScreen(sc === 'write' && !r.settings ? 'builder' : sc);
    setResume(null);
  }

  // Q15: saved after every step (and every answer kept here). Not while the question is open, not in screenshot jumps, not before step 1.
  useEffect(() => {
    if (resume !== null || jumped || !selection) return;
    const r: BuildRecord = { v: 1, screen, selection, comms, webUi, display, settings, connected, finished: screen === 'done' };
    host.builds.save(r).catch(() => {});
  }, [screen, selection, comms, webUi, display, settings, connected, resume]); // eslint-disable-line react-hooks/exhaustive-deps

  // Screenshots/reviews (?screen=builder): steps 2–3 need an OS, so take step 1's default for the chosen Pi.
  useEffect(() => {
    if (!manifest || selection || !preview.screen || ['welcome', 'os'].includes(preview.screen)) return;
    const piId = preview.startPi ?? 'pi5';
    const channel = preview.startChannel ?? 'stable';
    const choice = defaultChoice(evaluateChoices(manifest, piId, channel));
    if (choice) setSelection({ piId, channel, choice });
  }, [manifest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Screenshots/reviews (?screen=write) open the Destination with default settings.
  // Step 4's screen + camera always win: going back to step 4 via the sidebar and changing them must reach the build.
  const baseSettings = settings ?? (preview.screen === 'write' ? { ...defaultSettings({ timezone: 'Australia/Sydney', locale: 'en_AU' }), hostname: preview.name ?? 'my-printer' } : null);
  const writeSettings = baseSettings && { ...baseSettings, ...display };

  // Run 5 bug: a finished write kept `writing` set, so coming back to step 6 (Back from First boot or the sidebar)
  // mounted the WriteStep again and started a second write on the ejected drive. Leaving step 6 after a finished
  // write reopens it on the Destination: the drive is picked again before anything is written.
  const writeFinished = useRef(false);
  useEffect(() => {
    if (screen === 'write' || !writeFinished.current) return;
    writeFinished.current = false;
    setWriting(false);
  }, [screen]);

  const step = stepOf(screen);
  const current = step.n;

  // Q101: "Your boards need flashing" from the connected printer, over whatever screen is open (preview: ?flashnotice=<state>).
  const appUpdate = useAppUpdate(host.appUpdate);
  const flash = useFlashNotice(host, connected?.printer.address ?? (host.kind === 'web' ? 'preview' : undefined));

  // Narrow screens show the steps as a scrolling bar (DESIGN §5.1): keep the current step in view; new screens start at the top.
  useEffect(() => {
    const act = document.querySelector<HTMLElement>('.navbtn.active');
    const bar = act?.closest('nav');
    if (act && bar) bar.scrollLeft = act.offsetLeft - (bar.clientWidth - act.offsetWidth) / 2;
    document.querySelector('.content')?.scrollTo(0, 0);
  }, [screen]);

  // Steps after 1 open once an OS is chosen (preview: always, so every screen can be shown).
  // Build & write opens once Connection & Login is filled in.
  // A12: a connected printer (e.g. opened from Mainsail's "Configurator") opens steps 8–10 without an OS pick, so a
  // returning user can update RavenOS. Step 10 doesn't run by itself then (auto is off when linked).
  const LIVE_STEPS: ScreenId[] = ['updates', 'config', 'done'];
  const reachable = (id: ScreenId) =>
    id === 'welcome' || id === 'os' || (connected !== null && LIVE_STEPS.includes(id)) ||
    (id === 'write' ? (settings !== null && selection !== null) || preview.screen !== undefined : selection !== null || preview.screen !== undefined);
  const go = (dir: 1 | -1) => {
    const n = neighbour(screen, dir);
    if (n) setScreen(n);
  };

  return (
    <div className="frame-root">
      <div className="glow" />
      <div className="app">
        <aside>
          <div className="brand">
            <img className="wordmark" src={wordmark} alt="RavenOS" />
            <span className="claim">MAKE - IT - HAPPEN</span>
          </div>
          <nav>
            {STEPS.map((s) => {
              const ok = reachable(s.id);
              const cls = ['navbtn', s.id === screen && 'active', s.n > 0 && s.n < current && 'done'].filter(Boolean).join(' ');
              return (
                <div key={s.id} data-tip={ok || (s.id === 'write' && selection) ? undefined : 'Choose your OS in step 1 first'}>
                  <button className={cls} disabled={!ok} onClick={() => setScreen(s.id)} data-tip={s.id === 'write' && !ok && selection ? 'Opens from Connection & Login: Next' : undefined}>
                    <span className="step-n">{s.n === 0 ? 'i' : s.n < current ? '✓' : s.n}</span>
                    <span className="label">
                      {s.name}
                      <span className="sub">{s.sub}</span>
                    </span>
                  </button>
                </div>
              );
            })}
            <div className="navmore">
              {MORE.map((m) => (
                <div key={m.name} className="navbtn" aria-disabled="true">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d={m.icon} /></svg>
                  <span className="label">
                    {m.name}
                    <span className="sub">Coming soon</span>
                  </span>
                </div>
              ))}
              <a className="navbtn" href="https://github.com/Raven3DTech" target="_blank" rel="noreferrer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" /></svg>
                <span className="label">
                  GitHub
                  <span className="sub">Raven3DTech</span>
                </span>
              </a>
              <a className="navbtn" href={DISCORD} target="_blank" rel="noreferrer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-4 4v-4H4z" /></svg>
                <span className="label">
                  Ask on Discord
                  <span className="sub">Help and ideas</span>
                </span>
              </a>
            </div>
          </nav>
          <AppVersion u={appUpdate} label={host.platformLabel} />
        </aside>

        <main>
          <header>
            <span className="crumb">
              {current === 0 ? <b>Welcome</b> : <>Step {current} of {STEP_COUNT} · <b>{step.title}</b></>}
            </span>
          </header>
          <div className="content">
            {error && <div className="warnbox">Couldn't read the image list: {error}</div>}
            {linkMsg && <div className="warnbox">{linkMsg}</div>}
            <AppUpdateBar u={appUpdate} />
            <FlashBar s={flash} />


            {screen === 'welcome' && <Welcome onStart={() => setScreen('os')} />}

            {screen === 'os' && manifest && (
              <OsSelection
                host={host}
                manifest={manifest}
                initial={selection}
                startPi={preview.startPi}
                startChannel={preview.startChannel}
                onBack={() => setScreen('welcome')}
                onNext={(r) => {
                  setSelection(r);
                  setScreen('comms');
                }}
              />
            )}

            {screen === 'interface' && (
              <InterfaceStep
                selection={selection}
                initial={webUi}
                onBack={() => setScreen('comms')}
                onNext={(u) => {
                  setWebUi(u);
                  setScreen('screen');
                }}
              />
            )}

            {screen === 'screen' && (
              <ScreenStep
                selection={selection}
                webUi={webUi}
                initial={display}
                onBack={() => setScreen('interface')}
                onNext={(d) => {
                  setDisplay(d);
                  setScreen('builder');
                }}
              />
            )}

            {screen === 'comms' && (
              <CommsStep
                selection={selection}
                initial={comms}
                onBack={() => setScreen('os')}
                onNext={(c) => {
                  setComms(c);
                  setScreen('interface');
                }}
              />
            )}

            {screen === 'builder' && selection && (
              <BuilderStep
                host={host}
                selection={selection}
                comms={comms}
                initial={settings}
                onBack={(st) => {
                  if (st) setSettings(st);
                  setScreen('screen');
                }}
                onNext={(st) => {
                  // Screen + camera come from step 4, not the Builder.
                  setSettings({ ...st, ...display });
                  setWriting(false);
                  setScreen('write');
                }}
              />
            )}
            {screen === 'builder' && !selection && <div className="warnbox">Choose your OS in step 1 first.</div>}

            {/* Step 6: Destination first (boot from, disk layout, drive, Erase dialog), then the write itself. */}
            {screen === 'write' && selection && writeSettings && !(writing && drive) && (
              <DestinationStep
                host={host}
                selection={selection}
                settings={writeSettings}
                initialDevice={drive?.device}
                onBack={(st) => {
                  setSettings(st);
                  setScreen('builder');
                }}
                onGo={(st, d) => {
                  setSettings(st);
                  setDrive(d);
                  setWriting(true);
                }}
              />
            )}
            {screen === 'write' && selection && settings && drive && writing && (
              <WriteStep host={host} selection={selection} comms={comms} settings={{ ...settings, ...display }} drive={drive} webUi={webUi} onBack={() => setWriting(false)} onFinished={() => (writeFinished.current = true)} onNext={() => setScreen('boot')} />
            )}
            {screen === 'write' && !(selection && writeSettings) && <div className="warnbox">Fill in Connection &amp; Login (step {stepOf('builder').n}) first.</div>}

            {screen === 'boot' && (
              <FirstBoot
                host={host}
                name={preview.name ?? settings?.hostname}
                staticIp={settings?.staticIp?.address || undefined}
                initial={connected}
                piId={selection?.piId}
                bootFrom={settings?.boot}
                onBack={() => go(-1)}
                onNext={(c) => {
                  setConnected(c);
                  setScreen('updates');
                }}
              />
            )}

            {/* opened from a printer link (no OS pick): step 7 isn't reachable, so no Back button */}
            {screen === 'updates' && <Updates host={host} connected={connected} webUi={webUi} onBack={neighbour('updates', -1) && reachable(neighbour('updates', -1)!) ? () => go(-1) : undefined} onNext={() => go(1)} />}

            {screen === 'config' && <Configure key={connected?.printer.id ?? 'none'} host={host} connected={connected} onBack={() => go(-1)} onNext={() => go(1)} onRebuild={() => setScreen('os')} newInstall={!linked.current && !!settings} freshBuild={!linked.current && !continued.current && !!settings} />}

            {screen === 'done' && (
              <Done
                host={host}
                connected={connected}
                webUi={webUi}
                onBack={() => go(-1)}
                onFlash={() => setScreen('config')}
                // Q327: built and written by this app (not opened from Mainsail's link) = a new install, which runs by itself once
                auto={!linked.current && !!settings && !autoRan.current}
                onAutoStarted={() => (autoRan.current = true)}
              />
            )}

          </div>
        </main>
      </div>
      <FlashDialog s={flash} />
      <AdminPasswordBox bridge={window.r3dtech} demo={pwDemo()} />
      {resume && resume !== 'ask' && <ResumeDialog r={resume} onContinue={() => continueBuild(resume)} onNew={() => setResume(null)} />}
    </div>
  );
}

/** Browser preview: ?pwbox=1 (or =wrong) shows the admin password box. */
function pwDemo() {
  const v = new URLSearchParams(location.search).get('pwbox');
  return v ? { id: 0, reason: 'Writing JMicron Tech 128 GB (/dev/sdd) needs this computer’s admin password.', error: v === 'wrong' ? 'Wrong password. Try again.' : undefined } : undefined;
}

/** Q15: offered on start when the last build wasn't finished. */
function ResumeDialog({ r, onContinue, onNew }: { r: BuildRecord; onContinue(): void; onNew(): void }) {
  const st = STEPS.find((x) => x.id === r.screen);
  const when = r.savedAt ? new Date(r.savedAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const noPw = r.settings && ((!r.settings.ethernetOnly && !r.settings.wifiPassword) || (r.settings.passwordLogin && !r.settings.password));
  return (
    <div className="modal">
      <div className="panel box" role="dialog" aria-labelledby="resume-t">
        <h2 id="resume-t">{buildQuestion(r)}</h2>
        <p>You stopped at <b>step {st?.n ?? 1} · {st?.title ?? 'OS selection'}</b>{when ? <> on {when}</> : null}. Every answer is kept; you can still change any of them.</p>
        {r.screen === 'write' && <p className="hint">Step 6 opens on the drive list: pick the drive again before anything is written.</p>}
        {noPw && <p className="hint">A password couldn’t be kept on this computer: Connection &amp; Login asks for it again.</p>}
        <div className="navrow">
          <button className="btn" onClick={onNew}>Start a new build</button>
          <button className="btn primary" onClick={onContinue}>Continue →</button>
        </div>
      </div>
    </div>
  );
}
