// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  PI_MODELS,
  defaultChoice,
  evaluateChoices,
  type Channel,
  type Manifest,
  type OsChoice,
  type PiModelId,
} from '@r3dtech/core';
import type { Host } from './host';
import { STEP_COUNT } from './steps';
import r3dLogo from './assets/raven-logo-r-green.png';

const LOGOS: Record<string, string> = { r3dtechos: r3dLogo };

/** What step 1 hands to step 2. */
export interface OsSelectionResult {
  piId: PiModelId;
  channel: Channel;
  choice: OsChoice;
}

interface Props {
  host: Host;
  manifest: Manifest;
  /** The earlier answer, when the user comes back from a later step. */
  initial?: OsSelectionResult | null;
  /** Starting Pi / channel when there's no earlier answer (browser preview: ?pi=pi3&channel=beta). */
  startPi?: PiModelId;
  startChannel?: Channel;
  onNext(result: OsSelectionResult): void;
  onBack?: () => void;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function Seg<T extends string>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange(v: T): void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={o.id === value} className={o.id === value ? 'on' : ''} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The tools for a printer without RavenOS (Q611, mock-up step1-three-cards.png). Not built yet: they can't be picked. */
const TOOLS = [
  {
    name: 'RavenOS Configurator',
    text: 'Configure a printer without RavenOS. Pick your printer, flash its boards and get a printer.cfg to start with.',
    tags: ['For Klipper and Kalico', 'Never replaces your printer.cfg'],
    icon: (
      <>
        <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
        <circle cx="16" cy="7" r="2.2" />
        <circle cx="8" cy="17" r="2.2" />
      </>
    ),
  },
  {
    name: 'RavenOS Flashing Tool',
    text: 'Only flash a board. Everything else on your printer stays as it is.',
    tags: ['For Klipper and Kalico', 'USB/CAN and SD card/SSD or CM module'],
    icon: <path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z" />,
  },
];

function ToolCard({ tool }: { tool: (typeof TOOLS)[number] }) {
  return (
    <div className="os tool" aria-disabled="true">
      <div className="logo txt">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
          {tool.icon}
        </svg>
      </div>
      <div>
        <h3>
          {tool.name}
          <span className="rec soon">Coming soon</span>
        </h3>
        <p>{tool.text}</p>
        <div className="facts">
          {tool.tags.map((t) => (
            <span key={t} className="tag">{t}</span>
          ))}
        </div>
      </div>
      <span className="radio" />
    </div>
  );
}

/** The wide OS card. Not a button itself: the Pi and channel switches sit inside it (children). */
function OsCard({ choice, selected, onSelect, children }: { choice: OsChoice; selected: boolean; onSelect(): void; children: ReactNode }) {
  const { entry, release } = choice;
  const unavailable = choice.features.filter((f) => !f.available);
  const logo = entry.logo ? LOGOS[entry.logo] : undefined;
  return (
    <div className={`os wide${selected ? ' sel' : ''}${choice.selectable ? '' : ' dis'}`} onClick={choice.selectable ? onSelect : undefined}>
      {logo ? <img className="logo" src={logo} alt="" /> : <div className="logo txt">OS</div>}
      <div className="osbody">
        <h3>
          {entry.name}
          {entry.recommended && <span className="rec">Recommended</span>}
          {entry.disabled && <span className="rec soon">Coming soon</span>}
        </h3>
        <p>{entry.description}</p>
        {release && (
          <div className="facts">
            <span className={`tag${choice.selectable ? ' g' : ''}`}>
              v{release.version} · {formatDate(release.date)}
            </span>
            {release.channel === 'beta' && <span className="tag w">beta</span>}
            {choice.fellBackToStable && <span className="tag">no beta yet · newest stable</span>}
            <span className="tag">on Raspberry Pi OS Lite 64-bit</span>
            {choice.features
              .filter((f) => f.id === 'ab' || f.id === 'idex')
              .map((f) => (
                <span key={f.id} className={`tag${f.available ? '' : ' off'}`} data-tip={f.reason}>
                  {f.label}
                </span>
              ))}
          </div>
        )}
        {release?.components && (
          <div className="parts">
            {release.components.map((c) => (
              <span key={c.name} className="part">
                {c.name} <b>{c.version}</b>
              </span>
            ))}
          </div>
        )}
        {/* Coming-soon cards: badge only, no promise of when (user 2026-12-12) */}
        {choice.reason && !(entry.disabled && choice.reason === entry.disabled) && <div className="why">⚠ {choice.reason}</div>}
        {choice.selectable && unavailable.map((f) => <div key={f.id} className="note">{f.label}: {f.reason}</div>)}
        {children}
      </div>
      <span className="radio" />
    </div>
  );
}

export function OsSelection({ manifest, initial, startPi = 'pi5', startChannel = 'stable', onNext, onBack }: Props) {
  const [piId, setPiId] = useState<PiModelId>(initial?.piId ?? startPi);
  const [channel, setChannel] = useState<Channel>(initial?.channel ?? startChannel);
  const [selectedId, setSelectedId] = useState<string | undefined>(
    () => initial?.choice.entry.id ?? defaultChoice(evaluateChoices(manifest, startPi, startChannel))?.entry.id,
  );

  const choices = useMemo(() => evaluateChoices(manifest, piId, channel), [manifest, piId, channel]);

  // Keep the selection valid when the Pi or channel changes: a now-blocked OS falls back to the default.
  useEffect(() => {
    const current = choices.find((c) => c.entry.id === selectedId);
    if (!current?.selectable) setSelectedId(defaultChoice(choices)?.entry.id);
  }, [choices, selectedId]);

  const selected = choices.find((c) => c.entry.id === selectedId);
  const blocker = selected?.selectable ? undefined : 'Pick an operating system that runs on this Pi.';

  function next() {
    if (!blocker && selected) onNext({ piId, channel, choice: selected });
  }

  return (
    <section className="screen">
      <div className="eyebrow">Step 1 of {STEP_COUNT}</div>
      <h1 className="title">What do you want to do?</h1>
      <p className="lead">Use RavenOS, the complete system, or only the tools you need for a printer without it.</p>

      <div className="oslist start">
        {choices.map((c) => (
          <OsCard key={c.entry.id} choice={c} selected={selectedId === c.entry.id} onSelect={() => setSelectedId(c.entry.id)}>
            <div className="rowline">
              <span className="lbl">Raspberry Pi</span>
              <Seg<PiModelId> label="Raspberry Pi model" options={PI_MODELS.map((m) => ({ id: m.id, label: m.label }))} value={piId} onChange={setPiId} />
              <span className="lbl right">Channel</span>
              <Seg<Channel>
                label="Release channel"
                options={[
                  { id: 'stable', label: 'Stable' },
                  { id: 'beta', label: 'Beta' },
                ]}
                value={channel}
                onChange={setChannel}
              />
            </div>
          </OsCard>
        ))}
        {TOOLS.map((tool) => (
          <ToolCard key={tool.name} tool={tool} />
        ))}
      </div>

      <div className="navrow">
        {onBack ? <button className="btn" onClick={onBack}>← Welcome</button> : <span />}
        <span className="navright">
          {blocker && <span className="hint">{blocker}</span>}
          <button className="btn primary" disabled={!!blocker} onClick={next}>
            Next: Communications →
          </button>
        </span>
      </div>
    </section>
  );
}
