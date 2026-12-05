// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AdminInvite, InviteCreateResponse } from '@afuera/shared';
import { useCallback, useEffect, useState } from 'react';
import { errorText, useApp } from '../context.js';
import { Button, Field, Notice, OnceBox, Panel, Title, day, inputClass } from '../ui.js';

const DURATIONS: [string, number][] = [
  ['1 day', 24],
  ['3 days', 72],
  ['7 days', 168],
  ['30 days', 720],
];

/** Single-use invite links. The code exists only in the link; the server keeps a hash. */
export function AdminInvitesPage() {
  const { api } = useApp();
  const [invites, setInvites] = useState<AdminInvite[] | null>(null);
  const [hours, setHours] = useState(168);
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setInvites(await api.call<AdminInvite[]>('GET', '/admin/invites'));
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <Title sub="An invite is a single-use link. The person who opens it picks a username and password; there is no other way in.">
        invites
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <Panel className="mb-4">
        {link ? (
          <>
            <OnceBox
              value={link}
              note="Send this link to the person you invite, over a channel you trust. It is shown once."
            />
            <Button onClick={() => setLink(null)}>done</Button>
          </>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <Field label="valid for">
              <select
                className={inputClass}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              >
                {DURATIONS.map(([name, h]) => (
                  <option key={h} value={h}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="mb-3">
              <Button
                tone="primary"
                onClick={async () => {
                  try {
                    const r = await api.call<InviteCreateResponse>('POST', '/admin/invites', {
                      expiresInHours: hours,
                    });
                    setLink(`${location.origin}/invite#${r.code}`);
                    await load();
                  } catch (err) {
                    setMessage({ tone: 'error', text: errorText(err) });
                  }
                }}
              >
                create invite
              </Button>
            </div>
          </div>
        )}
      </Panel>
      <h2 className="mb-2 text-sm uppercase tracking-wider text-dim">open invites</h2>
      {invites?.length === 0 && <Notice tone="info">None open.</Notice>}
      <div className="grid gap-2">
        {invites?.map((i) => (
          <Panel key={i.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">
              created {day(i.createdAt)} · expires {day(i.expiresAt)}
            </span>
            <Button
              onClick={async () => {
                try {
                  await api.call('DELETE', `/admin/invites/${i.id}`);
                  await load();
                } catch (err) {
                  setMessage({ tone: 'error', text: errorText(err) });
                }
              }}
            >
              withdraw
            </Button>
          </Panel>
        ))}
      </div>
    </>
  );
}
