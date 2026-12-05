// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  type Credential,
  type Token,
  createToken,
  grant,
  listCredentials,
  listTokens,
  revokeGrant,
  revokeToken,
} from '@afuera/client';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { errorText, useApp } from '../context.js';
import {
  Button,
  ConfirmButton,
  Field,
  Notice,
  OnceBox,
  Panel,
  Pill,
  Title,
  day,
  inputClass,
} from '../ui.js';

const EXPIRY_CHOICES: [string, number | null][] = [
  ['never', null],
  ['7 days', 7],
  ['30 days', 30],
  ['90 days', 90],
  ['1 year', 365],
];

function credentialName(c: Credential, templates: { slug: string; displayName: string }[]): string {
  const t = templates.find((x) => x.slug === c.payload.slug);
  return `${t?.displayName ?? c.payload.slug} / ${c.payload.label}`;
}

/** Gateway tokens and their grants. */
export function TokensPage() {
  const { api, unlocked, templates } = useApp();
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState('');
  const [expiry, setExpiry] = useState(0);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [fresh, setFresh] = useState<{ token: string; slugs: string[] } | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [t, c] = await Promise.all([listTokens(api, unlocked), listCredentials(api, unlocked)]);
      setTokens(t);
      setCredentials(c);
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }, [api, unlocked]);

  useEffect(() => {
    void load();
  }, [load]);

  const bySlug = new Map<string, Credential[]>();
  for (const c of credentials)
    bySlug.set(c.payload.slug, [...(bySlug.get(c.payload.slug) ?? []), c]);

  async function act(fn: () => Promise<unknown>, ok: string) {
    setMessage(null);
    try {
      await fn();
      setMessage({ tone: 'ok', text: ok });
      await load();
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    const chosen = Object.values(selected)
      .filter(Boolean)
      .map((id) => credentials.find((c) => c.id === id))
      .filter((c): c is Credential => Boolean(c));
    const days = EXPIRY_CHOICES[expiry]?.[1] ?? null;
    setMessage(null);
    try {
      const token = await createToken(api, unlocked, {
        label: label.trim() || 'token',
        expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null,
        credentials: chosen,
      });
      setFresh({ token, slugs: chosen.map((c) => c.payload.slug) });
      setCreating(false);
      setLabel('');
      setSelected({});
      await load();
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }

  return (
    <>
      <Title sub="A token lets a program use the services you grant it, with your stored keys. It is shown once; the server keeps only a verifier.">
        tokens
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {fresh && (
        <Panel className="mb-4">
          <OnceBox
            value={fresh.token}
            note="Copy this token now. It will not be shown again. If you lose it, create a new one."
          />
          <p className="text-sm text-dim">
            Use it as <span className="text-ink">Authorization: Bearer &lt;token&gt;</span>, or
            where the service normally expects its key. Base URL
            {fresh.slugs.length === 1 ? '' : 's'}:{' '}
          </p>
          <ul className="mt-1 text-sm">
            {fresh.slugs.map((s) => (
              <li key={s} className="break-all text-cyan">
                {location.origin}/{s}
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <Button onClick={() => setFresh(null)}>done</Button>
          </div>
        </Panel>
      )}

      {creating ? (
        <Panel className="mb-4">
          <form onSubmit={create}>
            <Field
              label="label"
              help="Where you will use it, for example 'laptop' or 'build server'."
            >
              <input
                className={inputClass}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={60}
              />
            </Field>
            <Field label="expires">
              <select
                className={inputClass}
                value={expiry}
                onChange={(e) => setExpiry(Number(e.target.value))}
              >
                {EXPIRY_CHOICES.map(([name], i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <p className="mb-2 text-xs uppercase tracking-wider text-dim">access</p>
            {bySlug.size === 0 && (
              <Notice tone="info">
                You have no credentials yet; the token will have no access until you grant some.
              </Notice>
            )}
            {[...bySlug.entries()].map(([slug, creds]) => (
              <Field key={slug} label={templates.find((t) => t.slug === slug)?.displayName ?? slug}>
                <select
                  className={inputClass}
                  value={selected[slug] ?? ''}
                  onChange={(e) => setSelected({ ...selected, [slug]: e.target.value })}
                >
                  <option value="">no access</option>
                  {creds.map((c) => (
                    <option key={c.id} value={c.id}>
                      use "{c.payload.label}"
                    </option>
                  ))}
                </select>
              </Field>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" tone="primary">
                create token
              </Button>
              <Button onClick={() => setCreating(false)}>cancel</Button>
            </div>
          </form>
        </Panel>
      ) : (
        <div className="mb-4">
          <Button
            tone="primary"
            onClick={() => {
              setFresh(null);
              setCreating(true);
            }}
          >
            new token
          </Button>
        </div>
      )}

      {tokens === null && <p className="text-dim">loading…</p>}
      {tokens?.length === 0 && <Notice tone="info">No tokens yet.</Notice>}
      <div className="grid gap-3">
        {tokens?.map((t) => (
          <TokenCard key={t.id} token={t} credentials={credentials} act={act} />
        ))}
      </div>
    </>
  );
}

function TokenCard({
  token,
  credentials,
  act,
}: {
  token: Token;
  credentials: Credential[];
  act: (fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
  const { api, templates } = useApp();
  const [adding, setAdding] = useState('');
  const granted = token.grants
    .map((g) => credentials.find((c) => c.id === g.credentialId))
    .filter((c): c is Credential => Boolean(c));
  const grantedSlugs = new Set(granted.map((c) => c.payload.slug));
  const grantable = credentials.filter((c) => !granted.some((g) => g.id === c.id));
  const expired = token.expiresAt !== null && new Date(token.expiresAt).getTime() < Date.now();

  return (
    <Panel>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-cyan">{token.label}</h2>
        <span className="text-xs text-dim">
          created {day(token.createdAt)} · expires {day(token.expiresAt)}{' '}
          {expired && <Pill tone="danger">expired</Pill>}
        </span>
      </div>
      <ul className="my-3 grid gap-1 text-sm">
        {granted.length === 0 && <li className="text-dim">no access granted</li>}
        {granted.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <Pill tone="ok">/{c.payload.slug}/</Pill> {credentialName(c, templates)}
            </span>
            <Button onClick={() => act(() => revokeGrant(api, token.id, c.id), 'Access removed.')}>
              remove
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={`${inputClass} w-auto max-w-full flex-1`}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          aria-label={`grant access to ${token.label}`}
          disabled={grantable.length === 0}
          title={
            grantable.length === 0
              ? 'Every credential is already granted to this token.'
              : undefined
          }
        >
          <option value="">grant access…</option>
          {grantable.map((c) => (
            <option key={c.id} value={c.id}>
              {credentialName(c, templates)}
              {grantedSlugs.has(c.payload.slug) ? ' (replaces the current one)' : ''}
            </option>
          ))}
        </select>
        <Button
          disabled={!adding}
          onClick={() => {
            const c = credentials.find((x) => x.id === adding);
            if (c) void act(() => grant(api, token, c, credentials), 'Access granted.');
            setAdding('');
          }}
        >
          grant
        </Button>
        <ConfirmButton
          label="revoke token"
          confirm="Revoke this token for good?"
          onConfirm={() => act(() => revokeToken(api, token.id), 'Token revoked.')}
        />
      </div>
    </Panel>
  );
}
