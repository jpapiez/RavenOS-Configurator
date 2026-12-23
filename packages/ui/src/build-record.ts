// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q15 (user, 2026-12-06): the build is saved as a file after every step, so a stopped or failed build can be picked up again.
 * Desktop: ~/Raven 3D Tech Backups/builds/<printer name>.json (before step 5 names the printer: _unnamed.json), the Wi-Fi and
 * login passwords encrypted with this computer's keyring (image.cjs). On start the app offers "Continue the build for …?".
 */
import type { BuildSettings, CommsSetup, DisplayChoice, WebUiId } from '@r3dtech/core';
import type { Connected } from './FirstBoot';
import type { OsSelectionResult } from './OsSelection';

export interface BuildRecord {
  v: 1;
  /** Set by the saver (ISO time). */
  savedAt?: string;
  /** The step the user was on (a ScreenId). Step 6 always reopens on the Destination: the drive is picked again. */
  screen: string;
  selection: OsSelectionResult | null;
  comms: CommsSetup;
  webUi: WebUiId;
  display: DisplayChoice;
  settings: BuildSettings | null;
  /** The Pi, once step 7 found it. */
  connected: Connected | null;
  /** Step 10 reached: not offered again. */
  finished: boolean;
}

export const buildRecordOk = (r: unknown): r is BuildRecord => {
  const o = r as BuildRecord | null;
  return !!o && o.v === 1 && typeof o.screen === 'string' && typeof o.comms === 'object' && typeof o.display === 'object' && typeof o.webUi === 'string';
};

/** The question on start: named after the printer once step 5 gave it a name. */
export const buildQuestion = (r: BuildRecord) => (r.settings?.hostname ? `Continue the build for ${r.settings.hostname}?` : 'Continue your last build?');
