// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 5 · Builder (PROCESS.md): everything that goes onto the Pi (name, network, login, time zone).
 * The whole destination (boot from, disk layout, drive) is picked in step 6 Build & write (user 2026-12-06). Defaults come from this PC; secrets in profiles go to the OS keyring.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  ipInUseText,
  ROUTER_RESERVATION_NOTE,
  type IpInUse,
  builderErrors,
  defaultSettings,
  getPiModel,
  hostnameOk,
  type BuildSettings,
  type CommsSetup,
  type Profile,
} from '@r3dtech/core';
import type { Host, PcDefaults } from './host';
import type { OsSelectionResult } from './OsSelection';
import { STEP_COUNT, stepOf } from './steps';
import { Select } from './Select';

interface Props {
  host: Host;
  selection: OsSelectionResult;
  comms: CommsSetup;
  initial: BuildSettings | null;
  onBack(settings: BuildSettings | null): void;
  onNext(settings: BuildSettings): void;
}

export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange(v: boolean): void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`tsw${on ? ' on' : ''}`} onClick={() => onChange(!on)} />;
}

const TIMEZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
  } catch {
    return [];
  }
})();

/** mDNS check of <name>.local: free / taken / still checking. */
function useNameCheck(host: Host, name: string, ok: boolean) {
  const [state, setState] = useState<{ name: string; taken: string[] | null } | null>(null);
  useEffect(() => {
    if (!ok) return;
    let alive = true;
    const t = setTimeout(() => {
      host.pi.resolve(`${name}.local`).then(
        (ips) => alive && setState({ name, taken: ips }),
        () => alive && setState({ name, taken: [] }),
      );
    }, 500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [host, name, ok]);
  return state?.name === name ? state.taken : null;
}

export function BuilderStep({ host, selection, comms, initial, onBack, onNext }: Props) {
  const [pc, setPc] = useState<PcDefaults | null>(null);
  const [s, setS] = useState<BuildSettings | null>(initial);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<string>('');
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [tried, setTried] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  // Q298: what answers at the static IP (checked shortly after a valid address is typed)
  const [ipSeen, setIpSeen] = useState<{ ip: string; busy: boolean; r?: IpInUse } | null>(null);
  const release = selection.choice.release;

  useEffect(() => {
    let alive = true;
    void host.image.pcDefaults().then((d) => {
      if (!alive) return;
      setPc(d);
      setS((cur) => cur ?? defaultSettings({ timezone: d.timezone, locale: d.locale, sshKey: d.sshKeys[0]?.line }));
    });
    void host.image.profiles().then((p) => alive && setProfiles(p));
    return () => {
      alive = false;
    };
  }, [host]);

  const set = (p: Partial<BuildSettings>) => setS((x) => (x ? { ...x, ...p } : x));
  const errors = useMemo(() => (s ? builderErrors(s) : {}), [s]);
  const staticAddr = s?.staticIp && !(errors as Record<string, string>)['staticIp.address'] ? s.staticIp.address.trim().split('/')[0]! : '';
  useEffect(() => {
    if (!staticAddr || !host.pi.ipInUse) return setIpSeen(null);
    let live = true;
    const t = setTimeout(() => {
      setIpSeen({ ip: staticAddr, busy: true });
      host.pi.ipInUse!(staticAddr)
        .then((r) => live && setIpSeen({ ip: staticAddr, busy: false, r }))
        .catch(() => live && setIpSeen(null));
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [staticAddr, host]);
  const showErr = (k: string) => (tried || touched[k]) && (errors as Record<string, string | undefined>)[k];
  const touch = (k: string) => () => setTouched((t) => ({ ...t, [k]: true }));
  const taken = useNameCheck(host, s?.hostname ?? '', !!s && !errors.hostname);




  if (!s) return <section className="screen ib"><div className="hint">Reading this computer's settings…</div></section>;

  const blocker = Object.keys(errors).length ? 'Fix the fields marked in red first.' : null;
  const pi = getPiModel(selection.piId);

  function applyProfile(name: string) {
    setProfile(name);
    setSaved(null);
    const p = profiles.find((x) => x.name === name);
    if (p) setS((x) => ({ ...p.settings, hostname: x?.hostname ?? '' }));
    else if (pc) setS((x) => ({ ...defaultSettings({ timezone: pc.timezone, locale: pc.locale, sshKey: pc.sshKeys[0]?.line }), hostname: x?.hostname ?? '' }));
  }

  async function saveProfile() {
    if (!s || !saving?.trim()) return;
    const r = await host.image.saveProfile(saving.trim(), s);
    setProfiles(await host.image.profiles());
    setProfile(saving.trim());
    setSaved(r.keyring ? `Saved “${saving.trim()}”.` : `Saved “${saving.trim()}” without the passwords: this computer has no keyring.`);
    setSaving(null);
  }

  async function makeKey() {
    setKeyBusy(true);
    try {
      const r = await host.image.makeSshKey(s?.hostname ?? '');
      setPc((p) => (p ? { ...p, sshKeys: r.keys } : p));
      if (r.line) set({ sshKey: r.line });
      setKeyErr(null);
    } catch (e) {
      setKeyErr((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setKeyBusy(false);
    }
  }

  function next() {
    setTried(true);
    if (!blocker && s) onNext(s);
  }

  const keyChoice = pc?.sshKeys.find((k) => k.line === s.sshKey.trim());

  return (
    <section className="screen ib">
      <div className="eyebrow">
        Step {stepOf('builder').n} of {STEP_COUNT} · {selection.choice.entry.name} v{release?.version} · {pi.label}
      </div>
      <h1 className="title">{stepOf('builder').title}</h1>
      <p className="lead">These go into the image's boot partition and apply on first boot. Defaults come from this computer.</p>

      <div className="rowline profrow">
        <span className="lbl">Profile</span>
        <div className="seg" role="radiogroup" aria-label="Profile">
          {profiles.map((p) => (
            <button key={p.name} role="radio" aria-checked={profile === p.name} className={profile === p.name ? 'on' : ''} onClick={() => applyProfile(p.name)}>
              {p.name} (saved)
            </button>
          ))}
          <button role="radio" aria-checked={profile === ''} className={profile === '' ? 'on' : ''} onClick={() => applyProfile('')}>
            New profile
          </button>
        </div>
        {saving === null ? (
          <button className="btn sm" onClick={() => setSaving(profile || 'Workshop')}>
            Save as profile…
          </button>
        ) : (
          <>
            <input className="inp" autoFocus value={saving} aria-label="Profile name" placeholder="e.g. Workshop Wi-Fi + my key" onChange={(e) => setSaving(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void saveProfile()} />
            <button className="btn sm primary" disabled={!saving.trim()} onClick={() => void saveProfile()}>
              Save
            </button>
            <button className="btn sm" onClick={() => setSaving(null)}>
              Cancel
            </button>
          </>
        )}
        <span className="hint">{saved ?? 'Wi-Fi password and keys are stored in the system keyring'}</span>
      </div>

      <div className="form">
        <div className="panel sect">
          <h3>Printer</h3>
          <div className="field">
            <label htmlFor="b-host">Name (hostname)</label>
            <input
              id="b-host"
              className={`inp${showErr('hostname') ? ' bad' : ''}`}
              value={s.hostname}
              placeholder="kitchen-v4"
              spellCheck={false}
              autoComplete="off"
              data-tip={`Lowercase letters, digits and - only. This becomes ${s.hostname || 'name'}.local on your network.`}
              onBlur={touch('hostname')}
              onChange={(e) => set({ hostname: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })}
            />
            {showErr('hostname') ? (
              <div className="fe">{errors.hostname}</div>
            ) : !errors.hostname && taken ? (
              taken.length ? (
                <div className="fe">{s.hostname}.local is already on this network ({taken[0]}). Pick another name, or this Pi will clash with it.</div>
              ) : (
                <div className="ok">✓ {s.hostname}.local is free on this network</div>
              )
            ) : null}
          </div>
          <div className="two">
            <div className="field">
              <label htmlFor="b-user">Username</label>
              <input id="b-user" className="inp" value={s.username} disabled data-tip="RavenOS is set up for the user pi (every path assumes /home/pi)." />
            </div>
            <div className="field">
              <label htmlFor="b-tz">Time zone</label>
              <input id="b-tz" className={`inp${showErr('timezone') ? ' bad' : ''}`} list="b-tzlist" value={s.timezone} onBlur={touch('timezone')} onChange={(e) => set({ timezone: e.target.value })} />
              <datalist id="b-tzlist">
                {TIMEZONES.map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
              {showErr('timezone') && <div className="fe">{errors.timezone}</div>}
            </div>
          </div>
        </div>

        <div className="panel sect">
          <h3>
            Network <small>{s.ethernetOnly ? 'Ethernet' : `Wi-Fi · ${s.wifiCountry}`}</small>
          </h3>
          {!s.ethernetOnly && (
            <div className="two">
              <div className="field">
                <label htmlFor="b-ssid">Wi-Fi name</label>
                <input id="b-ssid" className={`inp${showErr('wifiSsid') ? ' bad' : ''}`} value={s.wifiSsid} spellCheck={false} autoComplete="off" onBlur={touch('wifiSsid')} onChange={(e) => set({ wifiSsid: e.target.value })} />
                {showErr('wifiSsid') && <div className="fe">{errors.wifiSsid}</div>}
              </div>
              <div className="field">
                <label htmlFor="b-wpw">Password</label>
                <input
                  id="b-wpw"
                  className={`inp${showErr('wifiPassword') ? ' bad' : ''}`}
                  type={showPw ? 'text' : 'password'}
                  value={s.wifiPassword}
                  autoComplete="off"
                  onBlur={touch('wifiPassword')}
                  onChange={(e) => set({ wifiPassword: e.target.value })}
                  onDoubleClick={() => setShowPw((v) => !v)}
                  data-tip="Double-click to show it. Leave empty for an open network."
                />
                {showErr('wifiPassword') && <div className="fe">{errors.wifiPassword}</div>}
              </div>
            </div>
          )}
          {/* Line 2: Country box, then each switch with its label beside it, level with the box (user 2026-12-06). */}
          <div className="netrow">
            {!s.ethernetOnly && (
              <div className="field cc">
                <label htmlFor="b-cc">Wi-Fi country</label>
                <input id="b-cc" className={`inp${showErr('wifiCountry') ? ' bad' : ''}`} value={s.wifiCountry} maxLength={2} onBlur={touch('wifiCountry')} onChange={(e) => set({ wifiCountry: e.target.value.toUpperCase() })} data-tip="Decides which Wi-Fi channels the Pi may use. From this computer's region." />
                {showErr('wifiCountry') && <div className="fe">{errors.wifiCountry}</div>}
              </div>
            )}
            <div className="swline">
              <span>Ethernet only (no Wi-Fi)</span>
              <Switch on={s.ethernetOnly} label="Ethernet only" onChange={(v) => set({ ethernetOnly: v })} />
            </div>
            <div className="swline">
              <span>Static IP</span>
              <Switch on={!!s.staticIp} label="Static IP" onChange={(v) => set({ staticIp: v ? { address: '', gateway: '', dns: '' } : null })} />
            </div>
          </div>
          {s.staticIp && (
            <div className="three-f">
              {(['address', 'gateway', 'dns'] as const).map((k) => (
                <div className="field" key={k}>
                  <label htmlFor={`b-ip-${k}`}>{k === 'address' ? 'Address' : k === 'gateway' ? 'Gateway' : 'DNS'}</label>
                  <input
                    id={`b-ip-${k}`}
                    className={`inp mono${showErr(`staticIp.${k}`) ? ' bad' : ''}`}
                    value={s.staticIp![k]}
                    placeholder={k === 'address' ? '192.168.0.50' : '192.168.0.1'}
                    data-tip={
                      k === 'address'
                        ? 'The address the Pi always keeps, outside your router’s automatic range. Just the address; the network size (/24 = 255.255.255.0, the usual home network) is added for you. Only type /16 etc. if your network differs.'
                        : k === 'gateway'
                          ? 'Your router’s address (Windows: “Default Gateway” in ipconfig).'
                          : 'Name servers, usually your router; more than one separated by commas, e.g. 192.168.0.1, 1.1.1.1.'
                    }
                    onBlur={touch(`staticIp.${k}`)}
                    onChange={(e) => set({ staticIp: { ...s.staticIp!, [k]: e.target.value } })}
                  />
                  {showErr(`staticIp.${k}`) && <div className="fe">{(errors as Record<string, string>)[`staticIp.${k}`]}</div>}
                </div>
              ))}
            </div>
          )}
          {s.staticIp && (() => {
            const note = ipSeen && !ipSeen.busy && ipSeen.r ? ipInUseText(ipSeen.r, ipSeen.ip, s.hostname) : null;
            return (
              <>
                {ipSeen?.busy && <div className="hint">Checking whether {ipSeen.ip} is free…</div>}
                {note && <div className={note.level === 'warn' ? 'warnbox' : 'infobox'}>{note.text}</div>}
                <div className="hint">{ROUTER_RESERVATION_NOTE}</div>
              </>
            );
          })()}
        </div>

        <div className="panel sect">
          <h3>Login</h3>
          <div className="field">
            <label htmlFor="b-key">SSH key {keyChoice ? '(found on this computer)' : ''}</label>
            {pc && pc.sshKeys.length > 0 && (
              <Select id="b-keysel" className="inp mono" style={{ marginBottom: '.5rem' }} value={keyChoice?.line ?? ''} onChange={(e) => set({ sshKey: e.target.value })} aria-label="SSH keys on this computer">
                {pc.sshKeys.map((k) => (
                  <option key={k.path} value={k.line}>
                    {k.line.split(' ')[0]} {k.line.split(' ')[1]?.slice(0, 12)}…{k.line.split(' ')[1]?.slice(-4)} {k.path}
                  </option>
                ))}
                <option value="">Another key (paste below)</option>
              </Select>
            )}
            {!keyChoice && (
              <input id="b-key" className={`inp mono${showErr('sshKey') ? ' bad' : ''}`} value={s.sshKey} placeholder="ssh-ed25519 AAAA… you@pc" spellCheck={false} onBlur={touch('sshKey')} onChange={(e) => set({ sshKey: e.target.value })} />
            )}
            {showErr('sshKey') && <div className="fe">{errors.sshKey}</div>}
            <div className="fh keyrow">
              <span>
                Lets this computer log in to the printer safely without typing a password. Keep it on this PC.{' '}
                <span
                  className="tipq"
                  data-tip={`An SSH key is a pair of files: a private one that stays on this computer and a public one that goes on the printer. With it, you log in with ssh pi@${s.hostname || 'name'}.local and no password. "Make a new key" creates one for this printer and fills it in here.`}
                >
                  ⓘ
                </span>
              </span>
              <button className="btn sm" disabled={keyBusy || !hostnameOk(s.hostname)} data-tip={hostnameOk(s.hostname) ? undefined : 'Give the printer a name first (Name, above): the key is made for that printer.'} onClick={() => void makeKey()}>
                {keyBusy ? 'Making the key…' : 'Make a new key for this printer'}
              </button>
            </div>
            {keyErr && <div className="fe">{keyErr}</div>}
          </div>
          <div className="toggle">
            Password login
            <Switch on={s.passwordLogin} label="Password login" onChange={(v) => set({ passwordLogin: v })} />
          </div>
          {s.passwordLogin && (
            <div className="field">
              <label htmlFor="b-pw">Password for {s.username}</label>
              <input id="b-pw" className={`inp${showErr('password') ? ' bad' : ''}`} type="password" value={s.password} autoComplete="new-password" onBlur={touch('password')} onChange={(e) => set({ password: e.target.value })} />
              {showErr('password') && <div className="fe">{errors.password}</div>}
            </div>
          )}
          <div className="toggle">
            Pair with this app after first boot
            <Switch on={s.pairing} label="Pair with this app" onChange={(v) => set({ pairing: v })} />
          </div>
        </div>
      </div>

      <div className="navrow">
        <button className="btn" onClick={() => onBack(s)}>
          ← Back
        </button>
        <span className="navright">
          {tried && blocker && <span className="hint">{blocker}</span>}
          <button className="btn primary" onClick={next}>
            Next: Build &amp; write →
          </button>
        </span>
      </div>

    </section>
  );
}
