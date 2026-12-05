// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  type Credential,
  confirmPin,
  deleteCredential,
  listCredentials,
  pinState,
  updateCredential,
} from '@afuera/client';
import { canonicalPin } from '@afuera/crypto-formats';
import { pinFromTemplate } from '@afuera/shared';
import { useCallback, useEffect, useState } from 'react';
import { errorText, useApp } from '../context.js';
import { CredentialForm } from '../credential-form.js';
import { Button, ConfirmButton, Notice, Panel, Pill, Title } from '../ui.js';

function describeInject(pin: Credential['payload']['pin']): string {
  return pin.inject.map((r) => `${r.in} ${r.name}`).join(', ');
}

/** The user's stored credentials: rotate, rename, review a changed destination, delete. */
export function CredentialsPage() {
  const { api, unlocked, templates } = useApp();
  const [list, setList] = useState<Credential[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await listCredentials(api, unlocked));
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }, [api, unlocked]);

  useEffect(() => {
    void load();
  }, [load]);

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

  return (
    <>
      <Title sub="Your upstream keys, encrypted in this browser before they are stored. Nobody else can read them, administrators included.">
        credentials
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {list === null && <p className="text-dim">decrypting…</p>}
      {list?.length === 0 && <Notice tone="info">None yet. Add one from the catalogue.</Notice>}
      <div className="grid gap-3">
        {list?.map((c) => {
          const template = templates.find((t) => t.slug === c.payload.slug);
          const state = pinState(c, templates);
          return (
            <Panel key={c.id}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2>
                  <span className="text-cyan">{template?.displayName ?? c.payload.slug}</span>
                  <span className="text-dim"> / </span>
                  {c.payload.label}
                </h2>
                {state === 'ok' && <Pill tone="ok">active</Pill>}
                {state === 'changed' && <Pill tone="warn">needs review</Pill>}
                {state === 'removed' && <Pill tone="danger">service removed</Pill>}
              </div>
              {state === 'changed' && template && (
                <div className="mt-3">
                  <Notice tone="warn">
                    An administrator changed where this service sends your key. Requests with this
                    credential are refused until you review the change.
                  </Notice>
                  {reviewing === c.id ? (
                    <div className="my-2 grid gap-2 text-sm">
                      <div>
                        <span className="text-dim">before: </span>
                        {c.payload.pin.origin}
                        {c.payload.pin.basePath} · {describeInject(c.payload.pin)}
                      </div>
                      <div>
                        <span className="text-dim">now: </span>
                        <span className="text-warn">
                          {template.upstream.origin}
                          {template.upstream.basePath} · {describeInject(pinFromTemplate(template))}
                        </span>
                      </div>
                      <p className="text-dim">
                        Only accept if you trust the new destination with this key.{' '}
                        {canonicalPin(c.payload.pin) !== canonicalPin(pinFromTemplate(template)) &&
                          c.payload.pin.origin !== template.upstream.origin &&
                          'The host itself changed.'}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          tone="primary"
                          onClick={() =>
                            act(async () => {
                              await confirmPin(api, c, template);
                              setReviewing(null);
                            }, 'Accepted. The credential works again.')
                          }
                        >
                          accept new destination
                        </Button>
                        <Button onClick={() => setReviewing(null)}>not now</Button>
                      </div>
                    </div>
                  ) : (
                    <Button tone="primary" onClick={() => setReviewing(c.id)}>
                      review change
                    </Button>
                  )}
                </div>
              )}
              {editing === c.id && template ? (
                <div className="mt-3">
                  <CredentialForm
                    template={template}
                    initial={{ label: c.payload.label, fields: c.payload.fields }}
                    submitLabel="save"
                    onCancel={() => setEditing(null)}
                    onSubmit={(v) =>
                      act(async () => {
                        await updateCredential(api, c, {
                          ...c.payload,
                          label: v.label,
                          fields: v.fields,
                        });
                        setEditing(null);
                      }, 'Saved. Tokens that use this credential pick up the new key at once.')
                    }
                  />
                </div>
              ) : (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    disabled={!template}
                    title={template ? undefined : 'The service no longer exists.'}
                    onClick={() => setEditing(c.id)}
                  >
                    edit / rotate key
                  </Button>
                  <ConfirmButton
                    label="delete"
                    confirm="Delete it and remove it from every token?"
                    onConfirm={() => act(() => deleteCredential(api, c.id), 'Deleted.')}
                  />
                </div>
              )}
            </Panel>
          );
        })}
      </div>
    </>
  );
}
