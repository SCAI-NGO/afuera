// SPDX-License-Identifier: AGPL-3.0-or-later

import { changePassword, destroyAccount, replaceRecoveryKey } from '@afuera/client';
import { type FormEvent, useState } from 'react';
import { signOut } from '../app.js';
import { errorText, useApp } from '../context.js';
import { Button, Field, Notice, OnceBox, Panel, Title, inputClass } from '../ui.js';

/** Password, recovery key, sign-out and the kill switch. */
export function AccountPage() {
  const { api, me, unlocked, rememberKek } = useApp();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [recovery, setRecovery] = useState<string | null>(null);
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    if (password.length < 10)
      return setMessage({ tone: 'error', text: 'Use at least 10 characters.' });
    if (password !== again) return setMessage({ tone: 'error', text: 'The passwords differ.' });
    setBusy(true);
    try {
      rememberKek(await changePassword(api, unlocked, password));
      setPassword('');
      setAgain('');
      setMessage({ tone: 'ok', text: 'Password changed. Other sessions were signed out.' });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Title sub={`Signed in as ${me.username}.`}>account</Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <div className="grid gap-4">
        <Panel>
          <h2 className="mb-3 text-cyan">change password</h2>
          <form onSubmit={submitPassword}>
            <Field label="new password">
              <input
                className={inputClass}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <Field label="again">
              <input
                className={inputClass}
                type="password"
                autoComplete="new-password"
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
            </Field>
            <Button type="submit" tone="primary" disabled={busy}>
              change password
            </Button>
          </form>
        </Panel>

        <Panel>
          <h2 className="mb-2 text-cyan">recovery key</h2>
          <p className="mb-3 text-sm text-dim">
            Your recovery key is the only way back in if you forget your password, at{' '}
            <span className="text-ink">{location.origin}/recover</span>. Making a new one
            invalidates the old one.
          </p>
          {recovery ? (
            <>
              <OnceBox
                value={recovery}
                note="Your new recovery key. Write it down now; it is shown once."
              />
              <Button onClick={() => setRecovery(null)}>I have written it down</Button>
            </>
          ) : (
            <Button
              onClick={async () => {
                try {
                  setRecovery(await replaceRecoveryKey(api, unlocked));
                } catch (err) {
                  setMessage({ tone: 'error', text: errorText(err) });
                }
              }}
            >
              make a new recovery key
            </Button>
          )}
        </Panel>

        <Panel>
          <h2 className="mb-3 text-cyan">session</h2>
          <Button onClick={signOut}>sign out</Button>
        </Panel>

        <Panel className="border-danger/60">
          <h2 className="mb-2 text-danger">destroy account</h2>
          <p className="mb-3 text-sm text-dim">
            Deletes your account, every stored credential and every token immediately. There is no
            undo and no copy anywhere. Type your username to confirm.
          </p>
          <Field label="username">
            <input
              className={inputClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <Button
            tone="danger"
            disabled={confirm !== me.username}
            title={confirm !== me.username ? 'Type your username first.' : undefined}
            onClick={async () => {
              try {
                await destroyAccount(api, me.username);
                sessionStorage.clear();
                location.replace('/');
              } catch (err) {
                setMessage({ tone: 'error', text: errorText(err) });
              }
            }}
          >
            destroy my account now
          </Button>
        </Panel>
      </div>
    </>
  );
}
