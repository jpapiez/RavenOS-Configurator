// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 6 · eMMC (docs/design-emmc.md): shown instead of the drive list while "Boot from: eMMC" is picked and the module's
 * eMMC isn't a drive yet. The steps, then the app watches for the module, runs rpiboot by itself and the eMMC appears in
 * the drive list like any other drive. Q401: a "Carrier board" drop-down on top picks the board's steps from our library
 * (library/carriers); "Not listed" = the general steps.
 */
import { useEffect, useRef, useState } from 'react';
import { EMMC_LITE_NOTE, carrierById, carriersFor, emmcGuide, emmcMessage, type EmmcStage, type EmmcStatus } from '@r3dtech/core';
import type { EmmcError, Host } from './host';
import { LiveTerminal } from './LiveTerminal';
import { Select } from './Select';
import { Help } from './Help';

// Carrier photos sit next to their library entries (transparent PNGs).
const PHOTOS = import.meta.glob('../../../library/carriers/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

const clock = () => new Date().toTimeString().slice(0, 8);
const BUSY: EmmcStage[] = ['starting', 'installing', 'waiting', 'slow', 'found', 'opening'];

interface Props {
  host: Host;
  /** The module picked in step 1 (filters the carrier list). */
  module?: 'cm4' | 'cm5';
  /** library/carriers id, or undefined = "Not listed". */
  carrier?: string;
  onCarrier(id: string | undefined): void;
  onReady(device: string): void;
}

export function EmmcGuide({ host, module, carrier, onCarrier, onReady }: Props) {
  const boards = carriersFor(module);
  const picked = carrierById(carrier);
  const photo = picked?.photo ? PHOTOS[`../../../library/carriers/${picked.photo}`] : undefined;
  const [status, setStatus] = useState<EmmcStatus>({ stage: 'starting' });
  const [error, setError] = useState<EmmcError | null>(null);
  const [run, setRun] = useState(1);
  const lines = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    setError(null);
    lines.current = [];
    host.image
      .openEmmc((s) => {
        if (!alive) return;
        if (s.line) lines.current = [...lines.current, `[${clock()}] ${s.line}`];
        setStatus(s);
      })
      .then(
        (r) => alive && onReady(r.device),
        (e: EmmcError) => alive && setError(e),
      );
    return () => {
      alive = false;
      void host.image.cancelEmmc();
    };
  }, [host, run]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = !error && BUSY.includes(status.stage);
  const showTerm = lines.current.length > 0 && (status.stage === 'opening' || error?.stage === 'failed');

  return (
    <div className="emmc">
      <label className="emmc-carrier">
        <span>
          Carrier board <Help id="emmc.carrier" />
        </span>
        <Select className="inp" aria-label="Carrier board" value={picked?.id ?? ''} onChange={(e) => onCarrier(e.target.value || undefined)}>
          <option value="">Not listed (general steps)</option>
          {boards.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </Select>
      </label>
      <div className={photo ? 'emmc-body with-photo' : 'emmc-body'}>
      <ol className="emmc-steps">
        {emmcGuide(picked).map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ol>
      {photo && <img className="emmc-photo" src={photo} alt={picked!.title} />}
      </div>
      <div className="hint">{EMMC_LITE_NOTE}</div>
      {!error && (
        <div className={`emmc-status${status.stage === 'slow' ? ' warn' : ''}`} role="status">
          {busy && <span className="spin" aria-hidden />}
          {emmcMessage(status)}
        </div>
      )}
      {showTerm && <LiveTerminal title="rpiboot · opening the eMMC" lines={lines.current} live={busy} />}
      {error && (
        <div className="warnbox">
          {error.message}
          <div style={{ marginTop: '.5rem' }}>
            <button className="btn sm" onClick={() => setRun((n) => n + 1)}>
              Try again
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
