// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// VAOC (Q65 = 1 + jog): camera + crosshair, zoom, LED, full screen, FPS, Z focus, guided T0 → T1 steps, jog.
// T8 step D (design-t8-idex §3.6, mock-up pi-pages.html ?s=auto…): Auto align finds the nozzles in the picture
// (nozzle-finder.ts), locks T0 and lines T1 up by itself (auto-align.ts); jogging stays as the way by hand.
// With a VAOC switch, Auto align goes straight on to the Z offset on the switch (RAVEN_VAOC_Z_OFFSET), then
// RAVEN_VAOC_END: the printer is back to normal and the page shows the results with "Back to Mainsail" (user 2026-12-08).
// Everything is saved in ravenos-variables.cfg by the macros; nothing has to be copied into printer.cfg (as RatOS).
// Calls our own RAVEN_VAOC_* macros (Q66 = 2). They arrive with our IDEX in T8, where this page is
// tested (Q69 = 2); until then everything that moves the printer stays off, with the reason shown.
//
// Macro contract (T8 writes these; docs/design-t5-pi-pages.md §6):
//   RAVEN_VAOC_START · RAVEN_VAOC_LOAD_TOOL T=<0|1> · RAVEN_VAOC_SET_REFERENCE · RAVEN_VAOC_SAVE_OFFSET X= Y=
//   RAVEN_VAOC_RESET_OFFSET · RAVEN_VAOC_Z_FOCUS · RAVEN_VAOC_Z_OFFSET · RAVEN_VAOC_TEMP_OFFSET · RAVEN_VAOC_END
//   RAVEN_VAOC_ADJUST_OFFSET DX= DY= | UNDO=1 | DONE=1 (Auto align)
//   RAVEN_VAOC_LED ON=<0|1> · state in _RAVEN_VAOC_STATE (variables: offset_z, led)
//   RAVEN_VAOC_GO_SWITCH T= · RAVEN_VAOC_SAVE_SWITCH T= (switch centre per tool before Start, design-t8 §3.11, Q120/Q124)
//   RAVEN_VAOC_GET_Z · RAVEN_VAOC_SET_SEARCH_FLOOR Z= (Get Z-offset on the switch screen, design-t8 §3.14, Q133/Q135)
//   RAVEN_VAOC_SAVE_FOCUS T= · _RAVEN_VAOC_FOCUS t0_z/t1_z (focus per tool by Z, design-t8 §3.17, Q142 = 3); the page keeps
//   the focus heights in ravenos-calibration.cfg so a restart keeps them
//
// One click (Q626 = 2, Q627 = 1, Q629 = 2; docs/design-q627-vaoc-auto.md): the tick + Start VAOC runs everything by itself,
// T0 first: home, focus T0 (vaoc-auto.ts), find it, Auto align (T0 locked = reference = T0's switch centre from the camera),
// T1 found (search) and focused, aligned (T1's switch centre from the camera), Z on the switch, finish, results.
// A small round STOP (Moonraker emergency stop, green with red text, bottom right) shows while it runs. The switch screen by eye stays as a fallback ("Redo by eye").

import { h, seg, select, modal, toast, fill, toggle, range } from '../ui';
import { mr } from '../moonraker';
import type { Screen } from '../main';
import { findNozzle, type Circle } from '../nozzle-finder';
import { AUTO, runAutoAlign, type AutoEvent, type StepId } from '../auto-align';
import { CAL_FILE, MIN_SHIFT, endstopInPrinterCfg, endstopPlan, focusFile, withInclude, withoutSection } from '../t1-endstop';
import { meter, ringAllowed, sharpness } from '../focus';
import { jogFloor, parseZ, searchFloorError, zBand } from '../switch-z';
import { vaocResult, type Verdict } from '../vaoc-result';
import { ensureVaocConsoleFilter } from '../console-filter';
import { FOCUS, autoFocus, centreMove, printerCams, ratosChecks, searchPlan, type Webcam } from '../vaoc-auto';

type PageStep = StepId | 'z' | 'end' | 'start' | 'f0';
const GUIDE = 'https://raven3dtech.github.io/vaoc/automatic/';

const MACROS = ['RAVEN_VAOC_START', 'RAVEN_VAOC_LOAD_TOOL', 'RAVEN_VAOC_SET_REFERENCE', 'RAVEN_VAOC_SAVE_OFFSET', 'RAVEN_VAOC_END'];
const STEPS = ['Start', 'T0 centred', 'Align T1', 'Save'];
// Q142 = 3: with focus per tool the strip gets a Focus step before each tool's own step
const FOCUS_STEPS = ['Start', 'Focus T0', 'T0 centred', 'Focus T1', 'Align T1', 'Save'];
const ZOOMS = [1, 1.5, 2, 3];
const PREFS = 'ravenos.vaoc';

interface Prefs {
  cam: string;
  size: number;
  flipH: boolean;
  flipV: boolean;
  /** Q630: which printer webcam the live view shows (when the printer has more than one) */
  printerCam?: string;
  /** Q631: set once the left-right flip default has been applied to these saved settings */
  flipDefault?: number;
}

