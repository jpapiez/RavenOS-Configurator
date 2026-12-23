// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Analysis macros: list, run (records every sequence), open recordings.

import { h, modal, toast, fmtTime } from '../ui';
import { mr } from '../moonraker';
import { findSensors, stream, SampleBuffer, type Sensor } from '../accel';
import { defaultMacros, fanNoise, t1CarriageCheck, LATER_STARTERS, STARTERS_KEY, listRecordings, loadMacros, saveMacros, saveRecording, loadRecording, fileTime, LIVE_ID, CONSOLE_ID, AXES, type Macro } from '../store';
import { savePicture, PICTURE_DIR } from '../picture';
import type { Screen } from '../main';
import { ConsoleLines, progressDone, progressPlan, usableCams } from '../run-watch';
import type { Webcam } from '../vaoc-auto';

type Settings = Record<string, Record<string, unknown> | undefined>;

/** The starters from LATER_STARTERS a printer can use (hardware decides). Mock-up: T1 check with Toolhead T1, Fan noise with Toolhead T0. */
function laterStarters(names: string[], sensors: Sensor[], cfg: Settings): Macro[] {
  const out: Macro[] = [];
  const find = (t: string) => sensors.find((s) => s.object.includes(`toolboard_${t}`));
  const sx = cfg['stepper_x'], dc = cfg['dual_carriage'];
  for (const n of names) {
    if (n === 'T1 carriage check') {
      const t1 = find('t1');
      // classic [dual_carriage] on X only; T0 parks 2 mm inside its own end, T1 likewise at the other end
      if (t1 && dc && String(dc['axis'] ?? 'x') === 'x' && typeof sx?.['position_min'] === 'number' && typeof dc['position_max'] === 'number')
        out.push(t1CarriageCheck(t1.object, { t0Park: +(sx['position_min'] as number + 2).toFixed(1), t1Park: +(dc['position_max'] as number - 2).toFixed(1) }));
    } else if (n === 'Fan noise') {
      const s = find('t0') ?? sensors[0];
      if (s) out.push(fanNoise(s.object));
    }
  }
  return out;
}

/** Macros of this printer; a new printer gets the starter set once, starters added later are offered once (by name). */
export async function getMacros(): Promise<Macro[]> {
  const list = await loadMacros();
  const offered = list ? await mr.dbGet<string[]>('ravenos', STARTERS_KEY, []) : [];
  const todo = LATER_STARTERS.filter((n) => !offered.includes(n));
  if (list && !todo.length) return list;
  const [sensors, cfgRes] = await Promise.all([
    findSensors(),
    mr.call<{ status: { configfile?: { settings?: Settings } } }>('printer.objects.query', { objects: { configfile: ['settings'] } }).catch(() => null),
  ]);
  const cfg = cfgRes?.status.configfile?.settings ?? {};
  // Q72 = 2: the Beacon when there is one (findSensors puts it first)
  const base = list ?? (sensors.length ? defaultMacros(sensors[0]!.object, String(cfg['printer']?.['kinematics'] ?? '').includes('corexy') || !!cfg['dual_carriage']) : []);
  const add = laterStarters(todo, sensors, cfg).filter((m) => !base.some((b) => b.name === m.name));
  const all = [...base, ...add];
  await saveMacros(all);
  await mr.dbSet('ravenos', STARTERS_KEY, [...offered, ...todo]);
  return all;
}

