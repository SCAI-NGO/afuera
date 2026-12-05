// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Small UI primitives of the console look.

import { type ReactNode, useState } from 'react';

/** Section heading with the restrained glitch accent. */
export function Title({ children, sub }: { children: string; sub?: ReactNode }) {
  return (
    <header className="mb-5">
      <h1 className="text-xl font-bold tracking-wide">
        <span className="text-dim">&gt; </span>
        <span className="glitch" data-text={children}>
          {children}
        </span>
      </h1>
      {sub && <p className="mt-1 text-sm text-dim">{sub}</p>}
    </header>
  );
}

/** A bordered panel. */
export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section className={`fade-in border border-line bg-panel/80 p-4 ${className}`}>
      {children}
    </section>
  );
}

type Tone = 'primary' | 'plain' | 'danger';

const TONES: Record<Tone, string> = {
  primary: 'border-phosphor text-phosphor hover:bg-phosphor hover:text-ground',
  plain: 'border-line text-ink hover:border-cyan hover:text-cyan',
  danger: 'border-danger text-danger hover:bg-danger hover:text-ground',
};

/** A button. Disabled buttons stay visible and say why through `title`. */
export function Button({
  children,
  tone = 'plain',
  type = 'button',
  disabled,
  title,
  onClick,
}: {
  children: ReactNode;
  tone?: Tone;
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={`min-h-9 border px-3 py-1 text-sm uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${TONES[tone]} ${disabled ? 'hover:text-inherit' : ''}`}
    >
      [{children}]
    </button>
  );
}

/** Labelled input row. */
export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string;
  help?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children.
    <label className="mb-3 block">
      <span className="mb-1 block text-xs uppercase tracking-wider text-dim">{label}</span>
      {children}
      {help && <span className="mt-1 block text-xs text-dim">{help}</span>}
      {error && <span className="mt-1 block text-xs text-danger">{error}</span>}
    </label>
  );
}

export const inputClass =
  'w-full border border-line bg-ground px-2 py-1.5 text-ink placeholder:text-dim/60 focus:border-cyan focus:outline-none';

/** A one-line notice. */
export function Notice({
  tone = 'info',
  children,
}: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  const colour = {
    info: 'text-cyan',
    warn: 'text-warn',
    error: 'text-danger',
    ok: 'text-phosphor',
  }[tone];
  const mark = { info: 'i', warn: '!', error: 'x', ok: '+' }[tone];
  return (
    <p className={`my-2 text-sm ${colour}`} role={tone === 'error' ? 'alert' : 'status'}>
      [{mark}] {children}
    </p>
  );
}

/** A monospace pill for slugs, statuses and markers. */
export function Pill({
  children,
  tone = 'dim',
}: { children: ReactNode; tone?: 'dim' | 'ok' | 'warn' | 'danger' }) {
  const colour = {
    dim: 'text-dim border-line',
    ok: 'text-phosphor border-phosphor/50',
    warn: 'text-warn border-warn/60',
    danger: 'text-danger border-danger/60',
  }[tone];
  return <span className={`inline-block border px-1.5 text-xs ${colour}`}>{children}</span>;
}

/** A value shown once with a copy button, for tokens, recovery keys and invite links. */
export function OnceBox({ value, note }: { value: string; note: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-3 border border-magenta/70 p-3">
      <p className="mb-2 text-sm text-warn">{note}</p>
      <code
        className="block break-all bg-ground p-2 text-phosphor select-all"
        data-testid="once-value"
      >
        {value}
      </code>
      <div className="mt-2">
        <Button
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          }}
        >
          {copied ? 'copied' : 'copy'}
        </Button>
      </div>
    </div>
  );
}

/** Formats an ISO date for display. */
export function day(iso: string | null): string {
  return iso ? iso.slice(0, 10) : 'never';
}

/** Two-step confirmation for destructive actions without a modal dialog. */
export function ConfirmButton({
  label,
  confirm,
  onConfirm,
}: { label: string; confirm: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  if (!armed)
    return (
      <Button tone="danger" onClick={() => setArmed(true)}>
        {label}
      </Button>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-sm text-danger">{confirm}</span>
      <Button
        tone="danger"
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      >
        yes
      </Button>
      <Button onClick={() => setArmed(false)}>no</Button>
    </span>
  );
}
