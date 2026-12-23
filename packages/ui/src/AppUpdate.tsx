// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * The app's own updates (L6, docs/design-l6-app-updater.md): one line at the top when a newer version is out, and the
 * version + the update ring at the foot of the sidebar. Nothing is downloaded before Install is pressed.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AppRelease } from '@r3dtech/core';
import type { AppUpdateAccess, AppUpdateStep } from './host';
import { onPrivacy, privacyOn, setPrivacy } from './privacy';

export interface AppUpdateState {
  version: string;
  release: AppRelease | null;
  /** answer to "Check for updates" */
  answer: string;
  checking: boolean;
  hidden: boolean;
  step: AppUpdateStep | null;
  error: string;
  blocked: string | null;
  check(): void;
  later(): void;
  install(): void;
  cancel(): void;
  page(): void;
}

const ANSWER = { newest: 'You have the newest version', none: 'No release published yet', offline: 'No connection to GitHub' } as const;

export function useAppUpdate(access: AppUpdateAccess | undefined): AppUpdateState | null {
  const [version, setVersion] = useState('');
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [answer, setAnswer] = useState('');
  const [checking, setChecking] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [step, setStep] = useState<AppUpdateStep | null>(null);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);

  const look = async (asked: boolean) => {
    if (!access) return;
    setChecking(asked);
    const r = await access.check().catch(() => ({ state: 'offline' }) as const);
    setChecking(false);
    if (r.state === 'newer') {
      setRelease(r.release);
      setAnswer(`${r.release.version} is available`);
      if (asked) setHidden(false);
    } else if (asked) {
      setAnswer(ANSWER[r.state]);
      if (r.state === 'newest') setRelease(null);
    }
  };
  useEffect(() => {
    if (!access) return;
    void access.version().then(setVersion);
    const t = setTimeout(() => void look(false), 4000);
    const off = access.on(setStep);
    return () => {
      clearTimeout(t);
      off();
    };
  }, [access]);

  // Why Install can't run right now; asked again while the line is on screen.
  const showing = !!release && !hidden && !step;
  useEffect(() => {
    if (!access || !showing) return;
    const ask = () => void access.blocked().then(setBlocked, () => {});
    ask();
    const t = setInterval(ask, 2000);
    return () => clearInterval(t);
  }, [access, showing]);

  if (!access) return null;
  return {
    version, release, answer, checking, hidden, step, error, blocked,
    check: () => void look(true),
    later: () => setHidden(true),
    install: () => {
      setError('');
      setStep({ step: 'download', pct: 0 });
      access.install().catch((e: unknown) => {
        setStep(null);
        // Electron puts "Error invoking remote method '…': Error: " in front of our own text
        setError(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
      });
    },
    cancel: () => void access.cancel(),
    page: () => void access.page(),
  };
}

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
};

export function AppUpdateBar({ u }: { u: AppUpdateState | null }) {
  const [notes, setNotes] = useState(false);
  const [sure, setSure] = useState(false);
  if (!u?.release || u.hidden) return null;
  const r = u.release;
  const date = day(r.date);
  return (
    <div className="appupd">
      <div className="au-line">
        <span className="au-text">
          <b>RavenOS {r.version} is available</b>
          {date && ` (${date})`}
          {!u.step && u.blocked && <span className="au-why">{u.blocked}</span>}
        </span>
        {u.step?.step === 'download' && (
          <>
            <progress max={100} value={u.step.pct} aria-label="Download" />
            <span className="au-pct">{u.step.pct} %</span>
            <button className="btn sm" onClick={u.cancel}>Cancel</button>
          </>
        )}
        {u.step?.step === 'install' && <span className="au-pct">Installing. RavenOS closes and starts again.</span>}
        {!u.step && (
          <>
            <button className="btn sm" aria-expanded={notes} onClick={() => setNotes(!notes)}>What’s new</button>
            {r.file || u.blocked ? (
              <button className="btn sm primary" disabled={!!u.blocked || sure} onClick={() => setSure(true)}>Install</button>
            ) : (
              <button className="btn sm primary" onClick={u.page}>Open the release page</button>
            )}
            <button className="btn sm" onClick={u.later}>Later</button>
          </>
        )}
      </div>
      {sure && !u.step && !u.blocked && (
        <div className="au-line au-sure">
          <span className="au-text">RavenOS closes and starts again. Your printer setup is kept; choices in steps 1 to 6 that aren’t written to a drive yet are lost.</span>
          <button className="btn sm primary" onClick={() => { setSure(false); u.install(); }}>Install now</button>
          <button className="btn sm" onClick={() => setSure(false)}>Cancel</button>
        </div>
      )}
      {u.error && (
        <div className="au-line au-err">
          <span className="au-text">{u.error}</span>
          <button className="btn sm" onClick={u.page}>Open the release page</button>
        </div>
      )}
      {notes && <div className="au-notes">{r.notes || 'No release notes.'}</div>}
    </div>
  );
}

/**
 * Foot of the sidebar, one line (user 2026-12-19): version, then a ring that checks for updates when pressed. It pulses
 * while a newer version is out. The answer stands in the line for a few seconds.
 */
export function AppVersion({ u, label }: { u: AppUpdateState | null; label: string }) {
  const [asked, setAsked] = useState(false);
  const checking = !!u?.checking;
  useEffect(() => {
    if (!asked || checking) return;
    const t = setTimeout(() => setAsked(false), 5000);
    return () => clearTimeout(t);
  }, [asked, checking]);
  const blur = useSyncExternalStore(onPrivacy, privacyOn);
  const tip = u?.release ? 'Updates available' : 'Check for updates';
  return (
    <div className="sidefoot">
      <span className="sf-text" role="status">
        {asked && u ? (checking ? 'Checking…' : u.answer) : `${u?.version ? `v${u.version} · ` : ''}${label}`}
      </span>
      <button
        className={`blurbtn${blur ? ' on' : ''}`}
        aria-pressed={blur}
        aria-label="Blur private info"
        data-tip={blur ? 'Private info is blurred. Click to show it again.' : 'Blur IP addresses, the Wi-Fi name and passwords, for filming or screenshots.'}
        onClick={() => setPrivacy(!blur)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M2.5 12C5 7.5 8.5 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-6 6.5-9.5 6.5S5 16.5 2.5 12z" />
          <circle cx="12" cy="12" r="2.8" />
          {blur && <path d="M4 20L20 4" />}
        </svg>
      </button>
      {u && (
        <button
          className={`updring${u.release ? ' has' : ''}${checking ? ' busy' : ''}`}
          aria-label={tip}
          data-tip={tip}
          disabled={checking}
          onClick={() => {
            setAsked(true);
            u.check();
          }}
        />
      )}
    </div>
  );
}
