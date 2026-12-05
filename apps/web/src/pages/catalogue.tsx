// SPDX-License-Identifier: AGPL-3.0-or-later

import { addCredential } from '@afuera/client';
import { useState } from 'react';
import { errorText, useApp } from '../context.js';
import { CredentialForm } from '../credential-form.js';
import { Button, Notice, Panel, Pill, Title } from '../ui.js';

/** The services this installation fronts, and the way to add a credential for one. */
export function CataloguePage() {
  const { api, unlocked, templates } = useApp();
  const [adding, setAdding] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  return (
    <>
      <Title sub="Services you can reach through this gateway. Add your own key for a service, then give a token access to it.">
        catalogue
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {templates.length === 0 && (
        <Notice tone="info">No services yet. An administrator adds them under templates.</Notice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {templates.map((t) => (
          <Panel key={t.slug}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <h2 className="text-cyan">{t.displayName}</h2>
              <Pill>/{t.slug}/</Pill>
            </div>
            {t.description && <p className="mb-3 text-sm text-dim">{t.description}</p>}
            <p className="mb-3 break-all text-xs text-dim">
              base URL{' '}
              <span className="text-ink">
                {location.origin}/{t.slug}
              </span>
            </p>
            {adding === t.slug ? (
              <CredentialForm
                template={t}
                submitLabel="save"
                onCancel={() => setAdding(null)}
                onSubmit={async (v) => {
                  try {
                    await addCredential(api, unlocked, t, v.label, v.fields);
                    setAdding(null);
                    setMessage({
                      tone: 'ok',
                      text: `Saved "${v.label}" for ${t.displayName}. Grant it to a token under tokens.`,
                    });
                  } catch (err) {
                    setMessage({ tone: 'error', text: errorText(err) });
                  }
                }}
              />
            ) : (
              <Button
                tone="primary"
                onClick={() => {
                  setMessage(null);
                  setAdding(t.slug);
                }}
              >
                add credential
              </Button>
            )}
          </Panel>
        ))}
      </div>
    </>
  );
}
