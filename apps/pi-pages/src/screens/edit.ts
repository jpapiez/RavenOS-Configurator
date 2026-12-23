// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Edit an analysis macro: name, description, sequences (what each one records and how).

import { h, field, select, toggle, modal, toast, colorSelect } from '../ui';
import { findSensors } from '../accel';
import { getMacros } from './macros';
import { saveMacros, newId, newSequence, COLORS, AXES, type Macro, type Sequence, type Axis } from '../store';
import type { Screen } from '../main';

export async function editScreen(id: string): Promise<Screen> {
  const [macros, sensors] = await Promise.all([getMacros(), findSensors()]);
  const found = macros.find((m) => m.id === id);
  const m: Macro = found ? structuredClone(found) : { id: newId(), name: 'New macro', description: '', sequences: [newSequence(sensors[0]?.object ?? 'beacon', 1)] };
  const sensorOpts: [string, string][] = sensors.map((s) => [s.object, s.label]);

  const list = h('div', {});
  const drawSeqs = () => list.replaceChildren(...m.sequences.map((q, i) => seqCard(q, i)));

  function seqCard(q: Sequence, i: number): HTMLElement {
    const bar = h('span', { class: 'bar', style: `background:${q.color}` });
    const opts = sensorOpts.some(([v]) => v === q.sensor) ? sensorOpts : [...sensorOpts, [q.sensor, `${q.sensor} (not in config)`] as [string, string]];
    const resOnly = h('div', { style: 'display:contents' },
      field('Oscillation direction', select(AXES, q.axis, (v) => (q.axis = v as Axis))),
      h('div', { class: 'field' }, 'Frequency range (Hz)',
        h('div', { class: 'row', style: 'gap:.4rem;flex-wrap:nowrap' },
          h('input', { class: 'input', type: 'number', min: 1, max: 300, value: q.freqStart, style: 'min-width:0;width:6rem', oninput: (e: Event) => (q.freqStart = +(e.target as HTMLInputElement).value) }),
          '–',
          h('input', { class: 'input', type: 'number', min: 2, max: 300, value: q.freqEnd, style: 'min-width:0;width:6rem', oninput: (e: Event) => (q.freqEnd = +(e.target as HTMLInputElement).value) }),
        )),
    );
    const gcodeOnly = h('label', { class: 'field', style: 'grid-column:2/-1' }, 'G-code while recording',
      h('textarea', { class: 'input', placeholder: 'e.g. M106 S255\nG4 P5000\nM107', oninput: (e: Event) => (q.gcode = (e.target as HTMLTextAreaElement).value) }, q.gcode));
    const showMode = () => {
      resOnly.style.display = q.resonance ? 'contents' : 'none';
      gcodeOnly.style.display = q.resonance ? 'none' : '';
    };
    showMode();
    return h('div', { class: 'seq' }, bar,
      h('label', { class: 'field' }, 'Sequence name', h('input', { class: 'input', value: q.name, oninput: (e: Event) => (q.name = (e.target as HTMLInputElement).value) })),
      field('Colour in graphs', colorSelect(COLORS, q.color, (v) => ((q.color = v), (bar.style.background = v)))),
      field('Record with', select(opts, q.sensor, (v) => (q.sensor = v))),
      h('div', { class: 'field' }, 'Record resonances', h('div', { style: 'padding:.4rem 0' }, toggle(q.resonance, (on) => ((q.resonance = on), showMode())))),
      resOnly,
      gcodeOnly,
      h('label', { class: 'field', style: 'grid-column:1/-1' }, 'G-code before recording (optional, not recorded)',
        h('textarea', { class: 'input', placeholder: 'e.g. G0 X250 Y250 Z20 F6000', oninput: (e: Event) => (q.before = (e.target as HTMLTextAreaElement).value) }, q.before)),
      h('label', { class: 'field', style: 'grid-column:1/-1' }, 'G-code after recording (optional, not recorded, also runs if the recording fails)',
        h('textarea', { class: 'input', placeholder: 'e.g. SET_DUAL_CARRIAGE CARRIAGE=0', oninput: (e: Event) => (q.after = (e.target as HTMLTextAreaElement).value) }, q.after ?? '')),
      h('div', { class: 'seqhead' },
        h('span', { class: 'note', style: 'margin:0' }, `Sequence ${i + 1} of ${m.sequences.length}`),
        h('span', { class: 'r row', style: 'gap:.4rem' },
          h('button', { class: 'btn sm', disabled: i === 0, onclick: () => (m.sequences.splice(i - 1, 0, m.sequences.splice(i, 1)[0]!), drawSeqs()) }, '↑'),
          h('button', { class: 'btn sm', disabled: i === m.sequences.length - 1, onclick: () => (m.sequences.splice(i + 1, 0, m.sequences.splice(i, 1)[0]!), drawSeqs()) }, '↓'),
          h('button', { class: 'btn sm danger', disabled: m.sequences.length === 1, onclick: () => (m.sequences.splice(i, 1), drawSeqs()) }, 'Remove'),
        )),
    );
  }

  async function save() {
    if (!m.name.trim()) return toast('Give the macro a name.', true);
    for (const q of m.sequences) {
      if (q.resonance && !(q.freqStart >= 1 && q.freqEnd > q.freqStart)) return toast(`"${q.name}": the frequency range must go up (e.g. 5 – 133 Hz).`, true);
      if (!q.resonance && !q.gcode.trim()) return toast(`"${q.name}": add the G-code to run while recording, or switch "Record resonances" on.`, true);
    }
    const all = await getMacros();
    const i = all.findIndex((x) => x.id === m.id);
    if (i >= 0) all[i] = m;
    else all.push(m);
    await saveMacros(all);
    toast('Macro saved.');
    location.hash = '#macros';
  }

  async function del() {
    const ok = await modal(`Delete "${m.name}"?`, h('p', {}, 'The macro goes. Its recordings stay on the printer (config/Analysis/).'), [
      { label: 'Cancel', value: 'no' },
      { label: 'Delete', value: 'yes', kind: 'danger' },
    ]);
    if (ok !== 'yes') return;
    await saveMacros((await getMacros()).filter((x) => x.id !== m.id));
    location.hash = '#macros';
  }

  drawSeqs();
  const el = h('div', {},
    h('h1', { class: 'title' }, found ? 'Edit macro' : 'New macro'),
    h('p', { class: 'lead' }, 'Each sequence is one recorded run. All runs of a macro are drawn in one graph, so they can be compared (e.g. the A and B belt).'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, 'Name', h('input', { class: 'input', style: 'min-width:22rem', value: m.name, oninput: (e: Event) => (m.name = (e.target as HTMLInputElement).value) })),
      h('label', { class: 'field', style: 'flex:1' }, 'Description', h('input', { class: 'input', value: m.description, oninput: (e: Event) => (m.description = (e.target as HTMLInputElement).value) })),
    ),
    list,
    h('div', { class: 'row', style: 'margin-top:1rem' },
      h('button', { class: 'btn', onclick: () => (m.sequences.push(newSequence(sensors[0]?.object ?? 'beacon', m.sequences.length + 1)), drawSeqs()) }, '+ Add sequence'),
      found && h('button', { class: 'btn danger', onclick: del }, 'Delete macro'),
      h('span', { style: 'margin-left:auto' }),
      h('a', { class: 'btn', href: '#macros' }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: save }, 'Save macro'),
    ),
  );
  return { crumb: ['Analysis', h('a', { href: '#macros' }, 'Analysis macros'), h('b', {}, m.name)], el };
}
