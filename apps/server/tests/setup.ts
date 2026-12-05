// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  type Api,
  type Credential,
  type Opened,
  addCredential,
  createToken,
  newRecoveryKey,
  registerWithInvite,
} from '@afuera/client';
import type { ServiceTemplate } from '@afuera/shared';
import { type TestServer, browser } from './harness.js';

/** A bootstrapped installation with one admin and one user who holds a token for `slug`. */
export interface World {
  admin: { api: Api; opened: Opened };
  user: { api: Api; opened: Opened; id: string };
  credential: Credential;
  token: string;
}

/** A minimal header-injecting template for the given origin. */
export function simpleTemplate(slug: string, origin: string): string {
  return `
slug: ${slug}
displayName: ${slug}
upstream: { origin: "${origin}" }
allow: { methods: [GET, POST], pathPrefixes: [/] }
fields: [{ key: key, label: Key, type: secret }]
inject: [{ in: header, name: x-key, value: "{{key}}" }]
rateLimit: { perTokenPerMinute: 100000, perUserPerDay: 1000000 }
`;
}

/** Bootstraps, creates a template, invites a user and gives them a credential and token. */
export async function buildWorld(srv: TestServer, slug: string, origin: string): Promise<World> {
  const code = (await srv.cli('bootstrap')).match(/\/invite#([A-Za-z0-9_-]+)/)?.[1];
  if (!code) throw new Error('bootstrap failed');
  const a = browser(srv.base);
  const adminOpened = await registerWithInvite(a.api, {
    code,
    username: 'root',
    password: 'admin-password',
    recoveryKey: newRecoveryKey().key,
  });
  await a.api.call('PUT', `/admin/templates/${slug}`, { yaml: simpleTemplate(slug, origin) });
  const invite = await a.api.call<{ code: string }>('POST', '/admin/invites', {
    expiresInHours: 1,
  });
  const u = browser(srv.base);
  const opened = await registerWithInvite(u.api, {
    code: invite.code,
    username: 'user',
    password: 'user-password',
    recoveryKey: newRecoveryKey().key,
  });
  const t = (
    await u.api.call<{ templates: ServiceTemplate[] }>('GET', '/templates')
  ).templates.find((x) => x.slug === slug);
  if (!t) throw new Error('template missing');
  const credential = await addCredential(u.api, opened, t, 'main', { key: 'upstream-key' });
  const token = await createToken(u.api, opened, {
    label: 'main',
    expiresAt: null,
    credentials: [credential],
  });
  return {
    admin: { api: a.api, opened: adminOpened },
    user: { api: u.api, opened, id: opened.userId },
    credential,
    token,
  };
}
