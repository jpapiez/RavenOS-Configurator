// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 6 · Build & write, part 1 · Destination (PROCESS.md, user 2026-12-06): boot from, disk layout and the drive,
 * then the Erase dialog. Moved here from the Builder: picking the drive sits right next to erasing it.
 */
import { useEffect, useRef, useState } from 'react';
import { bootOptions, driveHint, driveKind, driveRows, fmtBytes, getPiModel, layoutOptions, type BuildSettings, type Drive } from '@r3dtech/core';
import type { BackupEvent, BackupKind, DriveBackupResult, Host } from './host';
import type { OsSelectionResult } from './OsSelection';
import { STEP_COUNT, stepOf } from './steps';
import { EmmcGuide } from './EmmcGuide';

interface Props {
  host: Host;
  selection: OsSelectionResult;
  settings: BuildSettings;
  /** The drive picked last time (device path). */
  initialDevice?: string;
  onBack(settings: BuildSettings): void;
  /** After the Erase dialog: settings with boot + layout, and the drive. */
  onGo(settings: BuildSettings, drive: Drive): void;
}

export function DestinationStep({ host, selection, settings, initialDevice, onBack, onGo }: Props) {
  const [s, setS] = useState<BuildSettings>(settings);
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [driveErr, setDriveErr] = useState<string | null>(null);
  const [device, setDevice] = useState<string | undefined>(initialDevice);
  const [erase, setErase] = useState<Drive | null>(null);
  const [tried, setTried] = useState(false);
  const release = selection.choice.release;
  const set = (p: Partial<BuildSettings>) => setS((x) => ({ ...x, ...p }));

  // The drive list: now, every 3 s (plugged in / out), and on Refresh.
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    const load = () =>
      host.image.drives().then(
        (d) => {
          if (!alive) return;
          setDrives(d);
          setDriveErr(null);
        },
        (e: unknown) => alive && setDriveErr(e instanceof Error ? e.message : String(e)),
      );
    refresh.current = () => void load();
    void load();
    const t = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [host]);

  const boots = bootOptions(selection.piId);
  const layouts = layoutOptions(selection.piId, release?.features ?? []);
  const rows = drives ? driveRows(drives, s.boot, s.layout) : [];
  const picked = rows.find((r) => r.drive.device === device && r.fits);

  // Keep choices valid when the Pi or image changes (a greyed card can't stay picked).
  useEffect(() => {
    if (!boots.find((b) => b.id === s.boot)?.available) set({ boot: 'sd' });
    if (!layouts.find((l) => l.id === s.layout)?.available) set({ layout: 'standard' });
  }, [s.boot, s.layout, selection]); // eslint-disable-line react-hooks/exhaustive-deps

  // One fitting drive and nothing picked: pick it.
  useEffect(() => {
    if (!picked) {
      const fit = rows.filter((r) => r.fits);
      if (fit.length === 1) setDevice(fit[0]!.drive.device);
    }
  }, [rows.map((r) => r.drive.device + r.fits).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocker = !picked ? 'Pick the drive to write to.' : null;

  return (
    <section className="screen ib">
      <div className="eyebrow">
        Step {stepOf('write').n} of {STEP_COUNT} · {selection.choice.entry.name} v{release?.version} · {getPiModel(selection.piId).label} · {s.hostname}
      </div>
      <h1 className="title">Where does it go?</h1>
      <p className="lead">Pick where the Pi starts from and the drive to write. The drive is erased only after you confirm.</p>

      <div className="panel sect dest">
        <h3>
          Destination <small>where the Pi starts from · how the drive is split · what gets erased and written</small>
        </h3>
        <div className="sub">Boot from</div>
        <div className="lay four" role="radiogroup" aria-label="Boot from">
          {boots.map((b) => (
            <button key={b.id} className={`opt${s.boot === b.id ? ' sel' : ''}${b.available ? '' : ' dis'}`} role="radio" aria-checked={s.boot === b.id} aria-disabled={!b.available} data-tip={b.reason ?? b.tip} onClick={() => b.available && set({ boot: b.id })}>
              <b>{b.label}</b>
              {b.desc}
            </button>
          ))}
        </div>
        <div className="sub">Disk layout</div>
        <div className="lay" role="radiogroup" aria-label="Disk layout">
          {layouts.map((l) => (
            <button key={l.id} className={`opt${s.layout === l.id ? ' sel' : ''}${l.available ? '' : ' dis'}`} role="radio" aria-checked={s.layout === l.id} aria-disabled={!l.available} data-tip={l.reason} onClick={() => l.available && set({ layout: l.id })}>
              <b>{l.label}</b>
              {l.desc}
            </button>
          ))}
        </div>
        <div className="sub writeto">
          Write to <span className="hint">{driveHint(s.boot)}</span>
          <button className="btn sm" onClick={() => refresh.current()}>
            ⟳ Refresh
          </button>
        </div>
        <div className="drives" role="radiogroup" aria-label="Drive to write">
          {driveErr && <div className="warnbox">Couldn't list the drives: {driveErr}</div>}
          {/* eMMC: the guide until the module's eMMC is a drive, then it lists like any other drive */}
          {drives && rows.length === 0 && !driveErr && s.boot === 'emmc' && (
            <EmmcGuide
              host={host}
              module={selection.piId === 'cm4' || selection.piId === 'cm5' ? selection.piId : undefined}
              carrier={s.carrier}
              onCarrier={(carrier) => set({ carrier })}
              onReady={(dev) => {
                setDevice(dev);
                refresh.current();
              }}
            />
          )}
          {drives && rows.length === 0 && !driveErr && s.boot !== 'emmc' && <div className="drive-empty">No {s.boot === 'sd' ? 'SD card reader with a card in it' : 'USB drive'} found yet. Plug it in; it shows up here on its own.</div>}
          {rows.map((r) => (
            <button key={r.drive.device} className={`drive${device === r.drive.device && r.fits ? ' sel' : ''}${r.fits ? '' : ' dis'}`} role="radio" aria-checked={device === r.drive.device} aria-disabled={!r.fits} onClick={() => r.fits && setDevice(r.drive.device)}>
              <span className="di">{driveKind(r.drive) === 'USB SD reader / stick' || r.drive.transport === 'mmc' ? '▭' : '▤'}</span>
              <div>
                <div className="dn">{r.drive.name}</div>
                <div className="dd">
                  {r.fits ? (
                    <>
                      {r.drive.device} · {driveKind(r.drive)} · now holds:{' '}
                      <b>{r.drive.contents.length ? r.drive.contents.join(', ') : 'empty'}</b>
                      {r.drive.contents.includes('bootfs') && r.drive.contents.includes('rootfs') ? ' (an old Pi image)' : ''}
                    </>
                  ) : (
                    <>
                      {r.drive.device} · {r.reason}
                    </>
                  )}
                </div>
              </div>
              <span className={`tag${r.fits ? ' g' : ' w'}`}>{r.fits ? 'fits' : 'too small'}</span>
            </button>
          ))}
        </div>
        <div className="note">Only removable drives are listed. This computer's own disks are never shown.</div>
      </div>

      <div className="navrow">
        <button className="btn" onClick={() => onBack(s)}>
          ← Connection &amp; Login
        </button>
        <span className="navright">
          {tried && blocker && <span className="hint">{blocker}</span>}
          <button
            className="btn primary"
            onClick={() => {
              setTried(true);
              if (picked) setErase(picked.drive);
            }}
          >
            Build &amp; write →
          </button>
        </span>
      </div>

      {erase && (
        <EraseDialog
          host={host}
          drive={erase}
          willGet={`The official Raspberry Pi OS Lite (64-bit) + your choices, for ${s.hostname}${s.layout === 'ab' ? ' · A/B upgrades layout' : ''}`}
          willGetNote="The Pi installs Klipper, the web interface and the rest of your choices on its first start (step 7)."
          onCancel={() => setErase(null)}
          onGo={() => {
            setErase(null);
            onGo(s, erase);
          }}
        />
      )}
    </section>
  );
}

const BACKUP_KINDS: { id: BackupKind; label: string; desc: string }[] = [
  { id: 'files', label: 'Printer files only', desc: 'Config files, G-code files and print history. Small and quick.' },
  { id: 'image', label: 'Whole drive', desc: 'An exact copy as one image file that can be written back later. Takes a while on big drives.' },
];

function backupReason(drive: Drive, kind: BackupKind): string | undefined {
  if (!drive.contents.length) return 'Nothing on this drive the computer can read, so there is nothing to back up.';
  if (kind === 'files' && !drive.contents.some((c) => /rootfs|ext4/i.test(c))) return 'No Pi system on this drive, so there are no printer files on it.';
  return undefined;
}

/** Erase dialog (Q12, user 2026-12-06): "I'm aware…" checkbox + the Backup button (Q13: whole drive or printer files only). */
function EraseDialog({ host, drive, willGet, willGetNote, onCancel, onGo }: { host: Host; drive: Drive; willGet: string; willGetNote: string; onCancel(): void; onGo(): void }) {
  const [ok, setOk] = useState(false);
  const [kind, setKind] = useState<BackupKind | null>(null);
  const [ev, setEv] = useState<BackupEvent | null>(null);
  const [result, setResult] = useState<DriveBackupResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const running = kind !== null;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !running && onCancel();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel, running]);
  const nothing = !drive.contents.length;

  async function backup(k: BackupKind) {
    setKind(k);
    setEv(null);
    setErr(null);
    setResult(null);
    try {
      setResult(await host.image.backup(drive.device, k, setEv));
    } catch (e) {
      setErr((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setKind(null);
    }
  }

  const pct = ev?.total ? Math.min(100, (100 * (ev.done ?? 0)) / ev.total) : null;
  const status = !ev
    ? 'Starting…'
    : ev.phase === 'password' || ev.phase === 'mount'
      ? ev.detail
      : ev.phase === 'image'
        ? `Reading the drive · ${fmtBytes(ev.done ?? 0)} of ${fmtBytes(ev.total ?? 0)}${ev.bytesPerSec ? ` · ${fmtBytes(ev.bytesPerSec)}/s` : ''}`
        : `Copying printer files · ${fmtBytes(ev.done ?? 0)}${ev.total ? ` of ${fmtBytes(ev.total)}` : ''}`;

  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && !running && onCancel()}>
      <div className="panel box erase" role="alertdialog" aria-labelledby="erase-t">
        <div className="big-warn">!</div>
        <h2 id="erase-t">Erase {drive.name}?</h2>
        <p>
          Everything on this drive will be <b>permanently deleted</b>: all partitions, files and any old Pi system on it. This can't be undone.
        </p>
        <div className="facts-box">
          <div>
            <span className="k">Drive</span>
            {drive.name} · {drive.device}
          </div>
          <div>
            <span className="k">Now holds</span>
            {drive.contents.length ? drive.contents.join(', ') : 'nothing the computer can read'}
            {drive.contents.includes('bootfs') && drive.contents.includes('rootfs') ? ' (an old Pi image)' : ''}
          </div>
          <div>
            <span className="k">Will get</span>
            <span>
              {willGet}
              <span className="wg-note">{willGetNote}</span>
            </span>
          </div>
        </div>

        <div className="backup-box">
          <div className="bk-h">
            Back up first <span>{nothing ? 'nothing to back up on this drive' : 'saved on this computer, in Raven 3D Tech Backups'}</span>
          </div>
          <div className="lay">
            {BACKUP_KINDS.map((b) => {
              const why = backupReason(drive, b.id);
              return (
                <button key={b.id} className={`opt${kind === b.id ? ' sel' : ''}${why ? ' dis' : ''}`} aria-disabled={!!why || running} data-tip={why} disabled={running && kind !== b.id} onClick={() => !why && !running && void backup(b.id)}>
                  <b>{b.label}</b>
                  {b.desc}
                </button>
              );
            })}
          </div>
          {running && (
            <div className="bk-run">
              <div className="bar">{pct === null ? <span className="indet" /> : <span style={{ width: `${pct}%` }} />}</div>
              <div className="bk-line">
                <span>{status}</span>
                <button className="btn sm" onClick={() => void host.image.cancelBackup()}>
                  Stop backup
                </button>
              </div>
            </div>
          )}
          {result && !running && (
            <div className="bk-ok">
              ✓ Saved{result.kind === 'files' ? ` ${result.files} files` : ' the whole drive'} ({fmtBytes(result.bytes)}): <span className="mono">{result.path}</span>{' '}
              <button className="btn sm" onClick={() => void host.image.showBackup(result.path)}>
                Show
              </button>
            </div>
          )}
          {err && !running && <div className="bk-err">{err}</div>}
        </div>

        <label className="chk">
          <input type="checkbox" checked={ok} disabled={running} onChange={(e) => setOk(e.target.checked)} /> I'm aware this will erase everything on the selected drive and that it can't be undone
        </label>
        <p className="hint">Your computer will ask for its admin password to write to the drive.</p>
        <div className="navrow" style={{ marginTop: '1rem' }}>
          <button className="btn" disabled={running} onClick={onCancel}>
            Cancel
          </button>
          <button className="btn danger" disabled={!ok || running} onClick={onGo}>
            Erase and write {drive.name}
          </button>
        </div>
      </div>
    </div>
  );
}
