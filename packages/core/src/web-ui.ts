// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 3 · Interface (PROCESS.md, user 2026-12-06): the web interface built onto the Pi.
 * Mainsail only: Fluidd was dropped (Q49 = 3, user 2026-12-07).
 */
export type WebUiId = 'mainsail';

export interface WebUi {
  id: WebUiId;
  name: string;
  /** Example version until the first tested version set is published (same as the OS cards). */
  version: string;
  desc: string;
  /** Short facts shown as tags on the card. */
  facts: string[];
  /** Shown as a note: what the user gives up with this one. */
  note?: string;
  recommended?: boolean;
}

export const WEB_UIS: WebUi[] = [
  {
    id: 'mainsail',
    name: 'Mainsail',
    version: 'v2.14.0',
    desc: 'The web interface for Klipper. Our Raven 3D Tech themes are made for it.',
    facts: ['Raven 3D Tech themes'],
    recommended: true,
  },
];

export const DEFAULT_WEB_UI: WebUiId = 'mainsail';

export const getWebUi = (id: WebUiId): WebUi => WEB_UIS.find((u) => u.id === id)!;
