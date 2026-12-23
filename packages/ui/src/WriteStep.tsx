// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 6 · Build & write, part 2 (after DestinationStep + the Erase dialog), option B: the official Raspberry Pi OS Lite is downloaded and
 * checked, given the Connection & Login settings, your choices and the install pieces, and written to the drive. The Pi installs the rest
 * on its first start (step 7). The working copy (with the Wi-Fi password) is always deleted.
 */
import { useEffect, useRef, useState } from 'react';
import { carrierById, emmcAfter, formatSize, timeLeft, type BuildSettings, type CommsSetup, type Drive, type WebUiId, type WriteEvent, type WriteTaskId } from '@r3dtech/core';
import type { Host, OfficialOs } from './host';
import type { OsSelectionResult } from './OsSelection';
import { STEP_COUNT, stepOf } from './steps';
import { LiveTerminal } from './LiveTerminal';

type TaskState = { state: 'wait' | 'run' | 'done' | 'skip' | 'fail'; detail?: string; done?: number; total?: number; bps?: number; secs?: number };

interface Props {
  host: Host;
  selection: OsSelectionResult;
  comms: CommsSetup;
  settings: BuildSettings;
  drive: Drive;
  webUi: WebUiId;
  onBack(): void;
  /** The build has ended (written, saved or stopped): leaving step 6 now reopens it on the Destination, never a second write. */
  onFinished?(): void;
  onNext(): void;
}

// Q365: the long rows get a live terminal while they run; these have no text output of their own, so the
// lines are the progress itself (amount, speed, time left), one every 2 s.
const TERM_TASKS: WriteTaskId[] = ['download', 'verify', 'unpack', 'write', 'readback'];
const clock = () => new Date().toTimeString().slice(0, 8);

const ORDER: WriteTaskId[] = ['download', 'verify', 'ravenos', 'unpack', 'settings', 'pieces', 'write', 'readback', 'eject'];