export async function macrosScreen(): Promise<Screen> {
  const [macros, sensors] = await Promise.all([getMacros(), findSensors()]);
  const label = (obj: string) => sensors.find((s) => s.object === obj)?.label ?? `${obj} (not in config)`;
  const counts = await Promise.all([...macros.map((m) => listRecordings(m.id).catch(() => [])), listRecordings(LIVE_ID).catch(() => []), listRecordings(CONSOLE_ID).catch(() => [])]);
  const consoleRecs = counts.pop()!;
  void consolePictures(consoleRecs);

  const rows = macros.map((m, i) => {
    const recs = counts[i]!;
    const accs = [...new Set(m.sequences.map((s) => label(s.sensor)))].join(', ');
    return h('tr', {},
      h('td', {}, h('b', {}, m.name)),
      h('td', { style: 'color:var(--text-2)' }, m.description),
      h('td', {}, m.sequences.length),
      h('td', {}, accs || '–'),
      h('td', {}, recs.length),
      h('td', {}, m.lastRun ? fmtTime(m.lastRun) : 'never'),
      h('td', { style: 'white-space:nowrap' },
        h('button', { class: 'btn sm primary', disabled: !m.sequences.length, onclick: () => runMacro(m, sensors) }, '▶ Run'), ' ',
        h('a', { class: 'btn sm', href: recs.length ? `#run/${m.id}/${recs[0]}` : undefined, 'aria-disabled': String(!recs.length), style: recs.length ? '' : 'opacity:.4;pointer-events:none' }, 'Recordings'), ' ',
        h('a', { class: 'btn sm', href: `#edit/${m.id}` }, 'Edit'),
      ),
    );
  });
  const live = counts[counts.length - 1]!;
  if (live.length)
    rows.push(
      h('tr', {},
        h('td', {}, h('b', {}, 'Live recordings')),
        h('td', { style: 'color:var(--text-2)' }, 'Saved from Realtime Analysis'),
        h('td', {}, '–'), h('td', {}, '–'), h('td', {}, live.length), h('td', {}, '–'),
        h('td', {}, h('a', { class: 'btn sm', href: `#run/${LIVE_ID}/${live[0]}` }, 'Recordings')),
      ),
    );

  if (consoleRecs.length)
    rows.push(
      h('tr', {},
        h('td', {}, h('b', {}, 'Console graphs')),
        h('td', { style: 'color:var(--text-2)' }, 'Saved by SHAPER_GRAPHS and BELT_GRAPH in the console'),
        h('td', {}, '–'), h('td', {}, '–'), h('td', {}, consoleRecs.length), h('td', {}, fmtTime(fileTime(consoleRecs[0]!))),
        h('td', {}, h('a', { class: 'btn sm', href: `#run/${CONSOLE_ID}/${consoleRecs[0]}` }, 'Recordings')),
      ),
    );

  const el = h('div', {},
    h('div', { class: 'row' },
      h('div', {}, h('h1', { class: 'title' }, 'Analysis macros'), h('p', { class: 'lead' }, 'A macro is a list of moves the printer runs while an accelerometer records. Use them to check belts, compare before/after a change, and find the best input shaper.')),
      h('a', { class: 'btn primary', style: 'margin-left:auto', href: '#edit/new' }, '+ New macro'),
    ),
    rows.length
      ? h('div', { class: 'card', style: 'padding:.4rem .6rem;overflow:auto' },
          h('table', {},
            h('thead', {}, h('tr', {}, ...['Name', 'What it does', 'Sequences', 'Accelerometer', 'Recordings', 'Last run', ''].map((t) => h('th', {}, t)))),
            h('tbody', {}, rows),
          ))
      : h('div', { class: 'card empty' }, sensors.length ? 'No macros yet. Press "+ New macro".' : 'No accelerometer in this printer\'s config, so there is nothing to record with.'),
    h('p', { class: 'note' }, 'Macros are saved on the printer (Moonraker database), so every PC and phone sees the same list. Running one moves the printer: the Run button asks first.'),
  );
  return { crumb: ['Analysis', h('b', {}, 'Analysis macros')], el };
}

/** Asks first, then runs every sequence while recording, saves the recording and opens it. */
/** Q647 = 1: a console run gets its picture the first time this page is opened afterwards (nothing drawn on the Pi). */
async function consolePictures(files: string[]): Promise<void> {
  if (!files.length) return;
  const have = await mr.listAll(PICTURE_DIR).catch(() => [] as string[]);
  for (const f of files) {
    const stem = f.replace(/\.rec$/, '');
    if (have.some((p) => p.startsWith(stem))) continue;
    try {
      const { path } = await savePicture(await loadRecording(CONSOLE_ID, f));
      toast(`New console graph: picture saved as ${path}`);
    } catch (e) {
      toast(`Console graph ${stem}: ${(e as Error).message}`, true);
    }
  }
}

