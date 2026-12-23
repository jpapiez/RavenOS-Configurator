// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Our own admin password box (desktop, Linux). The system's pop-up didn't always appear, so writing a drive and the
 * drive backups ask here. The main process checks the password with sudo and opens the box again with "Wrong password"
 * until it works or the box is closed. The password only travels to the main process; it's never stored.
 */
import { useEffect, useRef, useState } from 'react';
import type { AdminPasswordAsk, DesktopBridge } from './host';

export function AdminPasswordBox({ bridge, demo }: { bridge?: DesktopBridge; demo?: AdminPasswordAsk }) {
  const [ask, setAsk] = useState<AdminPasswordAsk | null>(demo ?? null);
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const inp = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!bridge) return;
    const offAsk = bridge.onAdminPasswordAsk((a) => {
      setAsk(a);
      setPw('');
      setBusy(false);
    });
    const offClose = bridge.onAdminPasswordClose((id) => setAsk((cur) => (cur?.id === id ? null : cur)));
    return () => {
      offAsk();
      offClose();
    };
  }, [bridge]);

  useEffect(() => {
    if (ask) setTimeout(() => inp.current?.focus(), 0);
  }, [ask]);

  if (!ask) return null;
  const answer = (value: string | null) => {
    if (value !== null && !value) return;
    setBusy(value !== null);
    if (value === null) setAsk(null);
    void bridge?.adminPassword(ask.id, value);
    setPw('');
  };

  return (
    <div className="modal">
      <form
        className="panel box pwbox ib"
        role="dialog"
        aria-labelledby="pw-t"
        onSubmit={(e) => {
          e.preventDefault();
          answer(pw);
        }}
      >
        <h2 id="pw-t">{ask.pi ? 'Printer password' : 'Admin password'}</h2>
        <p>{ask.reason}</p>
        <p className="hint">
          {ask.pi
            ? `The password of the user “${ask.pi.user}” on ${ask.pi.host}, set when its SD card was made. It’s kept in this computer’s keychain, so it’s only asked once.`
            : 'The password you use to log in to this computer. It’s only used for this job and is never saved.'}
        </p>
        <div className="field">
          <label htmlFor="pw-in">Password</label>
          <input ref={inp} id="pw-in" className={`inp${ask.error ? ' bad' : ''}`} type={show ? 'text' : 'password'} value={pw} autoComplete="off" disabled={busy} onChange={(e) => setPw(e.target.value)} />
          {ask.error && !busy && <div className="fe">{ask.error}</div>}
          <label className="pw-show">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password
          </label>
        </div>
        <div className="navrow">
          <button type="button" className="btn" onClick={() => answer(null)}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!pw || busy}>
            {busy ? 'Checking…' : 'OK'}
          </button>
        </div>
      </form>
    </div>
  );
}
