// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Blur for filming and screenshots (user 2026-12-19): IP and MAC addresses, the Wi-Fi name and every password field.
 * Text is blurred with a CSS highlight, so the page itself isn't changed. It runs in the same step as the page change,
 * before the screen is drawn: nothing is readable first. Fields that always hold private data are blurred in styles.css
 * (html.priv). The choice is kept for the next start.
 */
const KEY = 'r3dtech.blurPrivate';
const SRC = [
  '\\b\\d{1,3}(?:\\.\\d{1,3}){3}\\b',
  '\\b(?:192\\.168|10\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[01]))\\.(?:\\d{1,3}|x|\\*)(?:\\.(?:\\d{1,3}|x|\\*))?', // "192.168.0.x"
  '\\b(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\\b',
  '\\bf[de][0-9a-fA-F]{2}:[0-9a-fA-F:]{2,}',
];

let wifi = '';
let on = false;
let seen: MutationObserver | null = null;
const listeners = new Set<() => void>();

/** What to blur in text. A Wi-Fi name under 3 letters would hit ordinary words, so only its field is blurred. */
export function privateText(wifiName: string): RegExp {
  const name = wifiName.trim();
  return new RegExp([...SRC, ...(name.length >= 3 ? [name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : [])].join('|'), 'g');
}

function mark() {
  const hl = CSS.highlights?.get('priv');
  if (!on || !hl) return;
  hl.clear();
  const re = privateText(document.querySelector<HTMLInputElement>('#b-ssid')?.value || wifi);
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode;
    for (const m of (n.nodeValue ?? '').matchAll(re)) {
      const r = new Range();
      r.setStart(n, m.index);
      r.setEnd(n, m.index + m[0].length);
      hl.add(r);
    }
  }
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
    const hit = el.value.search(re) >= 0;
    if (hit !== el.hasAttribute('data-priv')) el.toggleAttribute('data-priv', hit);
  }
}

export const privacyOn = () => on;
export function onPrivacy(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function setPrivacy(v: boolean) {
  on = v;
  try {
    localStorage.setItem(KEY, v ? '1' : '0');
  } catch {
    /* not kept */
  }
  document.documentElement.classList.toggle('priv', v);
  seen?.disconnect();
  if (v) {
    if (typeof Highlight !== 'undefined') CSS.highlights.set('priv', new Highlight());
    seen ??= new MutationObserver(mark);
    seen.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value'] });
    mark();
  } else if (typeof Highlight !== 'undefined') CSS.highlights.delete('priv');
  listeners.forEach((f) => f());
}

/** The Wi-Fi name of the current build. */
export function setPrivateWifi(name: string) {
  wifi = name;
  mark();
}

export function installPrivacy() {
  document.addEventListener('input', mark, true);
  let start = false;
  try {
    start = localStorage.getItem(KEY) === '1';
  } catch {
    /* off */
  }
  if (start) setPrivacy(true);
}
