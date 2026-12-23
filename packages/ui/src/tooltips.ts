// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Themed tooltips: any element with data-tip="…" gets one (instead of the browser's plain `title` box).
 * One listener on the document, one tooltip element; plain DOM so the mock-up can use a copy of it too.
 */
export function installTooltips(doc: Document = document): () => void {
  const tip = doc.createElement('div');
  tip.className = 'tip';
  tip.setAttribute('role', 'tooltip');
  doc.body.appendChild(tip);
  let current: HTMLElement | null = null;

  function show(el: HTMLElement) {
    const text = el.dataset.tip;
    if (!text) return;
    current = el;
    tip.textContent = text;
    tip.classList.add('on');
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const gap = 8;
    let top = r.bottom + gap;
    if (top + t.height > window.innerHeight - 4) top = r.top - t.height - gap; // no room below: show above
    const left = Math.min(Math.max(4, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - 4);
    tip.style.top = `${Math.max(4, top)}px`;
    tip.style.left = `${left}px`;
  }
  function hide() {
    current = null;
    tip.classList.remove('on');
  }
  const target = (e: Event) => (e.target instanceof Element ? (e.target.closest('[data-tip]') as HTMLElement | null) : null);
  // Touch and pen (DESIGN §5.1): a tap shows the tip, a second tap or a tap elsewhere hides it, and it goes on its own after 4 s.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    clearTimeout(timer);
    const el = target(e);
    if (el && el !== current) {
      show(el);
      timer = setTimeout(hide, 4000);
    } else hide();
  };
  const over = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return; // touch is handled in `down`
    const el = target(e);
    if (el && el !== current) show(el);
    else if (!el && current) hide();
  };
  const focus = (e: Event) => {
    const el = target(e);
    if (el) show(el);
  };

  doc.addEventListener('pointerover', over);
  doc.addEventListener('pointerdown', down);
  doc.addEventListener('focusin', focus);
  doc.addEventListener('focusout', hide);
  doc.addEventListener('scroll', hide, true);
  doc.addEventListener('keydown', hide);
  return () => {
    doc.removeEventListener('pointerover', over);
    doc.removeEventListener('pointerdown', down);
    clearTimeout(timer);
    doc.removeEventListener('focusin', focus);
    doc.removeEventListener('focusout', hide);
    doc.removeEventListener('scroll', hide, true);
    doc.removeEventListener('keydown', hide);
    tip.remove();
  };
}
