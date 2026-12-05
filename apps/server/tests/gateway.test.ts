// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The whole system through its HTTP surface: bootstrap, invites, OPAQUE,
// vault, templates, tokens, grants, the proxy path and its refusals. The last
// test searches all output, MongoDB and Redis for the marker secrets used
// throughout the file.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  type Api,
  ApiError,
  type Opened,
  addCredential,
  confirmPin,
  createToken,
  destroyAccount,
  grant,
  listCredentials,
  listTokens,
  login,
  newRecoveryKey,
  pinState,
  recover,
  registerWithInvite,
  revokeGrant,
  updateCredential,
} from '@afuera/client';
import type { ServiceTemplate } from '@afuera/shared';
import {
  type TestServer,
  browser,
  dumpMongo,
  dumpRedis,
  failure,
  startServer,
  startUpstream,
} from './harness.js';

// Marker secrets: none of these may ever appear in output, MongoDB or Redis.
const MARK = {
  adminPassword: 'MARKER-admin-password-7f3a',
  userPassword: 'MARKER-user-password-91bc',
  newPassword: 'MARKER-new-password-55de',
  upstreamKey: 'MARKERupstreamKey0000000001',
  rotatedKey: 'MARKERupstreamKey0000000002',
  path: 'MARKERPATH4242',
  header: 'MARKER-client-header-value',
  body: 'MARKER-request-body-content',
  query: 'MARKERQUERY777',
};
const tokens: string[] = [];
const recoveryTexts: string[] = [];

let srv: TestServer;
let upstream: ReturnType<typeof startUpstream>;
let admin: { api: Api; opened: Opened };
let user: { api: Api; opened: Opened };

function mockTemplateYaml(origin: string, overrides = ''): string {
  return `
slug: mock
displayName: Mock API
description: Test upstream
upstream:
  origin: ${origin}
  basePath: /
allow:
  methods: [GET, POST]
  pathPrefixes: [/v1/]
  maxRequestBodyMb: 0.001
  streaming: true
fields:
  - key: key
    label: API key
    type: secret
inject:
  - in: header
    name: x-mock-key
    value: "KEY {{key}}"
inboundAuth:
  mirrorInject: true
stripRequestHeaders: [x-strip-me]
rateLimit:
  perTokenPerMinute: 1000
  perUserPerDay: 100000
${overrides}`;
}

function queryTemplateYaml(origin: string): string {
  return `
slug: mockq
displayName: Mock query API
upstream: { origin: "${origin}" }
allow: { methods: [GET], pathPrefixes: [/] }
fields: [{ key: key, label: Key, type: secret }]
inject: [{ in: query, name: api_key, value: "{{key}}" }]
inboundAuth: { mirrorInject: true }
rateLimit: { perTokenPerMinute: 3, perUserPerDay: 1000 }
`;
}

async function putTemplate(api: Api, slug: string, yaml: string): Promise<void> {
  await api.call('PUT', `/admin/templates/${slug}`, { yaml });
}

async function templates(api: Api): Promise<ServiceTemplate[]> {
  return (await api.call<{ templates: ServiceTemplate[] }>('GET', '/templates')).templates;
}

