// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Section 13: every failure on the public face returns the same bytes, after
// the same time. Runs with the production defaults for the latency floor.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type ApiError, createToken, listCredentials } from '@afuera/client';
import { type TestServer, browser, failure, startServer, startUpstream } from './harness.js';
import { type World, buildWorld, simpleTemplate } from './setup.js';

const FLOOR_MS = 150;
const JITTER_MS = 50;

let srv: TestServer;
let upstream: ReturnType<typeof startUpstream>;
let world: World;
const cases: Record<string, () => Request> = {};

function req(path: string, headers: Record<string, string> = {}, method = 'GET'): () => Request {
  return () => new Request(`${srv.base}${path}`, { method, headers });
}

beforeAll(async () => {
  srv = await startServer({
    AFUERA_NOT_FOUND_FLOOR_MS: String(FLOOR_MS),
    AFUERA_NOT_FOUND_JITTER_MS: String(JITTER_MS),
  });
  upstream = startUpstream();
  world = await buildWorld(srv, 'svc', upstream.origin);

  // An expired token: created valid, then left to expire.
  const creds = await listCredentials(world.user.api, world.user.opened);
  const expired = await createToken(world.user.api, world.user.opened, {
    label: 'expiring',
    expiresAt: new Date(Date.now() + 1200),
    credentials: creds,
  });

  // A token of a disabled user.
  const second = await (async () => {
    const invite = await world.admin.api.call<{ code: string }>('POST', '/admin/invites', {
      expiresInHours: 1,
    });
    const { registerWithInvite, newRecoveryKey, addCredential } = await import('@afuera/client');
    const b = browser(srv.base);
    const opened = await registerWithInvite(b.api, {
      code: invite.code,
      username: 'second',
      password: 'pw',
      recoveryKey: newRecoveryKey().key,
    });
    const t = (
      await b.api.call<{ templates: import('@afuera/shared').ServiceTemplate[] }>(
        'GET',
        '/templates',
      )
    ).templates[0]!;
    const cred = await addCredential(b.api, opened, t, 'x', { key: 'k' });
    const tok = await createToken(b.api, opened, {
      label: 'x',
      expiresAt: null,
      credentials: [cred],
    });
    await world.admin.api.call('PATCH', `/admin/users/${opened.userId}`, { status: 'disabled' });
    return tok;
  })();

  // A pin mismatch: a second service whose template changes after the credential was saved.
  const other = startUpstream();
  await world.admin.api.call('PUT', '/admin/templates/moved', {
    yaml: simpleTemplate('moved', upstream.origin),
  });
  const { addCredential } = await import('@afuera/client');
  const t = (
    await world.user.api.call<{ templates: import('@afuera/shared').ServiceTemplate[] }>(
      'GET',
      '/templates',
    )
  ).templates.find((x) => x.slug === 'moved')!;
  const movedCred = await addCredential(world.user.api, world.user.opened, t, 'x', { key: 'k' });
  const pinned = await createToken(world.user.api, world.user.opened, {
    label: 'pinned',
    expiresAt: null,
    credentials: [movedCred],
  });
  await world.admin.api.call('PUT', '/admin/templates/moved', {
    yaml: simpleTemplate('moved', other.origin),
  });
  other.stop();

  await Bun.sleep(1300);
  const wrongSecret = world.token.slice(0, 22) + 'A'.repeat(42);
  const unknownToken = 'B'.repeat(64);

  Object.assign(cases, {
    'unknown path': req('/nothing-here/v1/x'),
    'root-level unknown file': req('/robots.txt'),
    'known slug, no token': req('/svc/v1/x'),
    'known slug, malformed token': req('/svc/v1/x', { authorization: 'Bearer short' }),
    'known slug, unknown token': req('/svc/v1/x', { authorization: `Bearer ${unknownToken}` }),
    'known slug, wrong secret': req('/svc/v1/x', { authorization: `Bearer ${wrongSecret}` }),
    'expired token': req('/svc/v1/x', { authorization: `Bearer ${expired}` }),
    'disabled user': req('/svc/v1/x', { authorization: `Bearer ${second}` }),
    'pin mismatch': req('/moved/v1/x', { authorization: `Bearer ${pinned}` }),
    'valid token, service not granted': req('/moved/v1/x', {
      authorization: `Bearer ${world.token}`,
    }),
    'app without session': req('/app/'),
    'app asset without session': req('/app/assets/def456.js'),
    'api without session': req('/api/me'),
    'admin api without session': req('/api/admin/users'),
    'unknown public asset': req('/s/nope.js'),
    'POST to unknown path': req('/nothing-here', { 'content-type': 'application/json' }, 'POST'),
  });
}, 60_000);

