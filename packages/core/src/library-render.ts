// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q523 L3 (docs/design-q523-own-library.md §5): our library's printers and parts as the files the config writer, the
 * lists and the flasher read (path → text, the same paths as before). One shape for every source, so the writer
 * doesn't change and the same-output test (Q562) compares like with like.
 */
import { formatSection, type CfgSection } from './klipper-cfg.js';
import type { AccessoryCategory, LibraryAccessory, LibraryExtruder, LibraryHotend, LibraryPrinterEntry, LibraryProbe } from './library-parts.js';

/** Our library's printers and parts, as read from library/<kind>/. */
export interface LibraryEntries {
  printers?: LibraryPrinterEntry[];
  hotends?: LibraryHotend[];
  extruders?: LibraryExtruder[];
  probes?: LibraryProbe[];
  accessories?: LibraryAccessory[];
}

/** The written frame facts (printer-frames.ts shape) next to a library printer. */
export const frameFactsFile = (id: string) => `configuration/printers/${id}/raven-frame.json`;

const ACCESSORY_DEF: Record<AccessoryCategory, string> = {
  'filament-sensors': 'filament-sensor',
  'chamber-lighting': 'chamber-lighting',
  'chamber-air-filters': 'chamber-air-filter',
  'toolhead-alignment-systems': 'toolhead-alignment-system',
};

const sectionsText = (secs: CfgSection[]) => secs.map((s) => formatSection(s.name, Object.entries(s.options))).join('\n\n') + '\n';
const partText = (meta: Record<string, unknown>, secs: CfgSection[]) => `# Configurator Metadata\n# ${JSON.stringify(meta)}\n\n${sectionsText(secs)}`;

/** Library entries → path → text. Only ids that are safe as one path part are written. */
export function libraryAsFiles(lib: LibraryEntries): Record<string, string> {
  const out: Record<string, string> = {};
  const ok = (id: string) => /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(id) && !id.includes('..');
  for (const p of lib.printers ?? []) {
    if (!ok(p.id)) continue;
    const dir = `configuration/printers/${p.id}/`;
    const def = {
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      manufacturer: p.manufacturer,
      ...(p.releaseDate ? { releaseDate: p.releaseDate } : {}),
      documentationLink: p.documentationLink,
      ...(p.wiringGuideLink ? { wiringGuideLink: p.wiringGuideLink } : {}),
      ...(p.image ? { image: p.image } : {}),
      kinematics: p.kinematics,
      driverCountRequired: p.driverCountRequired,
      ...(p.bedMargin ? { bedMargin: p.bedMargin } : {}),
      ...(p.zDrives?.length ? { zDrives: p.zDrives } : {}),
      sizes: p.sizes,
      speedLimits: p.speedLimits,
      defaults: p.defaults,
    };
    out[`${dir}printer-definition.json`] = JSON.stringify(def, null, 1);
    out[`${dir}${p.id}.cfg`] = sectionsText(p.frame.sections);
    for (const [size, secs] of Object.entries(p.frame.sizes)) if (/^\d+$/.test(size)) out[`${dir}${size}.cfg`] = sectionsText(secs);
    out[frameFactsFile(p.id)] = JSON.stringify(p.facts);
  }
  for (const h of lib.hotends ?? []) if (ok(h.id)) out[`configuration/hotends/${h.id}.cfg`] = partText({ type: 'hotend', title: h.title, thermistor: h.thermistor, flowType: h.flowType }, h.sections);
  for (const e of lib.extruders ?? []) if (ok(e.id)) out[`configuration/extruders/${e.id}.cfg`] = partText({ type: 'extruder', title: e.title, stepper: e.stepper, current: e.current }, e.sections);
  for (const z of lib.probes ?? []) {
    if (!ok(z.id)) continue;
    out[`configuration/z-probe/${z.id}.cfg`] = partText(
      {
        type: z.type,
        title: z.title,
        ...(z.zHop !== undefined ? { zHop: z.zHop } : {}),
        ...(z.addon ? { addon: z.addon } : {}),
        ...(z.nozzleMaxTemp !== undefined ? { nozzleMaxTemp: z.nozzleMaxTemp } : {}),
        ...(z.probeZCurrent !== undefined ? { probeZCurrent: z.probeZCurrent } : {}),
        ...(z.homesZ ? { homesZ: true } : {}),
        ...(z.boardPins ? { boardPins: z.boardPins } : {}),
        ...(z.ports ? { ports: z.ports } : {}),
      },
      z.sections,
    );
  }
  for (const a of lib.accessories ?? []) {
    const kind = ACCESSORY_DEF[a.category];
    if (!ok(a.id) || !kind) continue;
    out[`configuration/${a.category}/${a.id}/${kind}-definition.json`] = JSON.stringify(
      { type: kind, title: a.title, manufacturer: a.maker, pins: a.pins, ...(a.sensor ? { sensor: a.sensor } : {}), sections: a.sections },
      null,
      1,
    );
  }
  return out;
}

/** An accessory definition's pins / sensor wiring. */
export function accessoryOwn(text: string | undefined): { pins?: string[]; sensor?: LibraryAccessory['sensor'] } {
  try {
    const d = JSON.parse(text ?? 'null') as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return {};
    const pins = Array.isArray(d.pins) && d.pins.every((p) => typeof p === 'string') ? (d.pins as string[]) : undefined;
    const s = d.sensor as LibraryAccessory['sensor'] | undefined;
    const sensor = s && typeof s === 'object' && ['', '!', '^'].includes(s.runout) ? s : undefined;
    return { ...(pins ? { pins } : {}), ...(sensor ? { sensor } : {}) };
  } catch {
    return {};
  }
}