function inviteCode(cliOutput: string): string {
  const m = cliOutput.match(/\/invite#([A-Za-z0-9_-]+)/);
  if (!m?.[1]) throw new Error('no invite link printed');
  return m[1];
}

beforeAll(async () => {
  srv = await startServer();
  upstream = startUpstream();
});

afterAll(async () => {
  upstream.stop();
  await srv.stop();
});

describe('onboarding', () => {
  test('bootstrap prints a single-use invite with the configured public URL', async () => {
    const out = await srv.cli('bootstrap');
    expect(out).toContain('https://gateway.example.org/invite#');
    const rk = newRecoveryKey();
    recoveryTexts.push(rk.text);
    const b = browser(srv.base);
    const opened = await registerWithInvite(b.api, {
      code: inviteCode(out),
      username: 'root',
      password: MARK.adminPassword,
      recoveryKey: rk.key,
    });
    admin = { api: b.api, opened };
    const me = await b.api.call<{ role: string }>('GET', '/me');
    expect(me.role).toBe('super_admin');
    // A second bootstrap is refused.
    expect(await srv.cli('bootstrap')).not.toContain('/invite#');
  });

  test('an invite works once', async () => {
    const invite = await admin.api.call<{ code: string }>('POST', '/admin/invites', {
      expiresInHours: 1,
    });
    const rk = newRecoveryKey();
    recoveryTexts.push(rk.text);
    const b = browser(srv.base);
    const opened = await registerWithInvite(b.api, {
      code: invite.code,
      username: 'alice',
      password: MARK.userPassword,
      recoveryKey: rk.key,
    });
    user = { api: b.api, opened };
    const again = browser(srv.base);
    await expect(
      registerWithInvite(again.api, {
        code: invite.code,
        username: 'mallory',
        password: 'x',
        recoveryKey: rk.key,
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  test('login unlocks the same vault key; wrong password and unknown user fail alike', async () => {
    const b = browser(srv.base);
    const opened = await login(b.api, 'alice', MARK.userPassword);
    expect(opened.vaultKey).toEqual(user.opened.vaultKey);
    const wrong = await failure(login(browser(srv.base).api, 'alice', 'nope'));
    const unknown = await failure(login(browser(srv.base).api, 'nobody', 'nope'));
    expect(wrong).toBeInstanceOf(ApiError);
    expect(unknown).toBeInstanceOf(ApiError);
    expect([wrong.status, wrong.body]).toEqual([unknown.status, unknown.body]);
  });

  test('a user is not an admin', async () => {
    const res = await failure(user.api.call('GET', '/admin/users'));
    expect(res.status).toBe(404);
  });

  test('the admin sees username, role, status and creation date only', async () => {
    const users = await admin.api.call<Record<string, unknown>[]>('GET', '/admin/users');
    expect(Object.keys(users[0] ?? {}).sort()).toEqual([
      'createdAt',
      'id',
      'rateLimit',
      'role',
      'status',
      'username',
    ]);
  });
});

describe('gateway', () => {
  let token = '';

  test('templates are validated on save', async () => {
    const bad = await failure(
      admin.api.call('PUT', '/admin/templates/broken', { yaml: 'slug: broken\n' }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body?.errors?.length).toBeGreaterThan(0);
    await putTemplate(admin.api, 'mock', mockTemplateYaml(upstream.origin));
    await putTemplate(admin.api, 'mockq', queryTemplateYaml(upstream.origin));
  });

  test('a stored credential and a token reach the upstream with the key injected', async () => {
    const t = (await templates(user.api)).find((x) => x.slug === 'mock')!;
    const cred = await addCredential(user.api, user.opened, t, 'work', { key: MARK.upstreamKey });
    token = await createToken(user.api, user.opened, {
      label: 'laptop',
      expiresAt: null,
      credentials: [cred],
    });
    tokens.push(token);
    const res = await fetch(`${srv.base}/mock/v1/echo/${MARK.path}?q=${MARK.query}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        cookie: 'sid=whatever',
        'x-forwarded-for': '203.0.113.9',
        'x-strip-me': 'gone',
        'x-client': MARK.header,
      },
      body: MARK.body,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('server')).toBeNull();
    expect(res.headers.get('x-upstream')).toBe('yes');
    const seen = upstream.seen.at(-1)!;
    expect(seen.path).toBe(`/v1/echo/${MARK.path}`);
    expect(seen.headers['x-mock-key']).toBe(`KEY ${MARK.upstreamKey}`);
    expect(seen.headers.authorization).toBeUndefined();
    expect(seen.headers.cookie).toBeUndefined();
    expect(seen.headers['x-forwarded-for']).toBeUndefined();
    expect(seen.headers['x-strip-me']).toBeUndefined();
    expect(seen.headers['x-client']).toBe(MARK.header);
    expect(seen.body).toBe(MARK.body);
  });

  test('mirrored inbound auth: the token where the upstream expects its key', async () => {
    const res = await fetch(`${srv.base}/mock/v1/echo`, {
      headers: { 'x-mock-key': `KEY ${token}` },
    });
    expect(res.status).toBe(200);
    expect(upstream.seen.at(-1)!.headers['x-mock-key']).toBe(`KEY ${MARK.upstreamKey}`);
  });

  test('query injection and mirrored query auth', async () => {
    const t = (await templates(user.api)).find((x) => x.slug === 'mockq')!;
    const cred = await addCredential(user.api, user.opened, t, 'private', {
      key: MARK.upstreamKey,
    });
    const [tok] = await listTokens(user.api, user.opened);
    expect(tok?.label).toBe('laptop');
    await grant(user.api, tok!, cred, await listCredentials(user.api, user.opened));
    const res = await fetch(`${srv.base}/mockq/x?api_key=${token}&keep=1`);
    expect(res.status).toBe(200);
    const q = new URLSearchParams(upstream.seen.at(-1)!.query);
    expect(q.get('api_key')).toBe(MARK.upstreamKey);
    expect(q.get('keep')).toBe('1');
  });

  test('rate limit per token returns 429 with Retry-After', async () => {
    let last: Response | null = null;
    for (let i = 0; i < 4; i++)
      last = await fetch(`${srv.base}/mockq/x`, { headers: { authorization: `Bearer ${token}` } });
    expect(last?.status).toBe(429);
    expect(Number(last?.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('streams are passed through without buffering', async () => {
    const res = await fetch(`${srv.base}/mock/v1/stream`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('chunk 0');
    await reader.cancel();
  });

  test('a client abort reaches the upstream', async () => {
    const before = upstream.abortedCount();
    const controller = new AbortController();
    const res = await fetch(`${srv.base}/mock/v1/stream`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    for (let i = 0; i < 40 && upstream.abortedCount() === before; i++) await Bun.sleep(50);
    expect(upstream.abortedCount()).toBeGreaterThan(before);
  });

  test('method, path prefix, traversal and body size are enforced', async () => {
    const auth = { authorization: `Bearer ${token}` };
    expect((await fetch(`${srv.base}/mock/v1/x`, { method: 'DELETE', headers: auth })).status).toBe(
      405,
    );
    expect((await fetch(`${srv.base}/mock/v2/x`, { headers: auth })).status).toBe(403);
    expect((await fetch(`${srv.base}/mock/v1/%2e%2e/admin`, { headers: auth })).status).toBe(403);
    const big = 'x'.repeat(2000);
    expect(
      (await fetch(`${srv.base}/mock/v1/x`, { method: 'POST', headers: auth, body: big })).status,
    ).toBe(413);
  });

  test('upstream redirects are refused, not followed', async () => {
    const res = await fetch(`${srv.base}/mock/v1/redirect`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'manual',
    });
    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
  });

  test('rotating the upstream key keeps the same token working', async () => {
    const cred = (await listCredentials(user.api, user.opened)).find(
      (c) => c.payload.slug === 'mock',
    )!;
    await updateCredential(user.api, cred, { ...cred.payload, fields: { key: MARK.rotatedKey } });
    const res = await fetch(`${srv.base}/mock/v1/echo`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(upstream.seen.at(-1)!.headers['x-mock-key']).toBe(`KEY ${MARK.rotatedKey}`);
  });

  test('a changed template origin is refused until the user confirms it', async () => {
    const other = startUpstream();
    try {
      await putTemplate(admin.api, 'mock', mockTemplateYaml(other.origin));
      const res = await fetch(`${srv.base}/mock/v1/echo`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(404);
      expect(other.seen.length).toBe(0);
      const list = await templates(user.api);
      const cred = (await listCredentials(user.api, user.opened)).find(
        (c) => c.payload.slug === 'mock',
      )!;
      expect(pinState(cred, list)).toBe('changed');
      await confirmPin(user.api, cred, list.find((t) => t.slug === 'mock')!);
      const ok = await fetch(`${srv.base}/mock/v1/echo`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(ok.status).toBe(200);
      expect(other.seen.length).toBe(1);
    } finally {
      await putTemplate(admin.api, 'mock', mockTemplateYaml(upstream.origin));
      const cred = (await listCredentials(user.api, user.opened)).find(
        (c) => c.payload.slug === 'mock',
      )!;
      await confirmPin(user.api, cred, (await templates(user.api)).find((t) => t.slug === 'mock')!);
      other.stop();
    }
  });

  test('revoking a grant stops that service for the token', async () => {
    const creds = await listCredentials(user.api, user.opened);
    const q = creds.find((c) => c.payload.slug === 'mockq')!;
    const [tok] = await listTokens(user.api, user.opened);
    // Lift the limit the earlier test exhausted; rate limits are not part of the pin.
    await putTemplate(
      admin.api,
      'mockq',
      queryTemplateYaml(upstream.origin).replace('perTokenPerMinute: 3', 'perTokenPerMinute: 1000'),
    );
    expect(
      (await fetch(`${srv.base}/mockq/x`, { headers: { authorization: `Bearer ${token}` } }))
        .status,
    ).toBe(200);
    await revokeGrant(user.api, tok!.id, q.id);
    const res = await fetch(`${srv.base}/mockq/x`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });

  test('template YAML exports and imports', async () => {
    const yaml = await admin.api.text('/admin/templates/export');
    expect(yaml).toContain('slug: mock');
    const r = await admin.api.call<{ skipped: string[] }>('POST', '/admin/templates/import', {
      yaml,
      replaceExisting: false,
    });
    expect(r.skipped.sort()).toEqual(['mock', 'mockq']);
  });
});

describe('account', () => {
  test('recovery sets a new password and keeps the vault', async () => {
    const b = browser(srv.base);
    const opened = await recover(b.api, {
      username: 'alice',
      recoveryKeyText: recoveryTexts[1]!,
      newPassword: MARK.newPassword,
    });
    expect(opened.vaultKey).toEqual(user.opened.vaultKey);
    expect((await listCredentials(b.api, opened)).length).toBe(2);
    await expect(login(browser(srv.base).api, 'alice', MARK.userPassword)).rejects.toBeInstanceOf(
      ApiError,
    );
    user = { api: b.api, opened: await login(browser(srv.base).api, 'alice', MARK.newPassword) };
    user.api = b.api;
  });

  test('a wrong recovery key fails like an unknown user', async () => {
    const wrong = await failure(
      recover(browser(srv.base).api, {
        username: 'alice',
        recoveryKeyText: recoveryTexts[0]!,
        newPassword: 'x',
      }),
    );
    const unknown = await failure(
      recover(browser(srv.base).api, {
        username: 'nobody',
        recoveryKeyText: recoveryTexts[0]!,
        newPassword: 'x',
      }),
    );
    expect([wrong.status, wrong.body]).toEqual([unknown.status, unknown.body]);
  });

  test('disabling a user turns their tokens into 404s; enabling restores them', async () => {
    const users = await admin.api.call<{ id: string; username: string }[]>('GET', '/admin/users');
    const alice = users.find((u) => u.username === 'alice')!;
    await admin.api.call('PATCH', `/admin/users/${alice.id}`, { status: 'disabled' });
    expect(
      (
        await fetch(`${srv.base}/mock/v1/echo`, {
          headers: { authorization: `Bearer ${tokens[0]}` },
        })
      ).status,
    ).toBe(404);
    await admin.api.call('PATCH', `/admin/users/${alice.id}`, { status: 'active' });
    expect(
      (
        await fetch(`${srv.base}/mock/v1/echo`, {
          headers: { authorization: `Bearer ${tokens[0]}` },
        })
      ).status,
    ).toBe(200);
  });

  test('an expired token is a 404', async () => {
    const b = browser(srv.base);
    const opened = await login(b.api, 'alice', MARK.newPassword);
    const creds = await listCredentials(b.api, opened);
    const t = await createToken(b.api, opened, {
      label: 'short',
      expiresAt: new Date(Date.now() + 1500),
      credentials: creds.filter((c) => c.payload.slug === 'mock'),
    });
    tokens.push(t);
    expect(
      (await fetch(`${srv.base}/mock/v1/echo`, { headers: { authorization: `Bearer ${t}` } }))
        .status,
    ).toBe(200);
    await Bun.sleep(1700);
    expect(
      (await fetch(`${srv.base}/mock/v1/echo`, { headers: { authorization: `Bearer ${t}` } }))
        .status,
    ).toBe(404);
  });

  test('the kill switch deletes everything at once', async () => {
    const invite = await admin.api.call<{ code: string }>('POST', '/admin/invites', {
      expiresInHours: 1,
    });
    const b = browser(srv.base);
    const rk = newRecoveryKey();
    recoveryTexts.push(rk.text);
    const opened = await registerWithInvite(b.api, {
      code: invite.code,
      username: 'bob',
      password: MARK.userPassword,
      recoveryKey: rk.key,
    });
    const t = (await templates(b.api)).find((x) => x.slug === 'mock')!;
    const cred = await addCredential(b.api, opened, t, 'x', { key: MARK.upstreamKey });
    const tok = await createToken(b.api, opened, {
      label: 'x',
      expiresAt: null,
      credentials: [cred],
    });
    tokens.push(tok);
    expect(
      (await fetch(`${srv.base}/mock/v1/echo`, { headers: { authorization: `Bearer ${tok}` } }))
        .status,
    ).toBe(200);
    await destroyAccount(b.api, 'bob');
    expect(
      (await fetch(`${srv.base}/mock/v1/echo`, { headers: { authorization: `Bearer ${tok}` } }))
        .status,
    ).toBe(404);
    await expect(login(browser(srv.base).api, 'bob', MARK.userPassword)).rejects.toBeInstanceOf(
      ApiError,
    );
    const users = await admin.api.call<{ username: string }[]>('GET', '/admin/users');
    expect(users.map((u) => u.username)).not.toContain('bob');
  });
});

describe('zero logging', () => {
  test('no marker secret, path, header, body or token appears in output, MongoDB or Redis', async () => {
    const haystacks = {
      output: srv.output(),
      mongo: await dumpMongo(srv.dbName),
      redis: await dumpRedis(srv.redisDb),
    };
    const needles = [
      ...Object.values(MARK),
      ...tokens,
      ...tokens.map((t) => t.slice(22)),
      ...recoveryTexts,
    ];
    for (const [where, text] of Object.entries(haystacks)) {
      for (const needle of needles) {
        if (text.includes(needle)) throw new Error(`a marker leaked into ${where}`);
      }
    }
    // The output holds only the start-up line and CLI text, nothing per request.
    expect(haystacks.output).not.toContain('127.0.0.1');
    expect(haystacks.output).not.toContain('alice');
    expect(haystacks.output).not.toContain('error in');
  });
});