export async function vaocScreen(): Promise<Screen> {
  const objs = await mr.objects();
  const idex = objs.includes('dual_carriage');
  const have = new Set(objs.filter((o) => o.startsWith('gcode_macro ')).map((o) => o.slice(12)));
  const ready = MACROS.every((m) => have.has(m));
  const crumb = ['IDEX', h('b', {}, 'VAOC')];
  if (!idex)
    return { crumb, el: h('div', { class: 'card empty' }, 'VAOC aligns the two nozzles of an IDEX printer. This printer has no second carriage ([dual_carriage]), so there is nothing to align.') };
  // the camera's own settings (Q136/Q137, RavenOS raven_vaoc_camera.py): autofocus off, sharpness 4 fixed (Q143: no page control)
  const hasCamCtl = objs.includes('raven_vaoc_camera');
  const hasFocus = have.has('RAVEN_VAOC_SAVE_FOCUS');
  await mr.subscribe(['gcode_macro _RAVEN_VAOC_STATE', 'save_variables', 'idle_timeout', 'motion_report', ...(hasCamCtl ? ['raven_vaoc_camera'] : []), ...(hasFocus ? ['gcode_macro _RAVEN_VAOC_FOCUS'] : [])]).catch(() => {});
  // the switch step (Q120/Q124): RatOS's first-time spot = camera + [raven_nozzle_probe] x/y_offset; jog floor = its z_offset + 0.5
  const q = await mr.call<{ status: { configfile?: { settings?: Record<string, Record<string, unknown>> }; 'gcode_macro RavenOS'?: Record<string, unknown> } }>(
    'printer.objects.query', { objects: { configfile: ['settings'], 'gcode_macro RavenOS': ['vaoc_camera_x', 'vaoc_camera_y', 'vaoc_safe_z'] } }).catch(() => null);
  const npCfg = q?.status.configfile?.settings?.raven_nozzle_probe as { x_offset?: number; y_offset?: number; z_offset?: number } | undefined;
  const hasSwitch = !!npCfg && have.has('RAVEN_VAOC_GO_SWITCH');
  const camXY: [number, number] = [Number(q?.status['gcode_macro RavenOS']?.vaoc_camera_x ?? -1), Number(q?.status['gcode_macro RavenOS']?.vaoc_camera_y ?? -1)];
  const defSpot: [number, number] = [camXY[0] + Number(npCfg?.x_offset ?? 37.5), camXY[1] + Number(npCfg?.y_offset ?? 0)];
  const zOff = Number(npCfg?.z_offset ?? -7);
  const safeZ = Number(q?.status['gcode_macro RavenOS']?.vaoc_safe_z ?? 10);
  // jog floor: 0.5 above RatOS's floor, or 0.5 above the higher saved click height (Q133)
  const clickZ = (t: 0 | 1): number | undefined => { const v = svars()[`vaoc_switch_t${t}_z`]; return v === undefined ? undefined : Number(v); };
  const zStop = () => jogFloor(zOff, clickZ(0), clickZ(1));

  // ---- camera ----
  const cams = await mr.call<{ webcams: (Webcam & { flip_horizontal: boolean; flip_vertical: boolean })[] }>('server.webcams.list').then((r) => r.webcams).catch(() => []);
  const crowsnest = await mr.read('crowsnest.conf').then((r) => (r ? r.text() : null)).catch(() => null);
  const camOpts = ([['/webcam/?action=snapshot', 'Camera 1 (/webcam/)'], ...cams.map((c) => [c.snapshot_url, c.name])] as [string, string][]).filter((c, i, a) => a.findIndex((x) => x[0] === c[0]) === i);
  const vaocCam = cams.find((c) => /vaoc|nozzle/i.test(c.name));
  const saved = JSON.parse(localStorage.getItem(PREFS) ?? 'null') as Prefs | null;
  // Q631 (user 2026-12-21): the VAOC camera looks UP at the nozzle, so its picture is the top view mirrored left-right:
  // flipped horizontally, or as a webcam named VAOC/nozzle in Mainsail is set. On screen only: the finder and Auto align read
  // the frame as it comes (they learn the direction from test moves). Older saved settings get the new default once.
  const prefs: Prefs = saved ?? { cam: vaocCam?.snapshot_url ?? camOpts[0]![0], size: 190, flipH: vaocCam?.flip_horizontal ?? true, flipV: vaocCam?.flip_vertical ?? false };
  if (saved && saved.flipDefault !== 631) prefs.flipH = vaocCam?.flip_horizontal ?? true;
  prefs.flipDefault = 631;
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify(prefs));

  const canvas = h('canvas', {});
  const ctx = canvas.getContext('2d')!;
  const camMsg = h('div', { class: 'msg' }, 'Connecting to the camera…');
  const cross = h('div', { class: 'cross' });
  const drawCross = () => {
    const s = prefs.size;
    cross.innerHTML = `<svg width="${s}" height="${s}" viewBox="0 0 190 190"><circle cx="95" cy="95" r="92" fill="none" stroke="#72b41a" stroke-width="2"/><circle cx="95" cy="95" r="46" fill="none" stroke="#72b41a" stroke-width="2"/><path d="M0 95H190M95 0V190" stroke="#72b41a" stroke-width="1.5"/></svg>`;
  };
  drawCross();
  let zoom = 1;
  let frames = 0;
  let fps = 0;
  let fpsAt = performance.now();
  let alive = true;
  const fpsTxt = h('span', {}, '● – FPS');
  const zoomBtn = h('button', { title: 'Zoom', onclick: () => ((zoom = ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length]!), (zoomBtn.textContent = `⌕ ${zoom * 100} %`)) }, '⌕ 100 %');

  // ---- the printer's own webcam (Q630 = 1): live view in the right column; hidden when the printer has none ----
  const pcImg = h('img', { alt: 'Printer webcam', style: 'display:block;width:100%;border-radius:.4rem;background:#050505;aspect-ratio:4/3;object-fit:contain' }) as HTMLImageElement;
  const pcSelBox = h('div', {});
  const pcCard = h('div', { class: 'card' }, h('h3', {}, 'Printer webcam'), pcSelBox, pcImg);
  const pcList = () => printerCams(cams, prefs.cam, crowsnest);
  const pcNow = (): Webcam | undefined => { const l = pcList(); return l.find((c) => c.snapshot_url === prefs.printerCam) ?? l[0]; };
  let pcSelFor = '';
  function printerCamCard(): HTMLElement | null {
    const l = pcList();
    const c = pcNow();
    if (!c) return null;
    const key = l.map((x) => x.snapshot_url).join('|') + '#' + c.snapshot_url;
    if (key !== pcSelFor) {
      pcSelFor = key;
      fill(pcSelBox, l.length > 1 ? h('label', { class: 'field', style: 'margin-bottom:.5rem' }, 'Camera', select(l.map((x) => [x.snapshot_url, x.name] as [string, string]), c.snapshot_url, (v) => ((prefs.printerCam = v), savePrefs(), (pcSelFor = ''), redraw()))) : null);
      pcImg.style.transform = `rotate(${c.rotation ?? 0}deg) scale(${c.flip_horizontal ? -1 : 1}, ${c.flip_vertical ? -1 : 1})`;
    }
    return pcCard;
  }
  async function printerCamLoop() {
    let url = '';
    while (alive) {
      const c = pcNow();
      const t0 = performance.now();
      if (c && pcCard.isConnected) {
        try {
          const r = await fetch(`${c.snapshot_url}${c.snapshot_url.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
          if (r.ok) {
            const next = URL.createObjectURL(await r.blob());
            pcImg.src = next;
            if (url) URL.revokeObjectURL(url);
            url = next;
          }
        } catch { /* camera away for a moment: keep the last picture */ }
      }
      // up to 5 pictures a second (or the camera's own rate if lower); the VAOC camera keeps its full rate
      const fps = Math.min(5, c?.target_fps ?? 5);
      await new Promise((res) => setTimeout(res, Math.max(50, 1000 / fps - (performance.now() - t0))));
    }
    if (url) URL.revokeObjectURL(url);
  }

  // ---- nozzle finding ----
  let live: Circle | null = null;
  let liveAt = 0;
  let overlay: { found: Circle | null; target: Circle | null; label: string } | null = null;
  // Q142: how sharp the picture's middle is (focus help + whether the ring may be drawn)
  let sharp = 0;
  let sharpAt = 0;
  const small = document.createElement('canvas');
  small.width = small.height = 200;
  const sctx = small.getContext('2d', { willReadFrequently: true })!;
  function measureSharp(img: ImageBitmap) {
    const side = Math.floor(Math.min(img.width, img.height) * 0.5);
    sctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 200, 200);
    sharp = sharpness(sctx.getImageData(0, 0, 200, 200), 1, 200);
  }
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true })!;
  function findInBitmap(img: ImageBitmap, whole = false): Circle | null {
    work.width = img.width;
    work.height = img.height;
    wctx.drawImage(img, 0, 0);
    return findNozzle(wctx.getImageData(0, 0, img.width, img.height), { whole });
  }
  /** one snapshot → the tip; `whole` = anywhere in the picture (one click, before the tip is centred) */
  async function grab(whole = false): Promise<{ circle: Circle | null; width: number; height: number }> {
    const r = await fetch(`${prefs.cam}${prefs.cam.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`camera snapshot failed (${r.status})`);
    const img = await createImageBitmap(await r.blob());
    const c = findInBitmap(img, whole);
    const out = { circle: c, width: img.width, height: img.height };
    img.close();
    return out;
  }

  // one click (Q627): sharpness of the WHOLE picture (squashed to 240 × 240): a nozzle off the middle (camera spot a few mm
  // off in the setup) still counts
  const fullC = document.createElement('canvas');
  fullC.width = fullC.height = 240;
  const fullX = fullC.getContext('2d', { willReadFrequently: true })!;
  async function snapBitmap(): Promise<ImageBitmap> {
    const r = await fetch(`${prefs.cam}${prefs.cam.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`camera snapshot failed (${r.status})`);
    return createImageBitmap(await r.blob());
  }
  async function frameScore(): Promise<number> {
    await new Promise((r) => setTimeout(r, 250)); // the picture after the move, not one from during it
    let sum = 0;
    for (let i = 0; i < 2; i++) {
      const img = await snapBitmap();
      fullX.drawImage(img, 0, 0, 240, 240);
      img.close();
      sum += sharpness(fullX.getImageData(0, 0, 240, 240), 1, 240);
    }
    return sum / 2;
  }
  /** 2026-12-21 fix: once the tip is centred, focus scores only the middle of the picture (as the focus help does) */
  async function centreScore(): Promise<number> {
    await new Promise((r) => setTimeout(r, 250));
    let sum = 0;
    for (let i = 0; i < 2; i++) {
      const img = await snapBitmap();
      const side = Math.floor(Math.min(img.width, img.height) * 0.5);
      fullX.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 240, 240);
      img.close();
      sum += sharpness(fullX.getImageData(0, 0, 240, 240), 1, 240);
    }
    return sum / 2;
  }
  /** where the tip was last seen (whole picture) and the picture size */
  let lastSeen: { c: Circle; w: number; h: number } | null = null;
  /** the nozzle is in the picture (anywhere): `need` of `of` snapshots find a ring close together (within ±30 % of T0's size when given) */
  async function seen(ringR?: number, need = 2, of = 3): Promise<boolean> {
    await new Promise((r) => setTimeout(r, AUTO.settleMs));
    const hits: { c: Circle; w: number; h: number }[] = [];
    for (let i = 0; i < of && hits.length + (of - i) >= need; i++) {
      const g = await grab(true);
      if (g.circle && (!ringR || Math.abs(g.circle.r - ringR) <= AUTO.ringTol * ringR)) hits.push({ c: g.circle, w: g.width, h: g.height });
      overlay = { found: g.circle, target: null, label: g.circle ? 'nozzle seen' : '' };
    }
    if (hits.length < need) return false;
    // the same spot each time (a blurred picture can make a ring somewhere else once)
    const a = hits[0]!.c, b = hits[hits.length - 1]!.c;
    if (Math.hypot(a.x - b.x, a.y - b.y) > Math.max(20, 0.3 * a.r)) return false;
    lastSeen = hits[hits.length - 1]!;
    return true;
  }
  /** the tip now, anywhere in the picture: the middle of 3 finds, or null */
  async function tipNow(ringR?: number): Promise<{ x: number; y: number } | null> {
    return (await seen(ringR, 2, 3)) && lastSeen ? { x: lastSeen.c.x, y: lastSeen.c.y } : null;
  }

  async function camLoop() {
    while (alive) {
      if (step === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      const now0 = performance.now();
      try {
        const r = await fetch(`${prefs.cam}${prefs.cam.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const img = await createImageBitmap(await r.blob());
        const box = canvas.getBoundingClientRect();
        canvas.width = Math.max(1, Math.round(box.width * devicePixelRatio));
        canvas.height = Math.max(1, Math.round(box.height * devicePixelRatio));
        // fit the frame, then zoom into the centre
        const scale = Math.min(canvas.width / img.width, canvas.height / img.height) * zoom;
        ctx.save();
        ctx.fillStyle = '#050505';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.scale(prefs.flipH ? -1 : 1, prefs.flipV ? -1 : 1);
        ctx.drawImage(img, (-img.width * scale) / 2, (-img.height * scale) / 2, img.width * scale, img.height * scale);
        ctx.restore();
        // the nozzle ring the finder saw (and, while T1 is lined up, T0's spot as a dashed ring)
        const toScreen = (x: number, y: number): [number, number] => [
          canvas.width / 2 + (prefs.flipH ? -1 : 1) * (x - img.width / 2) * scale,
          canvas.height / 2 + (prefs.flipV ? -1 : 1) * (y - img.height / 2) * scale,
        ];
        if (!autoRunning && step >= 1 && now0 - liveAt > 1000) {
          liveAt = now0;
          live = findInBitmap(img);
        }
        if (step >= 1 && now0 - sharpAt > 250) {
          sharpAt = now0;
          measureSharp(img);
          focusTick();
        }
        // Q142: the live ring only on a usable picture (nothing moving, sharp enough for this tool)
        const tNow = activeT1() ? 1 : 0;
        const ringOk = ringAllowed(isLocked(), sharp, refScore[tNow]);
        const show = autoRunning ? overlay : live && ringOk ? { found: live, label: `T${tNow} nozzle seen`, target: null } : null;
        if (!autoRunning && step >= 1 && !ringOk && !isLocked()) {
          const dpr = devicePixelRatio;
          const msg = 'No sharp nozzle – set the focus';
          ctx.font = `${12 * dpr}px Inter, "Segoe UI", Roboto, sans-serif`;
          const tw = ctx.measureText(msg).width;
          const lx = canvas.width / 2 - tw / 2 - 7 * dpr;
          const ly = canvas.height * 0.2;
          ctx.fillStyle = 'rgba(15,17,21,.8)';
          ctx.strokeStyle = 'rgba(245,158,11,.4)';
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.roundRect(lx, ly - 10 * dpr, tw + 14 * dpr, 20 * dpr, 6 * dpr);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f59e0b';
          ctx.fillText(msg, lx + 7 * dpr, ly + 4 * dpr);
        }
        const dpr = devicePixelRatio;
        if (show?.target) {
          const [x, y] = toScreen(show.target.x, show.target.y);
          ctx.save();
          ctx.setLineDash([6 * dpr, 5 * dpr]);
          ctx.strokeStyle = 'rgba(255,255,255,.45)';
          ctx.lineWidth = 1.5 * dpr;
          ctx.beginPath();
          ctx.arc(x, y, show.target.r * scale, 0, 2 * Math.PI);
          ctx.stroke();
          ctx.restore();
        }
        if (show?.found) {
          const [x, y] = toScreen(show.found.x, show.found.y);
          const r = show.found.r * scale;
          ctx.strokeStyle = '#72b41a';
          ctx.lineWidth = 3 * dpr;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 2 * Math.PI);
          ctx.moveTo(x - 14 * dpr, y);
          ctx.lineTo(x + 14 * dpr, y);
          ctx.moveTo(x, y - 14 * dpr);
          ctx.lineTo(x, y + 14 * dpr);
          ctx.stroke();
          if (show.label) {
            ctx.font = `${12 * dpr}px Inter, "Segoe UI", Roboto, sans-serif`;
            const tw = ctx.measureText(show.label).width;
            const lx = x + r * 0.75 + 6 * dpr;
            const ly = y - r * 0.75;
            ctx.fillStyle = 'rgba(15,17,21,.8)';
            ctx.strokeStyle = 'rgba(114,180,26,.4)';
            ctx.lineWidth = 1 * dpr;
            ctx.beginPath();
            ctx.roundRect(lx, ly - 10 * dpr, tw + 14 * dpr, 20 * dpr, 6 * dpr);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#72b41a';
            ctx.fillText(show.label, lx + 7 * dpr, ly + 4 * dpr);
          }
        }
        img.close();
        camMsg.style.display = 'none';
        frames++;
        const now = performance.now();
        if (now - fpsAt > 1000) {
          fps = (frames * 1000) / (now - fpsAt);
          frames = 0;
          fpsAt = now;
          fpsTxt.textContent = `● ${fps.toFixed(0)} FPS`;
        }
      } catch {
        camMsg.style.display = '';
        camMsg.textContent = 'No picture from the camera. Pick the VAOC camera under ⚙ Settings.';
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  // ---- steps and state ----
  let step = 0; // 0 = not started (switch centre step); 1 = started (T0); 2 = T0 centred (T1 aligning); 3 = saved
  // switch centre step (before Start): the tick, which tool the page brought over the switch, a Redo in progress
  let clean = false;
  let swTool: 0 | 1 | null = null;
  let redo: 0 | 1 | null = null;
  let switchMoved = false;
  // Get Z-offset (Q133/Q135): the search-depth box (locked until Change), a run in progress, the depth that found no click
  let zEditing = false;
  let zText = '';
  let zRunning = false;
  let zNoClick: number | null = null;
  let ref: [number, number] | null = null;
  let led = false;
  // Q142 focus step: which tool is being focused (null = none), what comes after it, the best picture seen meanwhile,
  // and each tool's sharp score (the ring needs half of it; known once the tool was focused or passed in this visit)
  let focusTool: 0 | 1 | null = null;
  let afterFocus: (() => Promise<void>) | null = null;
  let best = { score: 0, z: 0 };
  const refScore: [number | null, number | null] = [null, null];
  let focusStepMm = 0.05;
  // Auto align: off = the jog way; run / done / fail = the mock-up's three Auto align screens
  let autoMode: 'off' | 'run' | 'done' | 'fail' = 'off';
  let autoRunning = false;
  let autoStop = false;
  let jogWhenStopped = false; // "Jog by hand" pressed while Auto align runs: hand step once it has stopped
  let autoStart = 0;
  let autoSteps: Partial<Record<PageStep, { state: 'on' | 'ok' | 'bad'; text: string }>> = {};
  let autoRounds: { tool: 0 | 1; n: number; dx: number; dy: number; pass: boolean }[] = [];
  // the whole run is over (X/Y, Z on the switch, printer back to normal): the results screen stays until the user leaves
  let finished = false;
  let zFailed = false;
  let xySaved = false; // Auto align saved T1's X/Y offset in this run (only a later step failed)
  let autoReason = '';
  let autoBefore: [number, number] = [0, 0];
  let autoSecs = 0;
  // one click (Q627): the run is the one-click kind; STOP pressed (Klipper shut down); the switch screen by eye shown
  let oneClick = false;
  let estopped = false;
  let byEye = false;
  const offset = (): [number, number] => {
    const v = (mr.status.save_variables as { variables?: Record<string, number> } | undefined)?.variables ?? {};
    // shown exactly as saved (idex_xoffset/idex_yoffset), the same sign as the result pop-up and ravenos-variables.cfg
    return [Number(v.idex_xoffset) || 0, Number(v.idex_yoffset) || 0];
  };
  const svars = () => (mr.status.save_variables as { variables?: Record<string, number> } | undefined)?.variables ?? {};
  const centre = (t: 0 | 1): [number, number] | null => {
    const v = svars();
    return Number(v[`vaoc_switch_t${t}_x`] ?? 0) !== 0 ? [Number(v[`vaoc_switch_t${t}_x`]), Number(v[`vaoc_switch_t${t}_y`])] : null; // 0 = not set (Q627)
  };
  const sgn = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(3)}`;
  const stepsBox = h('div', { class: 'steps' });
  const drawSteps = () => {
    if (step === 0 && !byEye) {
      return void stepsBox.replaceChildren(...['Ready', 'Camera X/Y', 'Z on switch', 'Done'].map((l, i) =>
        h('span', { class: i === 0 ? 'stp on' : 'stp' }, h('b', {}, String(i + 1)), l)));
    }
    if (step === 0) {
      const done = !hasSwitch || (!!centre(0) && !!centre(1) && redo === null);
      return void stepsBox.replaceChildren(...['Switch centre', 'Camera X/Y', 'Z on switch', 'Done'].map((l, i) =>
        h('span', { class: i === 0 ? (done ? 'stp done' : 'stp on') : 'stp' }, h('b', {}, i === 0 && done ? '' : String(i + 1)), l)));
    }
    let at = step;
    let labels = STEPS;
    if (hasFocus) {
      labels = FOCUS_STEPS;
      at = step === 1 ? (focusTool === null ? 2 : 1) : step === 2 ? (focusTool === null ? 4 : 3) : step >= 3 ? 5 : step;
    }
    if (autoMode === 'run' || autoMode === 'done') {
      labels = oneClick ? ['Focus', 'Camera X/Y', 'Z on switch', 'Done'] : ['Switch centre', 'Camera X/Y', 'Z on switch', 'Done'];
      at = finished ? 4 : autoSteps.end ? 3 : autoSteps.z ? 2 : oneClick && !autoSteps.t0 ? 0 : 1;
    }
    stepsBox.replaceChildren(...labels.map((l, i) => h('span', { class: i < at ? 'stp done' : i === at ? 'stp on' : 'stp' }, h('b', {}, i < at ? '' : String(i + 1)), l)));
  };
  const offX = h('dd', { class: 'big' }, '–');
  const offY = h('dd', { class: 'big' }, '–');
  const offZ = h('dd', {}, '–');
  const moveBtns: HTMLButtonElement[] = [];
  const mv = (b: HTMLButtonElement) => (moveBtns.push(b), b);

  // busy lock (user 2026-12-08: "no one gets panic"): once a button started something, every button that moves the
  // printer or changes the camera waits until it has finished; also while the printer runs G-code from elsewhere
  let busy = 0;
  const printerBusy = () => (mr.status.idle_timeout as { state?: string } | undefined)?.state === 'Printing';
  // progress banner (user 2026-12-08): while homing/moving the camera shows nothing useful, so the page says what the
  // printer does now. The macros set _RAVEN_VAOC_STATE.progress (_RAVEN_VAOC_SAY) after the moves before it are done;
  // a text left from an earlier command (it stopped with an error) isn't shown again, the button's label is instead
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  let runLabel = '';
  let staleProgress = '';
  let lockSince = 0;
  const progressNow = () => String((mr.status['gcode_macro _RAVEN_VAOC_STATE'] as { progress?: string } | undefined)?.progress ?? '');
  const progText = h('span', { class: 'pt' });
  const progTime = h('span', { class: 'pm' });
  const progressBox = h('div', { class: 'vaoc-progress', role: 'status', 'aria-live': 'polite' }, h('i'), progText, progTime);
  let progTick: ReturnType<typeof setInterval> | undefined;
  function updateProgress() {
    const lock = autoMode === 'run' || zRunning || busy > 0 || printerBusy();
    if (!lock) {
      progressBox.classList.remove('on');
      if (progTick) (clearInterval(progTick), (progTick = undefined));
      lockSince = 0;
      return;
    }
    if (!lockSince) lockSince = performance.now();
    const p = progressNow();
    const text = (p && p !== staleProgress ? p : '') || runLabel || (autoMode === 'run' ? 'Auto align' : zRunning ? 'Get Z-offset' : 'The printer is busy');
    if (progText.textContent !== text) progText.textContent = text;
    progTime.textContent = mmss((performance.now() - lockSince) / 1000);
    progressBox.classList.add('on');
    progTick ??= setInterval(updateProgress, 1000);
  }
  // one page drives at a time (2026-12-21: a second open VAOC page loaded T1 while this one showed "stopped")
  const me = `p${Math.random().toString(36).slice(2, 10)}`;
  const owner = () => String((mr.status['gcode_macro _RAVEN_VAOC_STATE'] as { owner?: string } | undefined)?.owner ?? '');
  const otherDrives = () => !!owner() && owner() !== me;
  const claim = `SET_GCODE_VARIABLE MACRO=_RAVEN_VAOC_STATE VARIABLE=owner VALUE="'${me}'"`;
  const isLocked = () => otherDrives() || autoMode === 'run' || zRunning || busy > 0 || printerBusy();
  const run = async (g: string, label: string) => {
    busy++;
    runLabel = label;
    staleProgress = progressNow();
    applyLock();
    try {
      await mr.gcode(g);
      return true;
    } catch (e) {
      toast(`${label}: ${(e as Error).message}`, true);
      return false;
    } finally {
      busy--;
      if (!busy) runLabel = '';
      applyLock();
    }
  };
  const pos = () => mr.status.toolhead?.position ?? [0, 0, 0];
  const activeT1 = () => (mr.status.toolhead?.extruder ?? '') === 'extruder1';

  async function start() {
    const ok = await modal('Start VAOC?', h('div', {}, h('p', {}, 'The printer homes, heats if needed and moves T0 over the camera.'), h('p', {}, 'Filament must be unloaded on both toolheads.')), [
      { label: 'Cancel', value: 'no' },
      { label: 'Start', value: 'yes', kind: 'primary' },
    ]);
    if (ok !== 'yes') return;
    if (await run(`RAVEN_VAOC_START\n${claim}\nRAVEN_VAOC_LOAD_TOOL T=0`, 'Start')) ((step = 1), (ref = null), (handSaved = false), (zRan = false), enterFocus(0), redraw());
  }
  async function t0Centred() {
    if (!(await run('RAVEN_VAOC_SET_REFERENCE', 'T0 centred'))) return;
    const p = pos();
    ref = [p[0]!, p[1]!];
    if (await run('RAVEN_VAOC_LOAD_TOOL T=1', 'Load T1')) ((step = 2), enterFocus(1), redraw());
  }

  // ---- focus per tool (Q142 = 3, design-t8 §3.17, mock-up ?s=vaocfocus|vaocfocusdone) ----
  const focusZ = (t: 0 | 1): number | null => {
    const v = (mr.status['gcode_macro _RAVEN_VAOC_FOCUS'] as Record<string, unknown> | undefined)?.[`t${t}_z`];
    return v === null || v === undefined || v === 'None' ? null : Number(v);
  };
  function enterFocus(t: 0 | 1, then: (() => Promise<void>) | null = null) {
    if (!hasFocus) return void (then && then());
    focusTool = t;
    afterFocus = then;
    best = { score: 0, z: pos()[2]! };
  }
  async function leaveFocus() {
    if (focusTool !== null) refScore[focusTool] = Math.max(sharp, best.score * 0.9);
    focusTool = null;
    const then = afterFocus;
    afterFocus = null;
    redraw();
    if (then) await then();
  }
  async function saveFocus() {
    const t = focusTool;
    if (t === null) return;
    if (!(await run(`RAVEN_VAOC_SAVE_FOCUS T=${t}`, `Save T${t} focus`))) return;
    if (await persistFocus(t)) await leaveFocus();
  }
  /** the focus height the printer now holds for tool t → ravenos-calibration.cfg (a restart keeps it) */
  async function persistFocus(t: 0 | 1): Promise<boolean> {
    const q2 = await mr.call<{ status: Record<string, Record<string, unknown>> }>('printer.objects.query', { objects: { 'gcode_macro _RAVEN_VAOC_FOCUS': [`t${t}_z`] } }).catch(() => null);
    const z = Number(q2?.status['gcode_macro _RAVEN_VAOC_FOCUS']?.[`t${t}_z`]);
    if (!Number.isFinite(z)) return (toast(`T${t}'s focus height didn't arrive from the printer: not written to ${CAL_FILE}.`, true), false);
    // kept in ravenos-calibration.cfg (user 2026-12-09): Klipper reads it at every start; printer.cfg never sets it (Q641)
    try {
      const old = await mr.read(CAL_FILE).then((r) => (r ? r.text() : null)).catch(() => null);
      await mr.write(CAL_FILE, focusFile(old, t, z));
      const cfg = await (await mr.read('printer.cfg'))!.text();
      const withInc = withInclude(cfg);
      if (withInc !== cfg) await mr.write('printer.cfg', withInc);
    } catch (e) {
      return (toast(`T${t}'s focus is used now, but ${CAL_FILE} couldn't be written (${(e as Error).message}): it's lost at the next restart.`, true), false);
    }
    toast(`T${t}'s focus saved: Z ${z.toFixed(3)} (${CAL_FILE})`);
    return true;
  }
  const focusNow = h('dd', { class: 'big' }, '–');
  const focusBest = h('span', {}, '');
  const meterFill = h('div', { style: 'width:0;height:100%;border-radius:99rem;background:var(--accent)' });
  const meterMark = h('div', { style: 'position:absolute;left:0;top:-.25rem;bottom:-.25rem;width:2px;background:#fff;display:none' });
  // every sharpness reading: the best so far (only while still, not while a jog runs) and the bar
  function focusTick() {
    if (focusTool === null) return;
    const z = pos()[2]!;
    if (!isLocked() && sharp > best.score) best = { score: sharp, z };
    const m = meter(sharp, best.score);
    meterFill.style.width = `${m.fill.toFixed(1)}%`;
    meterMark.style.left = `${m.mark.toFixed(1)}%`;
    meterMark.style.display = best.score > 0 ? '' : 'none';
    focusNow.textContent = `Z ${fmt3(z)}`;
    focusBest.textContent = best.score > 0 ? `best so far ${best.score.toFixed(0)} at Z ${fmt3(best.z)}` : '';
  }
  const fmt3 = (v: number) => v.toFixed(3).replace('-', '−');
  function focusCards(): HTMLElement[] {
    const t = focusTool!;
    const saved = focusZ(t);
    const other = focusZ(t === 0 ? 1 : 0);
    const savedTxt = saved === null ? `none yet (camera height Z ${fmt3(Number(svars().idex_zcontrolpoint ?? 0))})`
      : `Z ${fmt3(saved)} (T${t})${other !== null ? ` · Z ${fmt3(other)} (T${1 - t})` : ''}`;
    const zb = (dir: number, label: string) => { const b = dm(h('button', { class: 'btn sm', onclick: () => jog('Z', dir, focusStepMm) }, label)); b.dataset.needsStart = '1'; return b; };
    const card = h('div', { class: 'card' }, h('h3', {}, `Step ${t === 0 ? 2 : 4} · Focus T${t}`),
      h('p', { class: 'note', style: 'margin:0 0 .7rem' }, saved === null
        ? `T${t} is over the camera. Move Z up and down until the nozzle tip and its hole are sharp, then save. Each toolhead keeps its own sharp height.`
        : `T${t} is over the camera at its saved sharp height. If the nozzle looks sharp, go on; otherwise move Z and save again.`),
      h('dl', { class: 'kv' }, h('dt', {}, 'Height now'), focusNow, h('dt', {}, 'Saved sharp height'), h('dd', {}, savedTxt)),
      h('div', { style: 'margin:.9rem 0 .3rem;font-size:.78rem;color:var(--text-2);display:flex;justify-content:space-between' }, h('span', {}, 'Sharpness'), focusBest),
      h('div', { style: 'position:relative;height:.7rem;border-radius:99rem;background:#0b0c10;border:1px solid var(--border-2)' }, meterFill, meterMark),
      h('p', { class: 'note' }, 'Only a help for the eye: higher = sharper. The white mark is the sharpest seen so far.'),
      h('div', { style: 'margin:.6rem 0 .5rem' }, seg([['0.02', '0.02'], ['0.05', '0.05'], ['0.1', '0.1'], ['0.5', '0.5 mm']], [String(focusStepMm)], (v) => (focusStepMm = +v[0]!))),
      h('div', { class: 'zrow' }, zb(1, 'Z+ (up)'), zb(-1, 'Z− (down)')),
      saved === null
        ? btn('btn primary', `Save T${t} focus`, saveFocus, 'width:100%;justify-content:center')
        : h('div', { class: 'row', style: 'gap:.4rem' }, btn('btn primary', 'Looks sharp → next', leaveFocus, 'flex:1;justify-content:center'), btn('btn sm', `Save T${t} focus`, saveFocus)),
      h('div', { class: 'row', style: 'gap:.4rem;margin-top:.5rem' }, btn('btn sm', 'Jog by hand', jogByHand), h('span', { class: 'note', style: 'margin:0' }, `X/Y/Z jog for T${t}, nothing saved`)));
    const f0 = focusZ(0);
    const f1 = focusZ(1);
    const zo = svars().idex_zoffset;
    // the switch's offset = T0's click − T1's click; a longer T1 nozzle clicks higher and focuses higher: compare with −offset
    const cross = t === 1 && f0 !== null && f1 !== null && zo !== undefined
      ? [h('div', { class: 'card' }, h('h3', {}, 'Cross-check'),
        h('dl', { class: 'kv' }, h('dt', {}, 'Focus T1 − T0'), h('dd', {}, `${sgn(f1 - f0)} mm`), h('dt', {}, 'Switch says'), h('dd', {}, `${sgn(-Number(zo))} mm`)),
        h('p', { class: 'note' }, Math.abs(f1 - f0 + Number(zo)) > 0.2
          ? 'More than 0.2 mm apart: the focus or the switch is off. Check both nozzles are clean and screwed in fully.'
          : 'Both say how much the two nozzles differ in length. More than 0.2 mm apart: check the nozzles.'))]
      : [];
    return [card, ...cross];
  }
  // ---- the VAOC result (Q139 = 1): pop-up here + the same lines in the console (RAVEN_VAOC_RESULT) ----
  let handSaved = false; // T1 saved by hand in this VAOC run
  let zRan = false; // Z offset on the switch measured in this VAOC run
  /** xy given = the end of a run (kept by the macro); none = show the last run's result again (?result=1) */
  async function showResult(xy?: 'checked' | 'hand') {
    await mr.gcode(xy ? `RAVEN_VAOC_RESULT XY=${xy} Z_MEASURED=${zRan ? 1 : 0}` : 'RAVEN_VAOC_RESULT').catch(() => {});
    await new Promise((r) => setTimeout(r, 400)); // saved values arrive with the next status update
    const v = svars() as Record<string, unknown>;
    const last = String(v.vaoc_last_result ?? 'checked,1').split(',');
    const o: [number, number] = [Number(v.idex_xoffset ?? 0), Number(v.idex_yoffset ?? 0)];
    const r = vaocResult({ xy: last[0] === 'hand' ? 'hand' : 'checked', offset: o, change: Number(v.vaoc_last_change ?? 0), z: Number(v.idex_zoffset ?? 0), zMeasured: last[1] !== '0' });
    const badge = (b: { text: string; v: Verdict }) => h('span', { class: `badge b-${b.v}` }, b.text);
    const body = h('div', {},
      h('p', { class: 'sub' }, r.sub),
      h('div', { class: 'res' },
        h('span', { class: 'k' }, "X/Y (T1 on T0's spot)"), h('span', { class: 'v' }, r.xyText), badge(r.xyBadge),
        h('span', { class: 'k' }, 'T1 X/Y offset'), h('span', { class: 'v' }, r.offsetText), h('span', {}),
        h('span', { class: 'k' }, 'Z (T1 to T0)'), h('span', { class: 'v' }, r.zText), badge(r.zBadge)),
      h('div', { class: 'modes' },
        h('span', {}, 'Single-toolhead and toolhead-change prints'), badge(r.single),
        h('span', {}, 'Copy and mirror prints'), badge(r.copy)),
      // RatOS's checks (Q627): warnings only
      h('div', { style: 'margin:.6rem 0' }, ...ratosChecks(o, Number(v.idex_zoffset ?? 0), last[1] !== '0').map((c) =>
        h('p', { style: `margin:.2rem 0;color:var(${c.ok ? '--accent' : '--warn'})` }, `${c.ok ? '✓' : '!'} ${c.text}`))),
      h('p', { class: 'advice' }, r.advice));
    handSaved = false;
    zRan = false;
    const pick = await modal(r.title, body, [...(r.againButton ? [{ label: 'Run VAOC again', value: 'again' }] : []), { label: 'OK', value: 'ok' }], 'Also in the console (Mainsail)');
    if (pick !== 'again') return;
    // same gate as the Start button: the "unloaded and clean" tick
    if (clean && !isLocked()) {
      ((finished = false), (autoMode = 'off'), (step = 0), (ref = null), (byEye = false));
      void autoAlign(true);
    } else ((finished = false), (autoMode = 'off'), (step = 0), (byEye = false), redraw(), toast('Tick "Both toolheads unloaded and nozzles clean", then Start VAOC.', true));
  }
  async function saveOffset() {
    if (!ref || !activeT1()) return toast('Align T1 first.', true);
    const p = pos();
    const x = p[0]! - ref[0];
    const y = p[1]! - ref[1];
    // the macro saves minus how far T1 sits from T0 (idex_xoffset); the toast shows that saved value
    if (await run(`RAVEN_VAOC_SAVE_OFFSET X=${x.toFixed(4)} Y=${y.toFixed(4)}`, 'Save offset')) ((handSaved = true), (step = 3), redraw(), toast(`T1 offset saved: X ${sgn(-x)}, Y ${sgn(-y)}`));
  }

  // ---- jog ----
  let stepMm = 0.05;
  // Q119 (page part): below Z 0 only over the VAOC, never lower than the switch's floor + 0.5 mm
  const overVaoc = (p: number[]) => camXY[1] > 0 && p[1]! >= camXY[1] - 15 && p[0]! >= camXY[0] - 30 && p[0]! <= defSpot[0] + 30;
  const jog = (axis: string, dir: number, mm = stepMm) => {
    if (!ready || autoRunning || (step === 0 && swTool === null)) return;
    if (axis === 'Z' && dir < 0) {
      const p = pos();
      const nz = p[2]! - mm;
      if (nz < zStop() - 1e-6) return toast(`Not lower than Z ${zStop().toFixed(2)}: 0.5 mm above where the VAOC switch clicks.`, true);
      if (nz < 0 && !overVaoc(p)) return toast('Below Z 0 only over the VAOC camera and switch: the bed is under the nozzle here.', true);
    }
    void run(`_RAVEN_VAOC_MOVE D${axis}=${(dir * mm).toFixed(3)} F=${axis === 'Z' ? 300 : 1200}`, 'Jog');
  };
  const jb = (axis: string, dir: number, label: string) => {
    const b = mv(h('button', { onclick: () => jog(axis, dir) }, label));
    b.dataset.needsStart = '1';
    b.dataset.jog = '1';
    return b;
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return;
    const map: Record<string, [string, number]> = { ArrowLeft: ['X', -1], ArrowRight: ['X', 1], ArrowUp: ['Y', 1], ArrowDown: ['Y', -1], PageUp: ['Z', 1], PageDown: ['Z', -1] };
    const m = map[e.key];
    if (m) {
      e.preventDefault();
      jog(m[0], m[1]);
    }
  };
  document.addEventListener('keydown', onKey);

  // ---- settings pop-up ----
  const settingsWrap = h('div', { class: 'rel' });
  let pop: HTMLElement | null = null;
  const toggleSettings = () => {
    if (pop) return void (pop.remove(), (pop = null));
    pop = h('div', { class: 'pop' },
      h('label', { class: 'field' }, 'Camera', select(camOpts, prefs.cam, (v) => ((prefs.cam = v), savePrefs(), redraw()))),
      h('label', { class: 'field' }, `Crosshair size`, range(80, 480, prefs.size, (v) => ((prefs.size = v), drawCross(), savePrefs()))),
      h('div', { class: 'field' }, 'Flip picture', seg([['h', 'Horizontal'], ['v', 'Vertical']], [prefs.flipH ? 'h' : '', prefs.flipV ? 'v' : ''].filter(Boolean), (on) => ((prefs.flipH = on.includes('h')), (prefs.flipV = on.includes('v')), savePrefs()), true)),
    );
    settingsWrap.append(pop);
    applyLock();
  };

  const ledBtn = mv(h('button', { onclick: () => run(`RAVEN_VAOC_LED ON=${led ? 0 : 1}`, 'LED').then((ok) => ok && ((led = !led), (ledBtn.textContent = led ? '💡 LED on' : '💡 LED off'))) }, '💡 LED off'));
  const snapTxt = h('span', {}, 'snapshot – / 5');
  const zFocusBtn = (() => { const b = mv(h('button', { onclick: () => run('RAVEN_VAOC_Z_FOCUS', 'Z focus') }, '◎ Z focus')); b.dataset.needsStart = '1'; return b; })();
  const brGlass = h('div', { class: 'glass' }, fpsTxt, zFocusBtn);
  const cam = h('div', { class: 'cam' }, canvas, camMsg, cross,
    h('div', { class: 'tl' }, stepsBox),
    h('div', { class: 'tr' }, h('div', { class: 'glass' }, zoomBtn, ledBtn, h('button', { title: 'Full screen', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : cam.requestFullscreen()) }, '⛶'))),
    h('div', { class: 'bl' }, settingsWrap, h('div', { class: 'glass' }, h('button', { onclick: toggleSettings }, '⚙ Settings'))),
    h('div', { class: 'br' }, brGlass),
  );

  // ---- side panel: the jog way, or the three Auto align screens ----
  const side = h('div', { class: 'side' });
  const el = h('div', { class: 'vaoc' });
  let dynBtns: HTMLButtonElement[] = [];
  const dm = (b: HTMLButtonElement) => (dynBtns.push(b), b);
  const btn = (cls: string, label: string, onclick: () => unknown, style?: string) => dm(h('button', { class: cls, style, onclick }, label));

  const jogTitle = h('h3', {}, 'Jog', h('span', { class: 'r' }, 'step'));
  const jogCard = h('div', { class: 'card' }, jogTitle,
    h('div', { style: 'margin-bottom:.4rem' }, seg([['0.01', '0.01'], ['0.05', '0.05'], ['0.1', '0.1'], ['0.5', '0.5'], ['1', '1 mm']], ['0.05'], (v) => (stepMm = +v[0]!))),
    h('div', { class: 'jog' }, h('span', {}), jb('Y', 1, 'Y+'), h('span', {}), jb('X', -1, 'X−'), h('span', { class: 'c' }, 'XY'), jb('X', 1, 'X+'), h('span', {}), jb('Y', -1, 'Y−'), h('span', {})),
    h('div', { class: 'zrow' }, (() => { const b = jb('Z', 1, 'Z+'); b.className = 'btn sm'; return b; })(), (() => { const b = jb('Z', -1, 'Z−'); b.className = 'btn sm'; return b; })()),
  );
  const jogNote = h('p', { class: 'note', style: 'margin:0' });
  jogCard.append(jogNote);
  const offCard = h('div', { class: 'card' }, h('h3', {}, 'T1 offset to T0'),
    h('dl', { class: 'kv' }, h('dt', {}, 'X'), offX, h('dt', {}, 'Y'), offY, h('dt', {}, 'Z'), offZ),
    h('div', { class: 'row', style: 'margin-top:.8rem;gap:.4rem' },
      (() => { const b = mv(h('button', { class: 'btn primary', style: 'flex:1;justify-content:center', onclick: saveOffset }, 'Save T1 offset')); b.dataset.needsStart = '1'; return b; })(),
      mv(h('button', { class: 'btn danger', onclick: () => run('RAVEN_VAOC_RESET_OFFSET', 'Reset').then((ok) => ok && toast('T1 offset reset to 0.')) }, 'Reset')),
    ));
  const moreCard = h('div', { class: 'card' }, h('h3', {}, 'More'),
    h('div', { class: 'row', style: 'gap:.4rem' },
      ...(hasSwitch ? [mv(h('button', { class: 'btn sm', onclick: () => run('RAVEN_VAOC_Z_OFFSET', 'Z offset').then((ok) => ok && (zRan = true)) }, 'Z offset on the switch'))] : []),
      mv(h('button', { class: 'btn sm', onclick: () => run('RAVEN_VAOC_TEMP_OFFSET', 'Nozzle temp offset') }, 'Nozzle temp offset')),
      mv(h('button', { class: 'btn sm', onclick: () => run('RAVEN_VAOC_END', 'Finish').then((ok) => { if (!ok) return; const hand = handSaved; (step = 0), (ref = null), (autoMode = 'off'), (switchMoved = false), (swTool = null), (focusTool = null), (afterFocus = null), redraw(); if (hand) void showResult('hand'); }) }, 'Finish & park')),
    ));
  const warnEl = h('div', { class: 'warn' });
  const notReady = !ready && h('div', { class: 'warn' }, 'The RavenOS VAOC macros (RAVEN_VAOC_*) aren\'t on this printer yet: they come with the RavenOS IDEX macros. Until then the camera, crosshair and zoom work, and everything that moves the printer is off.');

  const PENDING = (): [PageStep, string][] => [
    ...(oneClick ? [['start', 'Home, T0 over the camera'], ['f0', 'Focus T0 (sharpest picture by Z)']] as [PageStep, string][] : []),
    ['t0', 'Find T0\'s nozzle'],
    ['scale', 'Learn the camera scale'],
    ['centre', `Centre T0 and lock it (two checks in a row within ±${AUTO.tol.toFixed(3)} mm)${oneClick && hasSwitch ? ', switch centre from the camera' : ''}`],
    ['t1', oneClick ? 'Find and focus T1, align it' : 'Align T1'],
    ['checks', `Two checks in a row within ±${AUTO.tol.toFixed(3)} mm`],
    ['save', 'Save T1 offset, back to T0'],
    ...(hasSwitch ? [['z', 'Z offset on the switch: T0, then T1'] as [PageStep, string]] : []),
    ['end', 'Finish: printer back to normal'],
  ];
  const progList = () => h('div', { class: 'prog' }, PENDING().map(([id, text], i) => {
    const st = autoSteps[id];
    return h('div', { class: st?.state ?? '' }, h('i', {}, st?.state === 'ok' ? '✓' : st?.state === 'bad' ? '!' : st?.state === 'on' ? '' : String(i + 1)), st?.text ?? text);
  }));
  const roundsCard = () => h('div', { class: 'card' }, h('h3', {}, 'Rounds', h('span', { class: 'r' }, `limit ${AUTO.maxRounds}`)),
    h('table', {}, h('tr', {}, h('th', {}, 'Toolhead'), h('th', {}, '#'), h('th', {}, 'X off'), h('th', {}, 'Y off'), h('th', {}, '')),
      autoRounds.map((r) => h('tr', {}, h('td', {}, `T${r.tool}`), h('td', {}, String(r.n)), h('td', {}, sgn(r.dx)), h('td', {}, sgn(r.dy)), h('td', { class: r.pass ? 'pass' : 'fail' }, r.pass ? '✓' : '✗'))),
      autoMode === 'run' && !autoSteps.save && (autoSteps.centre?.state === 'on' || autoSteps.centre?.state === 'ok')
        ? h('tr', {}, h('td', {}, autoSteps.centre?.state === 'ok' ? 'T1' : 'T0'), h('td', {}, String(autoRounds.filter((r) => r.tool === (autoSteps.centre?.state === 'ok' ? 1 : 0)).length + 1)), h('td', {}, '…'), h('td', {}, '…'), h('td', {})) : null));
  const timer = h('span', { class: 'r' });

  function renderSide() {
    dynBtns = [];
    const o = offset();
    let cards: (HTMLElement | false | null)[];
    if (otherDrives() && !estopped) {
      cards = [h('div', { class: 'card' }, h('h3', {}, 'VAOC runs in another window'),
        h('p', { class: 'note' }, 'Another open VAOC page started this run, so this page only watches: every button that moves is locked. Use the window that started VAOC, or close it there (Finish, or leave that page).'))];
      warnEl.textContent = 'Watching only: VAOC is driven from another window.';
    } else if (estopped) {
      cards = [h('div', { class: 'card' }, h('h3', {}, 'Stopped'),
        h('div', { class: 'prog' }, h('div', { class: 'bad' }, h('i', {}, '!'), 'Stopped: Klipper needs a restart')),
        h('p', { class: 'note' }, 'The emergency stop shut Klipper down: motors and heaters are off. Nothing of this run was saved past the step it was in. Restart Klipper, then start VAOC again (the printer homes first).'),
        h('button', { class: 'btn primary', style: 'width:100%;justify-content:center;margin-top:.6rem', onclick: restartKlipper }, 'Restart'))];
      warnEl.textContent = 'Klipper is shut down after the emergency stop.';
    } else if (autoMode === 'run') {
      cards = [
        h('div', { class: 'card' }, h('h3', {}, 'Auto align', timer), progList(),
          ...(autoSteps.z || autoSteps.end
            ? [h('p', { class: 'note' }, 'The Z offset runs on the printer by itself (nozzles cool to 50 °C first, then each presses the switch 5 times). Something wrong? Press the round STOP on the left.')]
            : [h('button', { class: 'btn stop', style: 'width:100%;justify-content:center;margin-top:.9rem', onclick: () => ((autoStop = true), toast('Stopping after the current move…')) }, '■ Stop'),
              h('button', { class: 'btn sm', style: 'width:100%;justify-content:center;margin-top:.4rem', onclick: jogByHand }, 'Jog by hand'),
              h('p', { class: 'note' }, 'Stop leaves both toolheads where they are and saves nothing. Jog by hand stops too, then shows the jog for the toolhead over the camera.')])),
        roundsCard(),
        h('div', { class: 'card' }, h('h3', {}, 'T1 offset to T0'), h('dl', { class: 'kv' },
          h('dt', {}, 'X'), h('dd', { class: 'big' }, sgn(o[0])), h('dt', {}, 'Y'), h('dd', { class: 'big' }, sgn(o[1])),
          h('dt', {}, 'Saved before'), h('dd', {}, `${sgn(autoBefore[0])} / ${sgn(autoBefore[1])}`))),
      ];
      warnEl.textContent = 'The printer is moving. Jog, Save and the other buttons are locked until Auto align ends.';
    } else if (autoMode === 'done') {
      const zo = Number(svars().idex_zoffset ?? 0);
      cards = [
        h('div', { class: 'card' }, h('h3', {}, 'VAOC done', h('span', { class: 'r' }, mmss(autoSecs))), progList(),
          h('a', { class: 'btn primary', style: 'width:100%;justify-content:center;margin-top:.9rem', href: '/' }, '← Back to Mainsail'),
          h('p', { class: 'note' }, 'Saved in ravenos-variables.cfg and used from the next print: nothing to copy into printer.cfg. The printer is back to normal (T1 parked, LED and fans off).')),
        h('div', { class: 'card' }, h('h3', {}, 'T1 offset to T0'), h('dl', { class: 'kv' },
          h('dt', {}, 'X'), h('dd', { class: 'big', style: 'color:var(--accent)' }, sgn(o[0])), h('dt', {}, 'Y'), h('dd', { class: 'big', style: 'color:var(--accent)' }, sgn(o[1])),
          ...(hasSwitch ? [h('dt', {}, 'Z'), h('dd', { class: 'big', style: 'color:var(--accent)' }, sgn(zo))] : []),
          h('dt', {}, 'X/Y change'), h('dd', {}, `${sgn(o[0] - autoBefore[0])} / ${sgn(o[1] - autoBefore[1])}`))),
        ...(bigX() ? [endstopCard()] : []),
        roundsCard(),
        h('div', { class: 'card' }, h('h3', {}, 'Again?'), h('div', { class: 'row', style: 'gap:.4rem' },
          btn('btn sm', '↺ Run VAOC again', () => ((finished = false), (autoMode = 'off'), (step = 0), (ref = null), redraw())))),
      ];
      warnEl.textContent = 'VAOC is finished. The values are saved.';
    } else if (autoMode === 'fail') {
      cards = [
        h('div', { class: 'card' }, h('h3', {}, 'Auto align stopped'),
          h('div', { class: 'prog' }, h('div', { class: 'bad' }, h('i', {}, '!'), autoReason)),
          h('p', { class: 'note' }, zFailed ? `T1's X/Y offset is saved (${sgn(o[0])} / ${sgn(o[1])}); the Z offset was not changed. See the console, then run "Z offset on the switch" again.`
            : xySaved ? `T1's X/Y offset is saved (${sgn(o[0])} / ${sgn(o[1])})${hasSwitch ? ', and so is its Z offset' : ''}; only the finish failed. See the console, then press Finish & park.`
              : `T1's offset was not changed, it keeps ${sgn(autoBefore[0])} / ${sgn(autoBefore[1])}. Clean the nozzle tip, check Z focus, or jog by hand.`),
          h('div', { class: 'row', style: 'margin-top:.8rem;gap:.4rem' },
            btn('btn sm primary', '◎ Try again', () => autoAlign(oneClick)),
            btn('btn sm', '◎ Z focus', () => run('RAVEN_VAOC_Z_FOCUS', 'Z focus')),
            btn('btn sm', 'Jog by hand', jogByHand))),
        moreCard,
      ];
      warnEl.textContent = 'Every button moves the printer. Filament must be unloaded on both toolheads before Start.';
    } else if (step >= 1 && focusTool !== null) {
      cards = [...focusCards(), moreCard];
      warnEl.textContent = 'Every button moves the printer. Below Z 0 only over the VAOC, never lower than the switch floor + 0.5 mm.';
    } else if (step === 0) {
      cards = byEye ? switchCards() : startCards();
      warnEl.textContent = 'Every button moves the printer. Leaving this page puts the printer back to normal.';
    } else {
      const titles = ['Step 1 · Start', 'Step 2 · T0 centred', 'Step 3 · Align T1', 'Done'];
      const notes = [
        'Unload filament on both toolheads, then press Start. T0 moves over the camera.',
        'T0 is over the camera. Let the page find both nozzles and save T1\'s offset for you, or jog by hand.',
        'T1 is over the camera. Jog it until the nozzle sits in the inner circle, then press Save.',
        'The T1 offset is saved. Run the Z offset and nozzle temperature offset if needed, then Finish & park.',
      ];
      const stepCard = h('div', { class: 'card' }, h('h3', {}, titles[step]!), h('p', { class: 'note', style: 'margin:0 0 .7rem' }, notes[step]!));
      if (step === 1)
        stepCard.append(
          btn('btn primary', '◎ Auto align', autoAlign, 'width:100%;justify-content:center'),
          h('p', { class: 'note' }, `Measures T0, learns the camera scale, locks T0 (two checks in a row), then moves T1 until it sits on T0's spot (two checks in a row within ±${AUTO.tol.toFixed(3)} mm) and saves.${hasSwitch ? ' Then the Z offset on the switch, and the printer goes back to normal.' : ''} About ${hasSwitch ? '3–5' : '1–2'} minutes.`),
          h('div', { class: 'or' }, 'or by hand'),
          h('div', { class: 'row', style: 'gap:.4rem' }, btn('btn sm', 'T0 centred', t0Centred), h('span', { class: 'note', style: 'margin:0' }, 'then jog T1 and Save')),
        );
      else
        stepCard.append(h('div', { class: 'row', style: 'gap:.4rem' },
          step === 0 ? btn('btn sm primary', 'Start', start) : null,
          step >= 2 ? btn('btn sm', 'Back to T0', () => run('RAVEN_VAOC_LOAD_TOOL T=0', 'Load T0').then((ok) => ok && ((step = 1), (focusTool = null), redraw()))) : null,
          step === 3 ? btn('btn sm', '◎ Auto align', autoAlign) : null));
      jogTitle.firstChild!.textContent = step === 0 ? 'Jog' : `Jog T${activeT1() ? 1 : 0}`;
      jogNote.textContent = step === 2 && !ref
        ? 'No T0 spot in this run yet: "Back to T0", centre T0 and press "T0 centred" before saving T1\'s offset.'
        : step === 1 ? 'Jog first only if the nozzle is out of the picture or blurry (Z focus).' : 'Keyboard: arrow keys move X/Y, PgUp/PgDn move Z.';
      cards = [stepCard, jogCard, step >= 2 && offCard, moreCard];
      warnEl.textContent = 'Every button moves the printer. Filament must be unloaded on both toolheads before Start.';
    }
    fill(side, printerCamCard(), notReady, ...cards, warnEl);
  }

  // ---- switch centre step (before Start, design-t8 §3.11, mock-up ?s=switch|switchdone) ----
  const fmt = (v: number) => v.toFixed(2).replace('-', '−');
  async function goSwitch(t: 0 | 1) {
    switchMoved = true;
    if (await run(`RAVEN_VAOC_GO_SWITCH T=${t}`, `Go to switch T${t}`)) swTool = t;
    redraw();
  }
  async function saveSwitch(t: 0 | 1) {
    if (await run(`RAVEN_VAOC_SAVE_SWITCH T=${t}`, `Save switch centre T${t}`)) {
      const p = pos();
      toast(`T${t}'s switch centre saved: X ${p[0]!.toFixed(2)}, Y ${p[1]!.toFixed(2)}`);
      if (redo === t) redo = null;
      swTool = null;
    }
    redraw();
  }
  // Q130 (design-t8 §3.12): a big T1 X offset goes into T1's endstop (printer.cfg's own [dual_carriage] lines, Q641), Klipper restarts
  const bigX = () => Math.abs(Number(svars().idex_xoffset ?? 0)) >= MIN_SHIFT;
  let movingEndstop = false;
  async function moveEndstop() {
    const q2 = await mr.call<{ status: { configfile: { settings: Record<string, Record<string, number>> } } }>('printer.objects.query', { objects: { configfile: ['settings'] } }).catch(() => null);
    const st = q2?.status.configfile.settings;
    const off = Number(svars().idex_xoffset);
    const plan = endstopPlan(Number(st?.dual_carriage?.position_endstop), Number(st?.dual_carriage?.position_max), off, Number(st?.stepper_x?.position_max));
    if ('error' in plan) return toast(plan.error, true);
    const ok = await modal('Move T1\'s X offset into its endstop?', h('div', {},
      h('p', {}, `T1's endstop goes from ${plan.oldEndstop.toFixed(3)} to ${plan.newEndstop.toFixed(3)} (T1's X max the same), and T1's X offset from ${off.toFixed(3)} to about 0.`),
      h('p', {}, 'Saved in printer.cfg, in its [dual_carriage] lines. Nothing to copy by hand.'),
      h('p', {}, 'Klipper restarts (the printer needs homing again). Then run VAOC once more for the small rest.')), [
      { label: 'Cancel', value: 'no' },
      { label: 'Move and restart', value: 'yes', kind: 'primary' },
    ]);
    if (ok !== 'yes') return;
    movingEndstop = true;
    redraw();
    const oldCal = await mr.read(CAL_FILE).then((r) => (r ? r.text() : null)).catch(() => null);
    let oldCfg: string | null = null;
    try {
      oldCfg = await (await mr.read('printer.cfg'))!.text();
      // an older page kept these two in the calibration file: take them out there, so only printer.cfg sets them
      if (oldCal !== null && withoutSection(oldCal, 'dual_carriage') !== oldCal) await mr.write(CAL_FILE, withoutSection(oldCal, 'dual_carriage'));
      await mr.write('printer.cfg', endstopInPrinterCfg(oldCfg, plan));
      await mr.gcode(`RAVEN_VAOC_ENDSTOP_DONE SHIFT=${plan.shift.toFixed(4)}`);
      // Klipper answers an unknown or skipped command with "ok" too: only restart once the offset really moved
      const q3 = await mr.call<{ status: { save_variables: { variables: Record<string, number> } } }>('printer.objects.query', { objects: { save_variables: ['variables'] } });
      const now = Number(q3.status.save_variables.variables.idex_xoffset);
      if (!(Math.abs(now - (off - plan.shift)) < 0.001)) throw new Error(`T1's X offset didn't follow (still ${now.toFixed(4)})`);
    } catch (e) {
      // put the files back as they were: nothing half-done
      if (oldCal !== null) await mr.write(CAL_FILE, oldCal).catch(() => {});
      if (oldCfg !== null) await mr.write('printer.cfg', oldCfg).catch(() => {});
      movingEndstop = false;
      redraw();
      return toast(`Move into T1's endstop: ${(e as Error).message}. Nothing changed.`, true);
    }
    toast(`T1's endstop is now ${plan.newEndstop.toFixed(3)}. Klipper restarts…`);
    await mr.call('printer.restart').catch(() => {});
    movingEndstop = false;
    finished = false;
    autoMode = 'off';
    step = 0;
    swTool = null;
    redraw();
  }
  const endstopCard = () => h('div', { class: 'card' }, h('h3', {}, 'T1\'s X offset is big'),
    h('p', { class: 'note', style: 'margin:0 0 .6rem' }, `T1 sits ${Math.abs(Number(svars().idex_xoffset ?? 0)).toFixed(2)} mm from T0 in X. A gap that big belongs in T1's endstop, not in an offset: T1 loses that much reach and prints refuse it (parking room). Move it once, Klipper restarts, then run VAOC again.`),
    (() => { const b = btn('btn sm primary', movingEndstop ? 'Moving…' : 'Move into T1\'s endstop', moveEndstop); b.dataset.needsHere = movingEndstop ? '1' : ''; return b; })());
  // ---- Get Z-offset (switch screen, design-t8 §3.14, mock-up ?s=switchdone|switchnoclick) ----
  const searchFloor = () => Number(svars().vaoc_switch_search_floor ?? zOff);
  async function getZ() {
    const ok = await modal('Get Z-offset?', h('div', {},
      h('p', {}, 'T0, then T1, go to their own switch centre and move down slowly until the switch clicks, then press it 5 times.'),
      h('p', {}, `Both nozzles must be clean and empty and cool below 50 °C first (the printer waits). It searches down to Z ${fmt(searchFloor())} at most.`)), [
      { label: 'Cancel', value: 'no' },
      { label: 'Get Z-offset', value: 'yes', kind: 'primary' },
    ]);
    if (ok !== 'yes') return;
    zRunning = true;
    zNoClick = null;
    switchMoved = true;
    staleProgress = progressNow();
    redraw();
    try {
      await mr.gcode('RAVEN_VAOC_GET_Z');
      const z = Number(svars().idex_zoffset ?? 0);
      toast(`T1 Z offset ${sgn(z)} mm: ${zBand(z).word}`);
      swTool = null;
    } catch (e) {
      const msg = (e as Error).message;
      if (/no trigger down to Z/i.test(msg)) zNoClick = searchFloor();
      else toast(`Get Z-offset: ${msg}`, true);
    } finally {
      zRunning = false;
      redraw();
    }
  }
  async function saveSearchFloor() {
    const err = searchFloorError(zText, zOff);
    if (err) return toast(err, true);
    if (await run(`RAVEN_VAOC_SET_SEARCH_FLOOR Z=${parseZ(zText).toFixed(2)}`, 'Search down to')) ((zEditing = false), (zNoClick = null), redraw());
  }
  function zCard(): HTMLElement {
    const c0 = clickZ(0);
    const c1 = clickZ(1);
    const tag = (v: number | undefined) => h('span', { class: v !== undefined ? 'tag g' : 'tag' }, v !== undefined ? 'saved' : 'not set');
    const zrow = (t: 0 | 1, v: number | undefined, text?: string) => h('tr', {}, h('td', {}, h('b', {}, `T${t}`)), h('td', {}, text ?? (v !== undefined ? `Z ${fmt(v)}` : '—')), h('td', {}, tag(v)));
    const card = h('div', { class: 'card' }, h('h3', {}, 'Z offset on the switch', h('span', { class: 'r' }, c0 === undefined || c1 === undefined ? 'first time on this printer' : '')),
      h('table', {}, h('tr', {}, h('th', {}, 'Toolhead'), h('th', {}, 'Switch presses at'), h('th', {}, '')),
        zNoClick !== null ? zrow(0, undefined, `no click down to Z ${fmt(zNoClick)}`) : zrow(0, c0), zrow(1, zNoClick !== null ? undefined : c1)));
    if (zNoClick !== null)
      card.append(h('div', { class: 'warn', style: 'margin:.5rem 0' }, `No click down to Z ${fmt(zNoClick)}${Math.abs(zNoClick - zOff) < 1e-6 ? ' (the tuning preset\'s lowest)' : ''}. Nothing saved. Check the nozzle is over the switch pin (Mainsail's Endstops shows `, h('b', {}, 'VAOC'), ': press the pin by hand to test it). If the nozzle is over the pin and there\'s still room under it, press Change below, enter a deeper Z, Save, then Get Z-offset again.'));
    else if (c0 !== undefined && c1 !== undefined) {
      const z = Number(svars().idex_zoffset ?? 0);
      const b = zBand(z);
      card.append(h('p', { class: 'note' }, 'T1 Z offset ', h('b', {}, `${sgn(z)} mm`), ' · ', h('span', { style: `color:var(${b.ok ? '--accent' : '--warn'})` }, b.word),
        '. Each toolhead goes to its own switch centre and moves down slowly until the switch clicks, then presses it 5 times for the exact height. Cold nozzles (below 50 °C).'));
    } else card.append(h('p', { class: 'note' }, 'Each toolhead goes to its own switch centre and moves down slowly until the switch clicks, then presses it 5 times for the exact height. Cold nozzles (below 50 °C). The height differs from printer to printer, so it\'s measured here once.'));
    // the search depth: locked, Change unlocks it with a warning, then Save / Cancel (user 2026-12-08)
    const field = h('div', { class: 'field', style: 'margin:.5rem 0' }, 'Search down to (lowest Z)');
    if (zEditing) {
      const inp = h('input', { class: 'input', style: 'min-width:6rem;width:6rem;padding-right:.8rem;border-color:var(--warn)', value: zText, inputmode: 'decimal' }) as HTMLInputElement;
      inp.addEventListener('input', () => (zText = inp.value));
      inp.addEventListener('keydown', (e) => e.key === 'Enter' && void saveSearchFloor());
      field.append(h('div', { class: 'row', style: 'gap:.4rem' }, inp, btn('btn sm primary', 'Save', saveSearchFloor), btn('btn sm', 'Cancel', () => ((zEditing = false), redraw()))));
      card.append(field, h('div', { class: 'warn', style: 'margin:.3rem 0 .5rem' }, `Deeper than the tuning preset's ${fmt(zOff)} is only safe when the nozzle is over the switch pin and there's room under it: if it misses the pin, the nozzle presses into the VAOC. Check first (Endstops: VAOC). Allowed ${fmt(zOff)} to ${fmt(zOff - 3)}.`));
      setTimeout(() => inp.focus(), 0);
    } else {
      field.append(h('div', { class: 'row', style: 'gap:.4rem' },
        h('input', { class: 'input', style: 'min-width:6rem;width:6rem;padding-right:.8rem;opacity:.5', value: fmt(searchFloor()), disabled: true }),
        (() => { const b = btn('btn sm', 'Change', () => ((zEditing = true), (zText = searchFloor().toFixed(2)), redraw())); b.dataset.needsHere = zRunning ? '1' : ''; return b; })()));
      card.append(field, h('span', { class: 'note', style: 'margin:0' }, `Tuning preset recommends ${fmt(zOff)} · saved for this printer`));
    }
    const go = btn('btn sm primary', zRunning ? 'Measuring…' : 'Get Z-offset', getZ);
    go.dataset.needsHere = zRunning || zEditing || !clean ? '1' : '';
    card.append(h('div', { class: 'row', style: 'gap:.4rem;margin-top:.5rem' }, go,
      h('span', { class: 'note', style: 'margin:0' }, zEditing ? 'after Save' : !clean ? 'needs the tick above' : zRunning ? 'see the console' : 'T0 then T1, about 1 minute')));
    return card;
  }
  // one click (Q629 = 2): the short box with the tick and Start VAOC; what's saved; the by-eye switch screen as a fallback
  function startCards(): HTMLElement[] {
    const tick = toggle(clean, (v) => ((clean = v), redraw()));
    const startBtn = btn('btn primary', '▶ Start VAOC', () => autoAlign(true), 'width:100%;justify-content:center');
    startBtn.dataset.needsHere = clean ? '' : '1';
    const card = h('div', { class: 'card' }, h('h3', {}, 'VAOC'),
      h('p', { class: 'note', style: 'margin:0 0 .7rem' }, 'The printer lines up the two nozzles by itself, about 5 minutes: T0 first, then T1, then the height of each nozzle on the switch. Keep your hands out of the printer; the round STOP stops it at once.'),
      h('label', { class: 'row', style: 'gap:.5rem;margin-bottom:.8rem' }, tick, 'Both toolheads unloaded and nozzles clean'),
      startBtn,
      h('p', { class: 'note' }, clean ? 'Start homes the printer first if needed.' : 'Needs the tick: the camera and the switch measure the bare nozzle, and the printer can\'t sense plastic on it.',
        ' ', h('a', { href: GUIDE, target: '_blank', rel: 'noopener' }, 'Guide')));
    const v = svars();
    const o = offset();
    const c0 = centre(0);
    const c1 = centre(1);
    const xyDone = !!(v as Record<string, unknown>).vaoc_xy_done;
    const savedCard = h('div', { class: 'card' }, h('h3', {}, 'Saved on this printer'),
      h('dl', { class: 'kv' },
        h('dt', {}, 'T1 offset'), h('dd', {}, xyDone ? `X ${sgn(o[0])} · Y ${sgn(o[1])}` : 'not measured yet'),
        ...(hasSwitch ? [h('dt', {}, 'T1 height'), h('dd', {}, v.vaoc_switch_t1_z !== undefined ? `${sgn(Number(v.idex_zoffset ?? 0))} mm` : 'not measured yet'),
          h('dt', {}, 'Switch T0'), h('dd', {}, c0 ? `X ${fmt(c0[0])} · Y ${fmt(c0[1])}` : 'from the camera'),
          h('dt', {}, 'Switch T1'), h('dd', {}, c1 ? `X ${fmt(c1[0])} · Y ${fmt(c1[1])}` : 'from the camera')] : [])),
      h('div', { class: 'row', style: 'gap:.4rem;margin-top:.7rem' },
        ...(xyDone ? [btn('btn sm', 'Last result', () => showResult())] : []),
        ...(hasSwitch ? [btn('btn sm', 'Switch by eye', () => ((byEye = true), redraw()))] : [])),
      ...(hasSwitch ? [h('p', { class: 'note' }, 'Each run works the switch centres out from the camera. "Switch by eye" is only a fallback.')] : []));
    return [card, savedCard, ...(bigX() ? [endstopCard()] : [])];
  }
  const nextTool = (): 0 | 1 | null => (redo !== null ? redo : !centre(0) ? 0 : !centre(1) ? 1 : null);
  function switchCards(): HTMLElement[] {
    const c0 = centre(0);
    const c1 = centre(1);
    const both = !!c0 && !!c1;
    const n = nextTool();
    const tick = toggle(clean, (v) => ((clean = v), redraw()));
    const before = h('div', { class: 'card' }, h('h3', {}, 'Before VAOC'),
      h('p', { class: 'note', style: 'margin:0 0 .6rem' }, 'Unload the filament from both toolheads and clean both nozzle tips of plastic residue: the camera and the switch measure the bare nozzle.'),
      h('label', { class: 'row', style: 'gap:.5rem' }, tick, 'Both toolheads unloaded and nozzles clean'));
    const row = (t: 0 | 1, c: [number, number] | null) => h('tr', {}, h('td', {}, h('b', {}, `T${t}`)), h('td', {}, c ? `X ${c[0].toFixed(2)} · Y ${c[1].toFixed(2)}` : '—'),
      h('td', {}, h('span', { class: c ? 'tag g' : 'tag' }, c ? 'saved' : 'not set')));
    let sw: HTMLElement;
    if (!hasSwitch) {
      sw = h('div', { class: 'card' }, h('h3', {}, 'Switch centre'), h('p', { class: 'note', style: 'margin:0' }, 'This printer has no VAOC switch ([raven_nozzle_probe]): VAOC does X/Y on the camera only.'));
    } else {
      sw = h('div', { class: 'card' }, h('h3', {}, 'Switch centre', !c0 && !c1 ? h('span', { class: 'r' }, 'first time on this printer') : null),
        h('table', {}, h('tr', {}, h('th', {}, 'Toolhead'), h('th', {}, 'Switch centre'), h('th', {}, '')), row(0, c0), row(1, c1)));
      if (n === null) {
        const gap = c0 && c1 ? Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) : 0;
        sw.append(h('p', { class: 'note' }, `Saved before, used for every VAOC run. T1's switch centre is ${gap.toFixed(2)} mm from T0's: that's T1's starting offset for the camera step when it has none yet.`),
          h('div', { class: 'row', style: 'gap:.4rem' }, btn('btn sm', 'Redo T0', () => ((redo = 0), redraw())), btn('btn sm', 'Redo T1', () => ((redo = 1), redraw()))));
      } else {
        const here = swTool === n && (activeT1() ? 1 : 0) === n;
        sw.append(h('p', { class: 'note' }, here
          ? `T${n} is over the switch. Jog until the nozzle sits on the middle of the switch, then Save. You can also jog from Mainsail: this page follows the live position.`
          : `Press "Go to switch: T${n}": ${n === 1 ? 'T0 parks and ' : ''}T${n} comes over ${centre(n) ? 'its saved switch centre' : 'where the switch should be'} at Z 0.`),
          h('div', { class: 'row', style: 'gap:.4rem' }, btn('btn sm', `Go to switch: T${n}`, () => goSwitch(n)),
            (() => { const b = btn('btn sm primary', `Save switch centre T${n}`, () => saveSwitch(n)); b.dataset.needsHere = here ? '' : '1'; return b; })()));
        if (n === 0 && !c1 && redo === null)
          sw.append(h('div', { class: 'row', style: 'gap:.4rem;margin-top:.4rem' }, (() => { const b = btn('btn sm', 'Go to switch: T1', () => goSwitch(1)); b.dataset.needsHere = '1'; return b; })(),
            h('span', { class: 'note', style: 'margin:0' }, 'after T0 is saved')));
        if (redo !== null) sw.append(h('div', { class: 'row', style: 'gap:.4rem;margin-top:.4rem' }, btn('btn sm', 'Cancel', () => ((redo = null), (swTool = null), redraw()))));
      }
    }
    const canStart = clean && (!hasSwitch || (both && redo === null));
    const startBtn = btn('btn primary', '▶ Start VAOC', start, 'width:100%;justify-content:center');
    startBtn.dataset.needsHere = canStart ? '' : '1';
    const vaocCard = h('div', { class: 'card' }, h('h3', {}, 'VAOC'), startBtn,
      h('p', { class: 'note' }, canStart ? 'Camera X/Y for T0 and T1, then Z on the switch. Leaving the page at any time puts the printer back to normal.'
        : hasSwitch ? 'Needs the tick above and both switch centres saved.' : 'Needs the tick above.'));
    jogTitle.firstChild!.textContent = `Jog T${swTool ?? 0}`;
    jogNote.textContent = `Below Z 0 only over the VAOC; never lower than Z ${zStop().toFixed(2).replace('-', '−')}.`;
    const zc = hasSwitch && both && redo === null && have.has('RAVEN_VAOC_GET_Z') ? [zCard()] : [];
    const back = h('div', { class: 'row', style: 'gap:.4rem' }, btn('btn sm', '← Back to one-click VAOC', () => ((byEye = false), (redo = null), (swTool = null), redraw())));
    return [back, before, sw, ...zc, ...(swTool !== null ? [jogCard] : []), ...(bigX() && swTool === null ? [endstopCard()] : []), vaocCard];
  }

  // the left side on the switch step: a drawing of the VAOC (top + side view) with the live nozzle, instead of the camera
  const preSvg = h('div', { style: 'width:100%;height:100%;display:flex;align-items:center;justify-content:center' });
  const liveTxt = h('span', {}, '');
  const pre = h('div', { class: 'cam', style: 'background:#111316;padding:1rem' }, preSvg, h('div', { class: 'tl' }), h('div', { class: 'br' }, h('div', { class: 'glass' }, liveTxt)));
  function drawPre() {
    // the real nozzle (motion_report): during a switch press toolhead.position already shows the probe's floor
    // (click − 1 mm) while the nozzle stops at the click, so the drawing showed it below the limit
    const live = mr.status.motion_report?.live_position;
    const p = live && live.length >= 3 ? live : pos();
    liveTxt.textContent = `Live: X ${fmt(p[0]!)} · Y ${fmt(p[1]!)} · Z ${fmt(p[2]!)}`;
    const g = '#72b41a';
    const m = '#9ba1a6';
    const t = activeT1() ? 1 : 0;
    const target = centre(t as 0 | 1) ?? defSpot;
    const near = overVaoc(p) && Math.abs(p[0]! - target[0]) < 12 && Math.abs(p[1]! - target[1]) < 12;
    const both = hasSwitch && !!centre(0) && !!centre(1) && redo === null;
    const nx = 440 + Math.max(-50, Math.min(50, (p[0]! - target[0]) * 6));
    const ny = 155 - Math.max(-50, Math.min(50, (p[1]! - target[1]) * 6));
    const zy = Math.max(285, Math.min(372, 320 - p[2]! * (46 / -zStop())));
    preSvg.innerHTML = `<svg viewBox="0 0 640 420" width="100%" style="max-height:100%">
  <text x="20" y="30" fill="${m}" font-size="14">Top view · VAOC (behind the bed)</text>
  <rect x="60" y="60" width="520" height="190" rx="14" fill="#1b1e22" stroke="#33383e"/>
  <circle cx="190" cy="155" r="52" fill="#0c0e10" stroke="#33383e" stroke-width="2"/><text x="190" y="235" fill="${m}" font-size="13" text-anchor="middle">camera</text>
  <rect x="400" y="115" width="80" height="80" rx="8" fill="#23272c" stroke="#4a5058"/><circle cx="440" cy="155" r="14" fill="#2c3137" stroke="#5f6670"/><text x="440" y="235" fill="${m}" font-size="13" text-anchor="middle">switch</text>
  <path d="M440 100V210M385 155H495" stroke="${g}" stroke-width="1.2" stroke-dasharray="4 4" opacity=".7"/>
  ${both && !near ? `<circle cx="440" cy="155" r="9" fill="none" stroke="${g}" stroke-width="3"/><text x="458" y="128" fill="${g}" font-size="13">T0 ✓  T1 ✓</text>` : ''}
  ${near ? `<circle cx="${nx}" cy="${ny}" r="9" fill="${g}" opacity=".85"/><text x="${nx + 14}" y="${ny - 15}" fill="${g}" font-size="13">T${t} nozzle</text>` : ''}
  ${!near && !both && hasSwitch ? `<text x="440" y="90" fill="${m}" font-size="13" text-anchor="middle">no nozzle over the switch</text>` : ''}
  <text x="20" y="290" fill="${m}" font-size="14">Side view · how high the nozzle is</text>
  <rect x="380" y="380" width="120" height="24" rx="4" fill="#23272c" stroke="#4a5058"/><rect x="430" y="366" width="20" height="14" fill="#2c3137" stroke="#5f6670"/>
  <path d="M60 366H600" stroke="#f59e0b" stroke-dasharray="6 5"/><text x="60" y="358" fill="#f59e0b" font-size="12">jog stops here: Z ${fmt(zStop())} (0.5 mm above ${clickZ(0) !== undefined && clickZ(1) !== undefined ? 'where the switch clicks' : 'the lowest the switch allows'})</text>
  <path d="M60 320H600" stroke="#33383e"/><text x="60" y="314" fill="${m}" font-size="12">Z 0: "Go to switch" arrives here</text>
  ${clickZ(t as 0 | 1) !== undefined ? `<path d="M60 372H600" stroke="${g}" stroke-dasharray="2 3"/><text x="600" y="358" fill="${g}" font-size="12" text-anchor="end">clicks: T${t} ${fmt(clickZ(t as 0 | 1)!)}</text>` : ''}
  ${hasSwitch ? `<path d="M60 398H600" stroke="#ef4444" stroke-dasharray="6 5"/><text x="60" y="416" fill="#ef4444" font-size="12">Get Z-offset searches down to Z ${fmt(searchFloor())} at most</text>` : ''}
  ${near ? `<path d="M${nx - 8} ${zy - 18}l8 18 8-18z" fill="${g}"/><text x="${nx + 18}" y="${zy - 6}" fill="${g}" font-size="12">Z ${fmt(p[2]!)}</text>` : ''}
 </svg>`;
  }

  // ---- round STOP (Q627): Moonraker's emergency stop (= M112), shown while VAOC runs ----
  const stopBtn = h('button', { class: 'estop', title: 'Emergency stop (Klipper shuts down)', onclick: () => void emergency() }, 'STOP');
  const vaocStarted = () => !!(mr.status['gcode_macro _RAVEN_VAOC_STATE'] as { started?: boolean } | undefined)?.started;
  async function emergency() {
    autoStop = true;
    estopped = true;
    redraw();
    try {
      await mr.emergencyStop();
    } catch (e) {
      toast(`Emergency stop: ${(e as Error).message}. Use the printer's power switch if it still moves.`, true);
    }
  }
  async function restartKlipper() {
    await mr.call('printer.firmware_restart').catch((e) => toast(`Restart: ${(e as Error).message}`, true));
    ((estopped = false), (finished = false), (autoMode = 'off'), (step = 0), (ref = null), (oneClick = false), (byEye = false), (focusTool = null), (afterFocus = null));
    redraw();
  }

  /** a nozzle works on the switch (no camera picture to show): the first step, Get Z-offset, the automatic Z step */
  function atSwitch(): boolean {
    return step === 0 || zRunning || autoSteps.z?.state === 'on';
  }

  function redraw() {
    // the switch steps show the VAOC drawing (top + side view, live nozzle), the camera steps the camera; the steps strip
    // moves along. Q632 (user 2026-12-21): also while Get Z-offset / the automatic run's Z step works on the switch
    const left = atSwitch() ? pre : cam;
    if (el.firstChild !== left) el.replaceChildren(left, side);
    left.querySelector('.tl')!.replaceChildren(stepsBox);
    if (atSwitch()) drawPre();
    drawSteps();
    renderSide();
    applyLock();
    brGlass.replaceChildren(fpsTxt, autoMode === 'run' || zRunning ? snapTxt : zFocusBtn);
    if (progressBox.parentNode !== left) left.append(progressBox);
    // STOP lives in the sidebar, above Back to Mainsail (user 2026-12-21)
    const slot = document.getElementById('side-stop');
    if (slot && stopBtn.parentNode !== slot) slot.append(stopBtn);
  }
  // Auto align running, Get Z-offset measuring, a button's command still running, or the printer busy: every button that
  // moves the printer (and the camera Settings) waits
  function applyLock() {
    const lock = isLocked();
    [...moveBtns, ...dynBtns].forEach((b) => (b.disabled = !ready || lock || b.dataset.needsHere === '1' ||
      (b.dataset.needsStart === '1' && step === 0 && !(b.dataset.jog === '1' && swTool !== null))));
    if (!ready) for (const b of [...moveBtns, ...dynBtns]) b.title = 'Needs the RavenOS VAOC macros (RAVEN_VAOC_*)';
    pop?.querySelectorAll<HTMLButtonElement | HTMLInputElement>('[data-cam-ctl] button, [data-cam-ctl] input').forEach((c) => (c.disabled = lock));
    el.classList.toggle('busy', lock);
    stopBtn.style.display = !estopped && (autoRunning || zRunning || busy > 0 || vaocStarted()) ? '' : 'none';
    updateProgress();
  }

  // design "Jog by hand from anywhere" (user 2026-12-21): leave the automatic, jog the toolhead that is active now;
  // saves nothing and changes no tool (only "T0 centred" / "Save T1 offset" / "Save focus" save)
  function jogByHand() {
    if (autoMode === 'run') {
      jogWhenStopped = true;
      autoStop = true;
      return toast('Stopping after the current move, then jog by hand…');
    }
    autoMode = 'off';
    focusTool = null;
    afterFocus = null;
    step = activeT1() ? 2 : 1;
    redraw();
  }

  // ---- one click (Q627): focus by Z, find a nozzle that isn't in the picture ----
  // 2026-12-21 fix (design "Finding T0 when the camera spot is off"): coarse focus looks for the tip in the whole picture at every
  // step and stops at the first height it's seen; the tip is then centred (two 0.5 mm test moves) and fine focus scores the middle
  async function autoFocusTool(t: 0 | 1, ringR?: number) {
    const q2 = await mr.call<{ status: { toolhead: { position: number[]; axis_minimum: number[] }; gcode_move: { homing_origin: number[] } } }>(
      'printer.objects.query', { objects: { toolhead: ['position', 'axis_minimum'], gcode_move: ['homing_origin'] } });
    const z0 = q2.status.toolhead.position[2]!;
    const oz = q2.status.gcode_move.homing_origin[2]!;
    const zcp = svars().idex_zcontrolpoint;
    // a known sharp height (this tool's, T0's for T1, or the reference) → start 1.5 mm above it; none → where the tool is
    const known = focusZ(t) ?? (t === 1 ? focusZ(0) : null) ?? (zcp !== undefined ? Number(zcp) : null);
    const start = known !== null ? Math.min(known + 1.5, safeZ) : z0;
    const id: PageStep = t === 0 ? 'f0' : 't1';
    const label = `T${t}`;
    let moved: [number, number] = [0, 0];
    const say = (text: string) => ((autoSteps[id] = { state: 'on', text }), redraw());
    const res = await autoFocus({
      moveZ: async (z) => void (await mr.gcode(`_RAVEN_VAOC_MOVE Z=${(z - oz).toFixed(4)} F=300`)),
      score: (ph) => (ph === 'coarse' ? frameScore() : centreScore()),
      stopped: () => autoStop || !alive,
      report: (z, sc, ph) => {
        console.info(`[vaoc focus] T${t} ${ph} Z ${z.toFixed(3)} score ${sc.toFixed(1)}`);
        autoSteps[id] = { state: 'on', text: `Focus T${t}: Z ${fmt3(z)}, sharpness ${sc.toFixed(0)}${ph === 'coarse' ? ' (searching)' : ' (fine)'}` };
        redraw();
      },
      seen: () => seen(ringR, 2, 2),
      search: async () => {
        const j = await searchNozzle(label, id, ringR);
        if (!j) return false;
        moved = [moved[0] + j[0], moved[1] + j[1]];
        return true;
      },
      centre: async () => {
        say(`${label}'s tip seen: centring it…`);
        const d = 0.5;
        const p0 = await tipNow(ringR);
        if (!p0 || !lastSeen) throw new Error(`Centre: ${label}'s tip was seen once, then not again. Check the LED and that the nozzle tip is clean.`);
        const { w, h } = lastSeen;
        // a test move that loses the tip (it sat at the picture's edge) goes back and tries the other way
        const test = async (ax: 'X' | 'Y'): Promise<[{ x: number; y: number }, number]> => {
          for (const sgn of [1, -1]) {
            if (autoStop || !alive) throw new Error('Centre: Stopped by you');
            await mr.gcode(`_RAVEN_VAOC_MOVE D${ax}=${(sgn * d).toFixed(3)} F=600`);
            const p = await tipNow(ringR);
            await mr.gcode(`_RAVEN_VAOC_MOVE D${ax}=${(-sgn * d).toFixed(3)} F=600`);
            if (p) return [p, sgn * d];
          }
          throw new Error(`Centre: ${label}'s tip left the picture on a 0.5 mm test move in ${ax}, both ways. Check the LED and that the nozzle tip is clean.`);
        };
        const [pX, dx] = await test('X');
        const [pY, dy] = await test('Y');
        const m = centreMove(p0, pX, pY, dx, dy, w, h);
        if (!m) throw new Error(`Centre: the test moves didn't show which way the camera looks (the tip hardly moved). Check the camera is fixed and the LED is on.`);
        if (Math.abs(m[0]) > 8 || Math.abs(m[1]) > 4) throw new Error(`Centre: ${label}'s tip would need ${m[0].toFixed(1)} / ${m[1].toFixed(1)} mm to reach the middle, more than allowed. Check the VAOC camera spot in the setup.`);
        await mr.gcode(`_RAVEN_VAOC_MOVE DX=${m[0].toFixed(3)} DY=${m[1].toFixed(3)} F=600`);
        moved = [moved[0] + m[0], moved[1] + m[1]];
        if (t === 1 && (moved[0] || moved[1])) {
          // T1 sat `moved` away from where its offset put it: its offset grows by −moved (undone if the run doesn't finish)
          await mr.gcode(`RAVEN_VAOC_ADJUST_OFFSET DX=${(-moved[0]).toFixed(4)} DY=${(-moved[1]).toFixed(4)}`);
          await mr.gcode('RAVEN_VAOC_LOAD_TOOL T=1');
          moved = [0, 0];
        }
        say(`${label} centred, fine focus…`);
      },
    }, {
      ...FOCUS, start, floor: q2.status.toolhead.axis_minimum[2]! + 1,
      // 2026-12-21 T1 fix: T1 is looked for at T0's sharp height (sideways, never by going down), fine focus ±1 mm
      ...(t === 1 && focusZ(0) !== null ? { at: focusZ(0)!, span: 1 } : {}),
    });
    if (!res.ok) return res;
    await mr.gcode(`RAVEN_VAOC_SAVE_FOCUS T=${t}`);
    await new Promise((r) => setTimeout(r, 300)); // the saved height arrives with the next status update
    await persistFocus(t);
    return res;
  }
  /** look around (searchPlan) until the nozzle is in the picture; the offset it was found at, or null (moved back) */
  async function searchNozzle(label: string, id: PageStep, ringR?: number): Promise<[number, number] | null> {
    const q2 = await mr.call<{ status: { toolhead: { position: number[]; axis_minimum: number[]; axis_maximum: number[] } } }>(
      'printer.objects.query', { objects: { toolhead: ['position', 'axis_minimum', 'axis_maximum'] } });
    const { position: p0, axis_minimum: lo, axis_maximum: hi } = q2.status.toolhead;
    let at: [number, number] = [0, 0];
    const go = async (x: number, y: number) => {
      if (x === at[0] && y === at[1]) return;
      await mr.gcode(`_RAVEN_VAOC_MOVE DX=${(x - at[0]).toFixed(3)} DY=${(y - at[1]).toFixed(3)} F=1200`);
      at = [x, y];
    };
    for (const [x, y] of searchPlan()) {
      if (autoStop || !alive) return null;
      const tx = p0[0]! + x;
      const ty = p0[1]! + y;
      if (tx < lo[0]! + 1 || tx > hi[0]! - 1 || ty < lo[1]! || ty > hi[1]!) continue;
      await go(x, y);
      autoSteps[id] = { state: 'on', text: x || y ? `${label} isn't in the picture: looking ${x >= 0 ? '+' : ''}${x} / ${y >= 0 ? '+' : ''}${y} mm` : `Looking for ${label}'s nozzle…` };
      redraw();
      // a blurred picture can make a ring twice in a row: a second, separate look must find it too (rehearsal 2)
      if ((await seen(ringR)) && (await seen(ringR))) return at;
    }
    await go(0, 0);
    return null;
  }
  /** before Auto align: home, T0 over the camera, focus T0, find T0. Why it can't go on, or null */
  async function oneClickPrefix(): Promise<string | null> {
    try {
      autoSteps.start = { state: 'on', text: 'Homing if needed, T1 parks next to the camera, T0 over the camera…' };
      redraw();
      await mr.gcode(`RAVEN_VAOC_START\n${claim}\nRAVEN_VAOC_LOAD_TOOL T=0`);
      ((step = 1), (ref = null), (handSaved = false), (zRan = false), (led = true));
      autoSteps.start = { state: 'ok', text: 'T0 over the camera, LED on' };
      redraw();
      await new Promise((r) => setTimeout(r, 1500)); // the camera adjusts to the LED
      if (autoStop) return 'Stopped by you, nothing saved';
      autoSteps.f0 = { state: 'on', text: 'Focusing T0…' };
      const f = await autoFocusTool(0);
      if (!f.ok) return (autoSteps.f0 = { state: 'bad', text: 'Focus T0 failed' }), f.reason ?? 'Focus T0 failed';
      autoSteps.f0 = { state: 'ok', text: `T0 centred, sharp at Z ${fmt3(f.z!)}` };
      if (autoStop) return 'Stopped by you, nothing saved';
      return null;
    } catch (e) {
      return `Printer error: ${(e as Error).message}`;
    }
  }
  /** Auto align's hook: T1 has come over the camera → find it (its offset follows), focus it */
  async function t1Ready(t0: Circle): Promise<string | null> {
    // T1 at T0's sharp height: in the picture, else the 2 mm search sideways; centring, its offset and fine focus follow inside the focus
    const f = await autoFocusTool(1, t0.r);
    if (autoStop) return 'Stopped by you, nothing saved';
    if (!f.ok) return f.reason ?? 'Focus T1 failed';
    autoSteps.t1 = { state: 'on', text: `T1 sharp at Z ${fmt3(f.z!)}, aligning…` };
    redraw();
    return null;
  }

  async function autoAlign(one = false) {
    if (autoRunning) return;
    // Q142: Auto align moves T1 to its own sharp height: the first time, T1 is focused before it starts
    if (!one && hasFocus && focusZ(1) === null) {
      toast('T1 has no sharp height yet: focus T1 first, then Auto align starts.');
      if (!(await run('RAVEN_VAOC_LOAD_TOOL T=1', 'Load T1'))) return;
      enterFocus(1, async () => {
        if (await run('RAVEN_VAOC_LOAD_TOOL T=0', 'Load T0')) await autoAlign();
      });
      return redraw();
    }
    if (!one && !led) {
      if (!(await run('RAVEN_VAOC_LED ON=1', 'LED'))) return;
      await new Promise((r) => setTimeout(r, 1500)); // the camera adjusts to the light first
    }
    // T1 over the camera (after a jog run or a stop): T0 back first, Auto align starts from T0
    if (!one && activeT1() && !(await run('RAVEN_VAOC_LOAD_TOOL T=0', 'Load T0'))) return;
    oneClick = one;
    estopped = false;
    autoRunning = true;
    autoStop = false;
    jogWhenStopped = false;
    autoMode = 'run';
    autoSteps = {};
    autoRounds = [];
    zFailed = false;
    xySaved = false;
    finished = false;
    autoBefore = offset();
    autoStart = performance.now();
    overlay = null;
    staleProgress = progressNow();
    const tick = setInterval(() => (timer.textContent = mmss((performance.now() - autoStart) / 1000)), 500);
    redraw();
    const pre = one ? await oneClickPrefix() : null;
    const res = pre ? { ok: false, reason: pre, rounds: [], t0Rounds: [] } : await runAutoAlign({
      ...(one ? { t1Loaded: t1Ready } : {}),
      gcode: async (g) => {
        await mr.gcode(g);
        if (g === 'RAVEN_VAOC_SET_REFERENCE') {
          const p = pos();
          ref = [p[0]!, p[1]!];
        }
      },
      snap: grab,
      stopped: () => autoStop || !alive,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      report: (e: AutoEvent) => {
        if (e.kind === 'snap') {
          snapTxt.textContent = `snapshot ${e.n} / ${e.of}`;
          overlay = { found: e.circle, target: e.target ?? null, label: e.label ?? '' };
          return;
        }
        if (e.kind === 'step') autoSteps[e.id] = { state: e.state, text: e.text };
        if (e.kind === 'round') {
          autoRounds.push({ tool: e.tool, n: e.n, dx: e.dx, dy: e.dy, pass: e.pass });
          if (e.tool === 1 && autoSteps.t1) autoSteps.t1 = { state: 'on', text: `Round ${e.n}: ${sgn(e.dx)} / ${sgn(e.dy)} mm${e.corrected ? ' → corrected' : ' ✓'}` };
        }
        redraw();
      },
    });
    overlay = null;
    xySaved = res.ok;
    if (res.ok && alive) {
      // X/Y saved: straight on to Z on the switch (T0 then T1, each on its own switch centre), then back to normal
      if (hasSwitch) {
        autoSteps.z = { state: 'on', text: 'Z offset on the switch: nozzles cool to 50 °C, then T0 and T1 each press the switch…' };
        redraw();
        try {
          await mr.gcode('RAVEN_VAOC_Z_OFFSET');
          zRan = true;
          await new Promise((r) => setTimeout(r, 800)); // the saved value arrives with the next status update
          const zo = Number(svars().idex_zoffset ?? 0);
          autoSteps.z = { state: 'ok', text: `T1 Z offset to T0: ${sgn(zo)} mm` };
        } catch (e) {
          autoSteps.z = { state: 'bad', text: 'Z offset on the switch failed' };
          zFailed = true;
          autoReason = `Z offset on the switch: ${(e as Error).message}`;
        }
      }
      if (!zFailed) {
        autoSteps.end = { state: 'on', text: 'Finishing: printer back to normal…' };
        redraw();
        if (await run('RAVEN_VAOC_END', 'Finish')) {
          autoSteps.end = { state: 'ok', text: 'Printer back to normal: T1 parked, LED and fans off' };
          finished = true;
          handSaved = false;
          switchMoved = false;
        } else autoSteps.end = { state: 'bad', text: 'Finish failed: see the console' };
      }
    }
    clearInterval(tick);
    autoRunning = false;
    autoSecs = (performance.now() - autoStart) / 1000;
    if (res.ok && finished) {
      autoMode = 'done';
      step = 3;
      redraw();
      void showResult('checked');
    } else if (res.ok && !zFailed) {
      autoMode = 'fail';
      autoReason = 'VAOC didn\'t finish: see the console. Leaving the page puts the printer back to normal.';
    } else {
      autoMode = 'fail';
      if (!zFailed) autoReason = res.reason ?? 'Stopped';
    }
    if (jogWhenStopped) {
      jogWhenStopped = false;
      if (autoMode === 'fail' && !zFailed) return jogByHand();
    }
    redraw();
  }

  // the page follows the printer's VAOC state (started from Mainsail, another page or a reload), not only its own Start button
  const syncStarted = () => {
    if (autoRunning || finished) return false;
    const started = (mr.status['gcode_macro _RAVEN_VAOC_STATE'] as { started?: boolean } | undefined)?.started;
    if (started === undefined) return false;
    if (started && step === 0) step = activeT1() ? 2 : 1;
    else if (!started && step !== 0) ((step = 0), (ref = null), (autoMode = 'off'), (focusTool = null), (afterFocus = null));
    else return false;
    return true;
  };
  if (syncStarted()) redraw();

  let svvKey = JSON.stringify(svars());
  let wasBusy = printerBusy();
  let wasAtSwitch = atSwitch();
  let ownerWas = owner();
  const offStatus = mr.onStatus((s) => {
    if (owner() !== ownerWas) ((ownerWas = owner()), redraw());
    if (printerBusy() !== wasBusy) ((wasBusy = printerBusy()), applyLock());
    else if ('gcode_macro _RAVEN_VAOC_STATE' in s) updateProgress();
    if (syncStarted()) redraw();
    else if (atSwitch() !== wasAtSwitch) ((wasAtSwitch = atSwitch()), redraw());
    else if (step === 0 || finished) {
      const k = JSON.stringify(svars());
      if (k !== svvKey) ((svvKey = k), redraw());
      else if (step === 0) drawPre();
    } else if (atSwitch()) drawPre();
    const st = s['gcode_macro _RAVEN_VAOC_STATE'] as { offset_z?: number; led?: boolean } | undefined;
    if (st?.offset_z !== undefined) offZ.replaceChildren(`${st.offset_z >= 0 ? '+' : ''}${Number(st.offset_z).toFixed(3)} `, h('span', { class: 'tag' }, 'Beacon'));
    if (st?.led !== undefined) led = !!st.led;
    ledBtn.textContent = led ? '💡 LED on' : '💡 LED off';
    if (ref && activeT1()) {
      const p = s.toolhead?.position ?? [0, 0];
      const f = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(3)}`;
      // the offset Save would store (idex_xoffset = T0's spot minus T1's position), same sign as the rest of the page
      offX.textContent = f(ref[0] - p[0]!);
      offY.textContent = f(ref[1] - p[1]!);
    }
  });

  // Q123: leaving VAOC (back to Mainsail, another page, tab closed) puts the printer back to normal, as Finish does:
  // Auto align's unsaved corrections undone, Z safe, Y middle, T1 parked, T0 in the X middle, LED/fans off, offsets back
  let ended = false;
  const endOnLeave = () => {
    if (ended) return;
    // a page that only watched never ends another page's run
    if (otherDrives()) return;
    const started = (mr.status['gcode_macro _RAVEN_VAOC_STATE'] as { started?: boolean } | undefined)?.started;
    if (!started && !switchMoved) return;
    ended = true;
    // keepalive: the request still goes out while the page closes
    void fetch('/printer/gcode/script', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ script: 'RAVEN_VAOC_END' }) }).catch(() => {});
  };
  window.addEventListener('pagehide', endOnLeave);

  // Q626 = 2: the first time VAOC opens on this printer, a pop-up with the steps (then never again: vaoc_guide_seen)
  function firstTime() {
    const startB = h('button', { class: 'btn primary' }, 'Start VAOC');
    startB.disabled = !clean;
    const tick = toggle(clean, (v) => ((clean = v), (startB.disabled = !v)));
    const bg = h('div', { class: 'modal-bg' });
    const close = () => (bg.remove(), redraw());
    startB.onclick = () => (close(), void autoAlign(true));
    bg.append(h('div', { class: 'modal', role: 'dialog' },
      h('h2', {}, 'VAOC: line up the two nozzles'),
      h('ol', { style: 'margin:.4rem 0 0 1.2rem;color:var(--text-2);line-height:1.5' },
        h('li', {}, 'Both toolheads empty and both nozzles clean (no plastic on the tip).'),
        h('li', {}, 'Nothing on the bed near the back. Keep hands out of the printer.'),
        h('li', {}, 'Click ', h('b', {}, 'Start VAOC'), '. The printer does the rest by itself (about 5 minutes): homes, finds each nozzle with the camera, centres it, works out the switch, measures the height of each nozzle on the switch.'),
        h('li', {}, 'Something wrong? Press the round ', h('b', {}, 'STOP'), ' button on the left.')),
      h('label', { class: 'row', style: 'gap:.5rem;margin-top:1rem' }, tick, 'Both toolheads unloaded and nozzles clean'),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: GUIDE, target: '_blank', rel: 'noopener', style: 'margin-right:auto' }, 'Guide'),
        h('button', { class: 'btn', onclick: close }, 'Not now'), startB)));
    document.body.append(bg);
    void mr.gcode('SAVE_VARIABLE VARIABLE=vaoc_guide_seen VALUE=1').catch(() => {});
  }

  // Q640 = 2: hide the page's many small moves in Mainsail's console (one Mainsail filter, added once)
  void ensureVaocConsoleFilter(mr).catch(() => {});

  redraw();
  void camLoop();
  void printerCamLoop();
  if (ready && step === 0 && !finished && svars().vaoc_guide_seen === undefined && new URLSearchParams(location.search).get('result') !== '1') firstTime();
  // ?result=1: show the VAOC result again from the saved values (no motion; prints the result lines in the console too)
  if (new URLSearchParams(location.search).get('result') === '1') void showResult();

  return {
    crumb,
    el,
    leave: () => {
      alive = false;
      autoStop = true;
      if (progTick) clearInterval(progTick);
      offStatus();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('pagehide', endOnLeave);
      endOnLeave();
    },
  };
}