export async function runMacro(m: Macro, sensors: Sensor[]): Promise<void> {
  const missing = m.sequences.filter((s) => !sensors.some((x) => x.object === s.sensor));
  if (missing.length) {
    toast(`"${missing[0]!.name}" records with ${missing[0]!.sensor}, which isn't in this printer's config. Edit the macro first.`, true);
    return;
  }
  const s = mr.status;
  if (s.webhooks?.state !== 'ready') return toast('Klipper is not ready.', true);
  if (s.print_stats?.state === 'printing' || s.print_stats?.state === 'paused') return toast('A print is running: macros can only run when the printer is idle.', true);
  const homed = (s.toolhead?.homed_axes ?? '').length === 3;
  const ok = await modal(
    `Run "${m.name}"?`,
    h('div', {},
      h('p', {}, `The printer moves now: ${m.sequences.length} sequence${m.sequences.length > 1 ? 's' : ''}${m.sequences.some((q) => q.resonance) ? ', including resonance sweeps (loud, the toolhead shakes)' : ''}.`),
      !homed && h('p', {}, 'The printer is not homed: it homes first (G28).'),
      h('p', {}, 'Keep the bed clear. Mainsail\'s emergency stop works at any time.'),
    ),
    [
      { label: 'Cancel', value: 'no' },
      { label: '▶ Run now', value: 'yes', kind: 'primary' },
    ],
  );
  if (ok !== 'yes') return;

  // Q670 (user 2026-12-22): a real progress bar, one step per Hz of every sweep (mockups/analysis-running-progress.html)
  const plan = progressPlan(m.sequences);
  const bar = h('i', { style: 'width:0%' });
  const barL = h('b', {}, '');
  const barR = h('span', {}, `Step 0 of ${plan.total} · 0%`);
  const pbar = h('div', { class: 'pbar' },
    h('div', { class: 'lbl' }, h('span', {}, barL), barR),
    h('div', { class: 'track' }, bar, ...plan.marks.map((x) => h('s', { style: `left:${x}%` }))));
  let seqAt = 0;
  let seqFinished = false;
  const stepTxt = h('p', {}, 'Starting…');
  let cancelled = false;
  let estopped = false;
  // Q667 = 1 / Q668 = 1: the printer's webcam + a read-only console; both go when the box closes (console cleared)
  const [cams, crowsnest] = await Promise.all([
    mr.call<{ webcams: Webcam[] }>('server.webcams.list').then((r) => r.webcams).catch(() => [] as Webcam[]),
    mr.read('crowsnest.conf').then((r) => (r ? r.text() : null)).catch(() => null),
  ]);
  const watch = runWatch(usableCams(cams, crowsnest)[0]);
  const setStep = (t: string) => ((stepTxt.textContent = t), watch.con.step(t));
  watch.con.step(`▶ ${m.name}`);
  const drawBar = () => {
    const done = progressDone(m.sequences, seqAt, watch.con.hz, seqFinished);
    const pct = Math.floor((done / plan.total) * 100);
    bar.style.width = `${(done / plan.total) * 100}%`;
    barR.replaceChildren(`Step ${done} of ${plan.total} · `, h('b', {}, `${pct}%`));
    const q = m.sequences[seqAt];
    barL.textContent = watch.sweep && watch.con.hz !== null ? `Sweep ${watch.sweep.axis.toUpperCase()}: ${Math.round(watch.con.hz)} Hz of ${watch.sweep.end}` : q?.name ?? '';
  };
  const barTimer = setInterval(drawBar, 200);
  drawBar();
  const box = h('div', { class: 'modal-bg' },
    h('div', { class: 'modal running' },
      h('h2', {}, `Running "${m.name}"`), stepTxt, watch.el, pbar,
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => ((cancelled = true), (stepTxt.textContent = 'Stopping after this sequence…')) }, 'Stop after this sequence'),
        h('button', { class: 'btn danger', onclick: () => ((cancelled = true), (estopped = true), mr.emergencyStop()) }, 'Emergency stop'),
      )),
  );
  document.body.append(box);
  const data: ReturnType<SampleBuffer['all']>[] = [];
  const carriages: (number | undefined)[] = [];
  try {
    if (!homed) {
      setStep('Homing…');
      await mr.gcode('G28\nM400');
    }
    for (let i = 0; i < m.sequences.length && !cancelled; i++) {
      const q = m.sequences[i]!;
      const sensor = sensors.find((x) => x.object === q.sensor)!;
      seqAt = i;
      seqFinished = false;
      if (q.before.trim()) {
        setStep(`${q.name}: G-code before recording…`);
        await mr.gcode(q.before + '\nM400');
      }
      setStep(`${q.name}: recording with ${sensor.label}${q.resonance ? ` (sweep ${q.freqStart}–${q.freqEnd} Hz, ${AXES.find((a) => a[0] === q.axis)?.[1]})` : ''}…`);
      const buf = new SampleBuffer();
      let err = '';
      let carriage: number | undefined;
      const st = stream(sensor, (b) => buf.push(b), (e) => (err = e));
      await new Promise((r) => setTimeout(r, 400));
      watch.sweep = q.resonance ? { axis: SWEEP_AXIS[q.axis] ?? q.axis, end: q.freqEnd } : undefined;
      try {
        if (q.resonance) await mr.gcode(`TEST_RESONANCES AXIS=${q.axis} FREQ_START=${q.freqStart} FREQ_END=${q.freqEnd}\nM400`);
        else await mr.gcode((q.gcode.trim() || 'G4 P2000') + '\nM400');
        await new Promise((r) => setTimeout(r, 400));
      } finally {
        st.stop();
        watch.sweep = undefined;
        // Q75: remember which IDEX carriage did the sweep (read before the G-code after recording switches back)
        const dc = mr.status.dual_carriage;
        if (dc?.carriage_1) carriage = String(dc.carriage_1).toLowerCase() === 'primary' ? 1 : 0;
        // Q73: e.g. back to the T0 carriage, also when the sweep failed (not after an emergency stop)
        if (q.after?.trim() && !estopped) {
          setStep(`${q.name}: G-code after recording…`);
          await mr.gcode(q.after + '\nM400').catch((e) => toast(`"${q.name}" G-code after recording failed: ${(e as Error).message}`, true));
        }
      }
      seqFinished = true;
      drawBar();
      if (err && !buf.n) throw new Error(err);
      data.push(buf.all());
      carriages.push(carriage);
    }
    if (!data.length) throw new Error('Stopped before anything was recorded.');
    setStep('Saving the recording…');
    const created = Date.now();
    const file = await saveRecording(
      {
        macroId: m.id,
        macroName: m.name,
        created,
        sequences: data.map((d, i) => {
          const q = m.sequences[i]!;
          return { id: q.id, name: q.name, color: q.color, sensor: q.sensor, resonance: q.resonance, axis: q.resonance ? q.axis : null, count: d.length, ...(carriages[i] !== undefined ? { carriage: carriages[i] } : {}) };
        }),
      },
      data,
    );
    const all = (await loadMacros()) ?? [];
    const mm = all.find((x) => x.id === m.id);
    if (mm) {
      mm.lastRun = created;
      await saveMacros(all);
    }
    box.remove();
    location.hash = `#run/${m.id}/${file}`;
  } catch (e) {
    box.remove();
    toast(`"${m.name}" stopped: ${(e as Error).message}`, true);
  } finally {
    clearInterval(barTimer);
    watch.stop();
  }
}