export function WriteStep({ host, selection, comms, settings, drive, webUi, onBack, onFinished, onNext }: Props) {
  const [rel, setRel] = useState<OfficialOs | null>(null);
  const os = rel?.name ?? 'Raspberry Pi OS Lite (64-bit)';
  const fileName = `raspios-lite-${rel?.version ?? 'latest'}-${settings.hostname}.img`;
  const [tasks, setTasks] = useState<Record<WriteTaskId, TaskState>>(() => Object.fromEntries(ORDER.map((t) => [t, { state: 'wait' }])) as Record<WriteTaskId, TaskState>);
  const [phase, setPhase] = useState<'run' | 'done' | 'fail'>('run');
  const [error, setError] = useState<string | null>(null);
  const [saveTo, setSaveTo] = useState<string | undefined>(undefined);
  const [runId, setRunId] = useState(1);
  const [relTry, setRelTry] = useState(1);
  const started = useRef(0);
  const lines = useRef<Partial<Record<WriteTaskId, string[]>>>({});
  const lineAt = useRef<Partial<Record<WriteTaskId, number>>>({});
  // Seconds spent waiting for the admin password (write row running, copying not started yet).
  const waitingPw = phase === 'run' && tasks.write.state === 'run' && !tasks.write.total && !saveTo;
  const [pwSecs, setPwSecs] = useState(0);
  useEffect(() => {
    setPwSecs(0);
    if (!waitingPw) return;
    const t0 = Date.now();
    const id = setInterval(() => setPwSecs(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [waitingPw, tasks.write.detail]);

  // Which Raspberry Pi OS: asked from Raspberry Pi's own list each time (the newest release). Try again asks again.
  useEffect(() => {
    if (rel) return;
    setError(null);
    setPhase('run');
    host.image.officialOs().then(setRel, (e: unknown) => {
      setError(`Couldn’t get the Raspberry Pi OS details: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}. Check this computer’s internet connection, then press Try again.`);
      setPhase('fail');
    });
  }, [host, relTry]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!rel || started.current === runId) return;
    started.current = runId;
    setTasks(Object.fromEntries(ORDER.map((t) => [t, { state: 'wait' }])) as Record<WriteTaskId, TaskState>);
    setPhase('run');
    setError(null);
    lines.current = {};
    lineAt.current = {};
    const say = (task: WriteTaskId, text: string) => (lines.current[task] = [...(lines.current[task] ?? []), `[${clock()}] ${text}`]);
    const on = (e: WriteEvent) => {
      if (e.type === 'start') {
        if (e.detail || !lines.current[e.task]?.length) say(e.task, e.detail ?? 'started');
      }
      else if (e.type === 'progress' && e.total && Date.now() - (lineAt.current[e.task] ?? 0) >= 2000) {
        lineAt.current[e.task] = Date.now();
        const left = timeLeft(e.done, e.total, e.bytesPerSec);
        say(e.task, `${formatSize(e.done)} of ${formatSize(e.total)} · ${Math.floor((e.done / e.total) * 100)} %${e.bytesPerSec ? ` · ${formatSize(e.bytesPerSec)}/s` : ''}${left ? ` · ${left}` : ''}`);
      } else if (e.type === 'done') say(e.task, `done${e.secs !== undefined ? ` in ${e.secs} s` : ''}${e.detail ? `: ${e.detail}` : ''}`);
      setTasks((cur) => {
        const t = { ...cur[e.task] };
        if (e.type === 'start') Object.assign(t, { state: 'run', detail: e.detail ?? t.detail, done: undefined, total: undefined });
        else if (e.type === 'progress') Object.assign(t, { state: 'run', done: e.done, total: e.total, bps: e.bytesPerSec });
        else if (e.type === 'done') Object.assign(t, { state: 'done', detail: e.detail, secs: e.secs }); // the start text (e.g. the password prompt) is over
        else Object.assign(t, { state: 'skip', detail: e.detail });
        return { ...cur, [e.task]: t };
      });
    };
    host.image
      .build({ osName: os, version: rel.version, url: rel.url, sha256: rel.sha256, size: rel.size, device: drive.device, driveName: drive.name, settings, comms, saveTo, picks: { webUi, piModel: selection.piId } }, on)
      .then(
        () => {
          setPhase('done');
          onFinished?.();
        },
        (e: unknown) => {
          onFinished?.();
          const msg = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
          setError(msg);
          setPhase('fail');
          setTasks((cur) => {
            const running = ORDER.find((k) => cur[k].state === 'run') ?? ORDER.find((k) => cur[k].state === 'wait');
            return running ? { ...cur, [running]: { ...cur[running], state: 'fail' } } : cur;
          });
        },
      );
  }, [runId, rel]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveFile() {
    const p = await host.image.savePath(fileName);
    if (!p) return;
    setSaveTo(p);
    setRunId((n) => n + 1);
  }

  const rows: { id: WriteTaskId; name: string; sub: string }[] = [
    { id: 'download', name: `Download ${os}${rel ? ` (${rel.version})` : ''}`, sub: 'The official file from Raspberry Pi, the same one Raspberry Pi Imager uses · with resume if the connection drops' },
    { id: 'verify', name: 'Check the download', sub: 'SHA-256 published by Raspberry Pi' },
    // Copied from this PC while the fork is private (Q4); renamed to "Download …" once public (Q14).
    // Klipper isn't copied: the Pi downloads mainline Klipper itself in step 7 (Q21).
    { id: 'ravenos', name: 'RavenOS folder', sub: 'macros + config, updates from Mainsail later' },
    { id: 'unpack', name: 'Unpack image', sub: `${rel?.url.split('/').pop() ?? 'image.img.xz'} → working copy` },
    { id: 'settings', name: 'Write settings to the boot partition', sub: `user-data · network-config${settings.boot === 'nvme' || (comms.mode !== 'usb' && comms.reach === 'hat') ? ' · config.txt' : ''}${settings.pairing ? ' · pairing token' : ''}` },
    { id: 'pieces', name: 'Add your choices and the install script', sub: 'choices.json · install script · starter printer.cfg · the RavenOS copy' },
    { id: 'write', name: saveTo ? 'Save the image file' : `Write to ${drive.name}`, sub: saveTo ?? `${drive.device} · ${settings.hostname} · ${os}${rel ? ` (${rel.version})` : ''}` },
    { id: 'readback', name: 'Verify (read back and compare)', sub: '' },
    { id: 'eject', name: saveTo ? 'Delete the working copy' : 'Eject + delete the working copy', sub: 'removes the temporary image with your Wi-Fi password' },
  ];

  const right = (t: TaskState, id: WriteTaskId) => {
    if (id === 'write' && waitingPw) return `waiting ${Math.floor(pwSecs / 60)}:${String(pwSecs % 60).padStart(2, '0')}`;
    if (t.state === 'run' && t.total && t.done !== undefined) return `${Math.floor((t.done / t.total) * 100)} %${timeLeft(t.done, t.total, t.bps) ? ` · ${timeLeft(t.done, t.total, t.bps)}` : ''}`;
    if ((t.state === 'skip' || t.state === 'done') && id === 'download' && rel) return formatSize(rel.size);
    if (t.state === 'done' && t.secs !== undefined) return t.secs >= 60 ? `${Math.floor(t.secs / 60)} min ${t.secs % 60} s` : `${t.secs} s`;
    return '';
  };

  return (
    <section className="screen ib wr">
      <div className="eyebrow">
        Step {stepOf('write').n} of {STEP_COUNT} · {saveTo ? 'image file' : `${drive.name} (${drive.device})`}
      </div>
      <h1 className="title">{phase === 'done' ? (saveTo ? 'Image file saved' : 'Written and checked') : 'Building and writing'}</h1>
      <p className="lead">
        Writes the official Raspberry Pi OS and your choices. The Pi installs the rest on its first start (step {stepOf('boot').n}), and you watch it there.
      </p>

      {host.image.simulated && (
        <div className="infobox top">
          <b>Browser preview.</b> Nothing is downloaded or written here; the steps only show how it looks.
        </div>
      )}

      <div className="panel tasks">
        {rows.map((r) => {
          const t0 = tasks[r.id];
          // "Already in the cache" is a finished download (✓), as in the mock-up.
          const t: TaskState = t0.state === 'skip' && r.id === 'download' ? { ...t0, state: 'done' } : t0;
          return (
            <div key={r.id}>
            <div className="task">
              <span className={`ic ${t.state === 'done' ? 'd' : t.state === 'run' ? 'r' : t.state === 'fail' ? 'x' : t.state === 'skip' ? 's' : 'w'}`}>{t.state === 'done' ? '✓' : t.state === 'fail' ? '✕' : t.state === 'skip' ? '–' : ''}</span>
              <div>
                <div className="tn">{r.name}</div>
                {(t.detail ?? r.sub) && <div className="td">{t.detail ?? r.sub}</div>}
                {t.state === 'run' && t.total ? (
                  <div className="bar">
                    <i style={{ width: `${Math.min(100, ((t.done ?? 0) / t.total) * 100)}%` }} />
                  </div>
                ) : null}
              </div>
              <span className="tr">{right(t, r.id)}</span>
            </div>
            {(t.state === 'run' || t.state === 'fail') && TERM_TASKS.includes(r.id) && !(r.id === 'write' && waitingPw) && (
              <LiveTerminal title={`${saveTo ? 'image file' : drive.device} · ${r.name}`} lines={lines.current[r.id] ?? []} live={t.state === 'run'} />
            )}
            </div>
          );
        })}
      </div>
      <p className="hint" style={{ marginTop: '.6rem' }}>
        The Pi downloads Klipper, Moonraker, Mainsail and the other pieces you picked on its first start (step {stepOf('boot').n}).
      </p>

      {error && (
        <div className="warnbox" style={{ marginTop: '1rem' }}>
          <b>Stopped:</b> {error}
          {rel && <div className="hint" style={{ marginTop: '.4rem' }}>Nothing was left behind: the working copy with your Wi-Fi password is deleted. {saveTo ? '' : 'If the drive was half-written, writing again fixes it.'}</div>}
        </div>
      )}

      {phase === 'done' && !saveTo && (
        <div className="infobox ok">
          <b>Done.</b>{' '}
          {settings.boot === 'emmc' ? (
            <>{emmcAfter(carrierById(settings.carrier))} Then go on to First boot: it shows the Pi installing each piece.</>
          ) : (
            <>
              {settings.boot === 'sd' ? 'Put the card in the Pi' : settings.boot === 'nvme' ? 'Fit the SSD on the Pi’s NVMe HAT' : 'Plug the SSD into a blue USB 3 port on the Pi'}, switch it on, then go on to First boot: it shows the Pi
              installing each piece.
            </>
          )}
        </div>
      )}

      <div className="infobox">
        <b>Need the file instead?</b> You can also{' '}
        <button className="linkbtn" disabled={phase === 'run'} onClick={() => void saveFile()}>
          Save image file…
        </button>{' '}
        and write it with another tool. The file will contain your Wi-Fi password.
      </div>

      <div className="navrow">
        <button className="btn" disabled={phase === 'run' && tasks.write.state === 'run' && !waitingPw} onClick={phase === 'run' ? () => void host.image.cancel().then(onBack) : onBack}>
          {phase === 'run' ? 'Cancel' : '← Destination'}
        </button>
        <span className="navright">
          {phase === 'fail' && (
            <button
              className="btn"
              onClick={() => {
                if (!rel) return setRelTry((n) => n + 1);
                setSaveTo(undefined);
                setRunId((n) => n + 1);
              }}
            >
              Try again
            </button>
          )}
          <button className="btn primary" disabled={phase !== 'done'} onClick={onNext}>
            Next: First boot →
          </button>
        </span>
      </div>
    </section>
  );
}