afterAll(async () => {
  upstream.stop();
  await srv.stop();
});

async function snapshot(make: () => Request): Promise<{ bytes: string; ms: number }> {
  const started = performance.now();
  const res = await fetch(make());
  const body = await res.text();
  const ms = performance.now() - started;
  const headers = [...res.headers.entries()].filter(([k]) => k !== 'date').sort();
  return { bytes: JSON.stringify({ status: res.status, headers, body }), ms };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] as number;
}

describe('indistinguishability', () => {
  test('every failure case returns byte-identical responses', async () => {
    const reference = await snapshot(cases['unknown path']!);
    expect(reference.bytes).toContain('"status":404');
    for (const [name, make] of Object.entries(cases)) {
      const s = await snapshot(make);
      if (s.bytes !== reference.bytes) throw new Error(`"${name}" differs: ${s.bytes}`);
    }
  });

  test('no response carries a Server or framework header', async () => {
    const res = await fetch(`${srv.base}/`);
    expect(res.headers.get('server')).toBeNull();
    expect(res.headers.get('x-powered-by')).toBeNull();
    const nf = await fetch(`${srv.base}/x`);
    expect(nf.headers.get('server')).toBeNull();
  });

  test('every failure case takes the same time (latency floor with jitter)', async () => {
    const samples: Record<string, number[]> = {};
    const names = Object.keys(cases);
    for (let round = 0; round < 15; round++) {
      for (const name of names) {
        const list = samples[name] ?? [];
        list.push((await snapshot(cases[name]!)).ms);
        samples[name] = list;
      }
    }
    const medians = Object.fromEntries(names.map((n) => [n, median(samples[n]!)]));
    const values = Object.values(medians);
    for (const [name, m] of Object.entries(medians)) {
      if (m < FLOOR_MS) throw new Error(`"${name}" answered under the floor (${m.toFixed(1)} ms)`);
    }
    const spread = Math.max(...values) - Math.min(...values);
    if (spread > 35)
      throw new Error(`timing spread ${spread.toFixed(1)} ms: ${JSON.stringify(medians)}`);
  }, 120_000);

  test('CORS preflight is identical for every path', async () => {
    const ask = {
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization, content-type',
      origin: 'https://client.example.net',
    };
    const reference = await snapshot(req('/nothing', ask, 'OPTIONS'));
    expect(reference.bytes).toContain('"status":204');
    for (const path of ['/', '/svc/v1/chat', '/moved/x', '/api/login/start', '/app/', '/co2']) {
      expect((await snapshot(req(path, ask, 'OPTIONS'))).bytes).toBe(reference.bytes);
    }
  });

  test('a valid token is not slowed down by the floor', async () => {
    const started = performance.now();
    const res = await fetch(`${srv.base}/svc/v1/x`, {
      headers: { authorization: `Bearer ${world.token}` },
    });
    expect(res.status).toBe(200);
    expect(performance.now() - started).toBeLessThan(FLOOR_MS);
  });
});

describe('private upstream addresses', () => {
  test('are refused when the escape hatch is off', async () => {
    const strict = await startServer({ AFUERA_ALLOW_PRIVATE_UPSTREAMS: '0' });
    try {
      const w = await buildWorld(strict, 'local', 'https://127.0.0.1:9');
      const res = await fetch(`${strict.base}/local/x`, {
        headers: { authorization: `Bearer ${w.token}` },
      });
      expect(res.status).toBe(502);
      expect(await res.text()).toBe('upstream address refused\n');
      const plain = await failure(
        w.admin.api.call('PUT', '/admin/templates/plain', {
          yaml: simpleTemplate('plain', 'http://api.example.com'),
        }),
      );
      expect(plain.status).toBe(400);
    } finally {
      await strict.stop();
    }
  }, 60_000);
});