const SWEEP_AXIS: Record<string, string> = { x: 'X', y: 'Y', '1,1': 'A', '1,-1': 'B' };

/** Q667 = 1: webcam tile (left, the camera's own shape) + read-only console (right, same height); no camera = console only */
function runWatch(cam: Webcam | undefined) {
  const con = new ConsoleLines();
  const pre = h('div', { class: 'run-con' });
  let alive = true;
  let drawn = -1;
  let lastText = '';
  const draw = () => {
    const last = con.lines[con.lines.length - 1];
    if (con.lines.length === drawn && last?.text === lastText) return;
    drawn = con.lines.length;
    lastText = last?.text ?? '';
    pre.replaceChildren(...con.lines.map((l) => h('div', { class: l.kind === 'us' ? 'us' : l.kind === 'err' ? 'err' : '' }, l.text)));
    pre.scrollTop = pre.scrollHeight;
  };
  const watch = {
    con,
    sweep: undefined as { axis: string; end: number } | undefined,
    el: h('div', { class: 'run-watch' }) as HTMLElement,
    stop: () => {
      alive = false;
      off();
      clearInterval(timer);
    },
  };
  const off = mr.on('notify_gcode_response', (p) => {
    for (const line of String((p as unknown[])[0] ?? '').split('\n')) con.klipper(line, watch.sweep);
  });
  const timer = setInterval(draw, 200);
  if (cam) {
    const img = h('img', { alt: cam.name }) as HTMLImageElement;
    img.style.transform = `rotate(${cam.rotation ?? 0}deg) scale(${cam.flip_horizontal ? -1 : 1}, ${cam.flip_vertical ? -1 : 1})`;
    const msg = h('div', { class: 'msg' });
    const tile = h('div', { class: 'run-cam' }, img, msg, h('span', {}, cam.name));
    img.onload = () => img.naturalWidth && (tile.style.aspectRatio = `${img.naturalWidth}/${img.naturalHeight}`);
    watch.el.append(tile);
    void (async () => {
      let url = '';
      while (alive) {
        try {
          const r = await fetch(`${cam.snapshot_url}${cam.snapshot_url.includes('?') ? '&' : '?'}t=${Date.now()}`, { cache: 'no-store' });
          if (!r.ok) throw new Error();
          const next = URL.createObjectURL(await r.blob());
          img.src = next;
          if (url) URL.revokeObjectURL(url);
          url = next;
          msg.textContent = '';
        } catch {
          msg.textContent = `No picture from ${cam.name}`;
        }
        await new Promise((res) => setTimeout(res, 500));
      }
      if (url) URL.revokeObjectURL(url);
    })();
  }
  watch.el.append(h('div', { class: 'run-conbox' }, pre));
  draw();
  return watch;
}
