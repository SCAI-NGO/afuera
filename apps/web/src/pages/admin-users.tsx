// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AdminUser, AdminUserPatch } from '@afuera/shared';
import { useCallback, useEffect, useState } from 'react';
import { errorText, useApp } from '../context.js';
import { Button, ConfirmButton, Notice, Panel, Pill, Title, day, inputClass } from '../ui.js';

function mayManage(actor: string, target: string): boolean {
  if (target === 'super_admin') return false;
  if (target === 'admin') return actor === 'super_admin';
  return true;
}

/** Users: status, role, rate-limit override, deletion. No activity data exists to show. */
export function AdminUsersPage() {
  const { api, me } = useApp();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [limits, setLimits] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers(await api.call<AdminUser[]>('GET', '/admin/users'));
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  async function patch(id: string, body: AdminUserPatch, ok: string) {
    setMessage(null);
    try {
      await api.call('PATCH', `/admin/users/${id}`, body);
      setMessage({ tone: 'ok', text: ok });
      await load();
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    }
  }

  return (
    <>
      <Title sub="Username, role, status and creation date. Nobody can see which services a user has set up: the server does not know.">
        users
      </Title>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <div className="grid gap-3">
        {users?.map((u) => {
          const self = u.id === me.userId;
          const manageable = !self && mayManage(me.role, u.role);
          const why = self
            ? 'This is you.'
            : 'Only the super-admin manages admins; nobody manages the super-admin.';
          return (
            <Panel key={u.id}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2>
                  <span className="text-cyan">{u.username}</span>{' '}
                  <Pill>{u.role.replace('_', '-')}</Pill>{' '}
                  <Pill tone={u.status === 'active' ? 'ok' : 'warn'}>{u.status}</Pill>
                </h2>
                <span className="text-xs text-dim">since {day(u.createdAt)}</span>
              </div>
              {u.rateLimit && (
                <p className="mt-1 text-xs text-dim">
                  limits: {u.rateLimit.perTokenPerMinute ?? 'default'}/min per token ·{' '}
                  {u.rateLimit.perUserPerDay ?? 'default'}/day
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  disabled={!manageable}
                  title={manageable ? undefined : why}
                  onClick={() =>
                    patch(
                      u.id,
                      { status: u.status === 'active' ? 'disabled' : 'active' },
                      u.status === 'active' ? 'Disabled. Their tokens stop at once.' : 'Enabled.',
                    )
                  }
                >
                  {u.status === 'active' ? 'disable' : 'enable'}
                </Button>
                {me.role === 'super_admin' && u.role !== 'super_admin' && (
                  <Button
                    disabled={self}
                    onClick={() =>
                      patch(u.id, { role: u.role === 'admin' ? 'user' : 'admin' }, 'Role changed.')
                    }
                  >
                    {u.role === 'admin' ? 'make user' : 'make admin'}
                  </Button>
                )}
                <Button
                  disabled={!manageable}
                  title={manageable ? undefined : why}
                  onClick={() => setLimits(limits === u.id ? null : u.id)}
                >
                  rate limits
                </Button>
                {manageable ? (
                  <ConfirmButton
                    label="delete"
                    confirm={`Delete ${u.username} and all their data?`}
                    onConfirm={async () => {
                      try {
                        await api.call('DELETE', `/admin/users/${u.id}`);
                        setMessage({ tone: 'ok', text: 'Deleted.' });
                        await load();
                      } catch (err) {
                        setMessage({ tone: 'error', text: errorText(err) });
                      }
                    }}
                  />
                ) : (
                  <Button tone="danger" disabled title={why}>
                    delete
                  </Button>
                )}
              </div>
              {limits === u.id && (
                <LimitsForm
                  user={u}
                  onSave={(rateLimit) =>
                    patch(u.id, { rateLimit }, 'Limits saved.').then(() => setLimits(null))
                  }
                />
              )}
            </Panel>
          );
        })}
      </div>
    </>
  );
}

function LimitsForm({
  user,
  onSave,
}: { user: AdminUser; onSave: (r: AdminUser['rateLimit']) => void }) {
  const [perToken, setPerToken] = useState(user.rateLimit?.perTokenPerMinute?.toString() ?? '');
  const [perDay, setPerDay] = useState(user.rateLimit?.perUserPerDay?.toString() ?? '');
  const parse = (s: string) => (s.trim() ? Math.max(1, Math.floor(Number(s))) : undefined);
  return (
    <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <label className="text-xs text-dim">
        per token per minute (empty: template default)
        <input
          className={inputClass}
          inputMode="numeric"
          value={perToken}
          onChange={(e) => setPerToken(e.target.value)}
        />
      </label>
      <label className="text-xs text-dim">
        per service per day (empty: template default)
        <input
          className={inputClass}
          inputMode="numeric"
          value={perDay}
          onChange={(e) => setPerDay(e.target.value)}
        />
      </label>
      <Button
        tone="primary"
        onClick={() => {
          const a = parse(perToken);
          const b = parse(perDay);
          onSave(
            a === undefined && b === undefined ? null : { perTokenPerMinute: a, perUserPerDay: b },
          );
        }}
      >
        save
      </Button>
    </div>
  );
}
