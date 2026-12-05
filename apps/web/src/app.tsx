// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The signed-in shell: unlocks the vault with the KEK this tab got from the
// login page (or asks for the password again in a new tab), then routes by
// URL hash between the screens.

import {
  Api,
  TAB_KEY_STORAGE,
  type Unlocked,
  fromB64url,
  login,
  me,
  toB64url,
  unlockWithKek,
} from '@afuera/client';
import type { MeResponse, ServiceTemplate } from '@afuera/shared';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { type AppContext, Ctx, errorText } from './context.js';
import { AccountPage } from './pages/account.js';
import { AdminInvitesPage } from './pages/admin-invites.js';
import { AdminTemplatesPage } from './pages/admin-templates.js';
import { AdminUsersPage } from './pages/admin-users.js';
import { CataloguePage } from './pages/catalogue.js';
import { CredentialsPage } from './pages/credentials.js';
import { TokensPage } from './pages/tokens.js';
import { Button, Field, Notice, Panel, inputClass } from './ui.js';

const api = new Api();

type Route = 'catalogue' | 'credentials' | 'tokens' | 'account' | 'users' | 'invites' | 'templates';
const USER_ROUTES: Route[] = ['catalogue', 'credentials', 'tokens', 'account'];
const ADMIN_ROUTES: Route[] = ['users', 'invites', 'templates'];

function currentRoute(): Route {
  const r = location.hash.replace(/^#\/?/, '').split('?')[0] as Route;
  return [...USER_ROUTES, ...ADMIN_ROUTES].includes(r) ? r : 'catalogue';
}

/** Leaves the application: ends the session and forgets this tab's key. */
export async function signOut(): Promise<void> {
  sessionStorage.removeItem(TAB_KEY_STORAGE);
  try {
    await api.call('POST', '/logout');
  } catch {
    // The session may already be gone.
  }
  location.replace('/');
}

function Unlock({
  account,
  onUnlocked,
}: { account: MeResponse; onUnlocked: (u: Unlocked, kek: Uint8Array) => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const opened = await login(api, account.username, password);
      onUnlocked({ userId: opened.userId, vaultKey: opened.vaultKey }, opened.kek);
    } catch (err) {
      setError(errorText(err).startsWith('Request failed') ? 'Wrong password.' : errorText(err));
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto max-w-md p-4 pt-16">
      <Panel>
        <h1 className="mb-3 text-lg text-phosphor">vault locked</h1>
        <p className="mb-4 text-sm text-dim">
          This tab does not hold your key. Enter the password of{' '}
          <span className="text-ink">{account.username}</span> to open your vault here.
        </p>
        <form onSubmit={submit}>
          <Field label="password" error={error}>
            <input
              className={inputClass}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" tone="primary" disabled={busy}>
              unlock
            </Button>
            <Button onClick={signOut}>sign out</Button>
          </div>
        </form>
      </Panel>
    </main>
  );
}

export function App() {
  const [account, setAccount] = useState<MeResponse | null>(null);
  const [unlocked, setUnlocked] = useState<Unlocked | null>(null);
  const [templates, setTemplates] = useState<ServiceTemplate[]>([]);
  const [route, setRoute] = useState<Route>(currentRoute());
  const [fatal, setFatal] = useState<string | null>(null);

  const rememberKek = useCallback((kek: Uint8Array) => {
    sessionStorage.setItem(TAB_KEY_STORAGE, toB64url(kek));
  }, []);

  const reloadTemplates = useCallback(async () => {
    setTemplates((await api.call<{ templates: ServiceTemplate[] }>('GET', '/templates')).templates);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(currentRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const m = await me(api);
        setAccount(m);
        await reloadTemplates();
        const stored = sessionStorage.getItem(TAB_KEY_STORAGE);
        if (stored) {
          try {
            setUnlocked(unlockWithKek(fromB64url(stored), m));
          } catch {
            sessionStorage.removeItem(TAB_KEY_STORAGE);
          }
        }
      } catch (err) {
        setFatal(errorText(err));
      }
    })();
  }, [reloadTemplates]);

  const ctx: AppContext | null = useMemo(
    () =>
      account && unlocked
        ? { api, me: account, unlocked, templates, reloadTemplates, rememberKek }
        : null,
    [account, unlocked, templates, reloadTemplates, rememberKek],
  );

  if (fatal) {
    return (
      <main className="mx-auto max-w-md p-4 pt-16">
        <Notice tone="error">{fatal}</Notice>
        <Button onClick={signOut}>back to login</Button>
      </main>
    );
  }
  if (!account) return <main className="p-8 text-dim">loading…</main>;
  if (!ctx) {
    return (
      <Unlock
        account={account}
        onUnlocked={(u, kek) => {
          rememberKek(kek);
          setUnlocked(u);
        }}
      />
    );
  }

  const isAdmin = account.role === 'admin' || account.role === 'super_admin';
  const page = {
    catalogue: <CataloguePage />,
    credentials: <CredentialsPage />,
    tokens: <TokensPage />,
    account: <AccountPage />,
    users: <AdminUsersPage />,
    invites: <AdminInvitesPage />,
    templates: <AdminTemplatesPage />,
  }[isAdmin || USER_ROUTES.includes(route) ? route : 'catalogue'];

  return (
    <Ctx.Provider value={ctx}>
      <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-3 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3">
          <a href="#/catalogue" className="text-lg font-bold text-phosphor">
            afuera<span className="text-magenta">_</span>
          </a>
          <span className="text-xs text-dim">
            {account.username} · {account.role.replace('_', '-')}
          </span>
        </header>
        <nav
          className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line py-2 text-sm"
          aria-label="main"
        >
          {USER_ROUTES.map((r) => (
            <NavLink key={r} route={r} active={route === r} />
          ))}
          {isAdmin && <span className="text-line">|</span>}
          {isAdmin && ADMIN_ROUTES.map((r) => <NavLink key={r} route={r} active={route === r} />)}
        </nav>
        <main className="flex-1 py-6">{page}</main>
        <footer className="border-t border-line py-3 text-xs text-dim">
          afuera {account.version} · AGPL-3.0 · keys are opened in this browser only
        </footer>
      </div>
    </Ctx.Provider>
  );
}

function NavLink({ route, active }: { route: Route; active: boolean }) {
  return (
    <a
      href={`#/${route}`}
      aria-current={active ? 'page' : undefined}
      className={active ? 'text-cyan underline underline-offset-4' : 'text-ink hover:text-cyan'}
    >
      {route}
    </a>
  );
}
