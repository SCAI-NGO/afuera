#!/usr/bin/env bun
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One binary, several commands:
//   afuera serve                   run the gateway (default)
//   afuera bootstrap               create the single-use super-admin invite
//   afuera invite                  create a user invite from the shell
//   afuera generate-opaque-setup   print a new OPAQUE_SERVER_SETUP value
//   afuera healthcheck             exit 0 when the local server answers /healthz

import { createHandler } from './app.js';
import { closeDb, db } from './db.js';
import { ConfigError, loadConfig } from './env.js';
import { logError, logStatic } from './log.js';
import { createServerSetup, ensureOpaqueReady } from './opaque.js';
import { closeRedis, redis } from './redis.js';
import { createInvite } from './routes/admin.js';
import { reloadTemplates } from './templates.js';

async function serve(): Promise<void> {
  const config = loadConfig();
  await ensureOpaqueReady();
  await db();
  await redis().ping();
  await reloadTemplates();
  if (config.allowPrivateUpstreams) {
    logStatic(
      'WARNING: AFUERA_ALLOW_PRIVATE_UPSTREAMS is on; this is for development and tests only',
    );
  }
  let server: ReturnType<typeof Bun.serve> | null = null;
  const handler = createHandler((req) => server?.requestIP(req)?.address ?? null);
  server = Bun.serve({
    port: config.port,
    hostname: '0.0.0.0',
    fetch: handler,
    // Streams can be long-lived (SSE); Bun's default idle timeout would cut them.
    idleTimeout: 0,
    maxRequestBodySize: 1024 * 1024 * 1024,
    error(err) {
      logError('server', err);
      return new Response('Not Found\n', { status: 404 });
    },
  });
  logStatic(`listening on port ${config.port}, version ${config.version}`);
  const stop = async () => {
    server?.stop();
    await closeDb();
    await closeRedis();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

function inviteLink(code: string): string {
  const base = loadConfig().publicUrl ?? '';
  return `${base}/invite#${code}`;
}

async function bootstrap(): Promise<void> {
  const { users, invites } = await db();
  if ((await users.countDocuments({ role: 'super_admin' })) > 0) {
    process.stderr.write('afuera: a super-admin already exists; refusing to bootstrap\n');
    process.exitCode = 1;
    return;
  }
  await invites.deleteMany({ role: 'super_admin' });
  const invite = await createInvite('super_admin', 24);
  process.stdout.write(
    `Single-use super-admin invite, valid until ${invite.expiresAt}:\n\n  ${inviteLink(invite.code)}\n\nOpen it in a browser. It is printed once and stored only as a hash.\n`,
  );
}

async function userInvite(): Promise<void> {
  const invite = await createInvite('user', 24 * 7);
  process.stdout.write(
    `User invite, valid until ${invite.expiresAt}:\n\n  ${inviteLink(invite.code)}\n\n`,
  );
}

async function healthcheck(): Promise<void> {
  const port = Number(process.env.AFUERA_PORT || 8080);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    process.exitCode = res.ok ? 0 : 1;
  } catch {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'serve';
  try {
    switch (command) {
      case 'serve':
        await serve();
        return;
      case 'bootstrap':
        await bootstrap();
        break;
      case 'invite':
        await userInvite();
        break;
      case 'generate-opaque-setup':
        await ensureOpaqueReady();
        process.stdout.write(`${createServerSetup()}\n`);
        return;
      case 'healthcheck':
        await healthcheck();
        return;
      default:
        process.stderr.write(
          'usage: afuera [serve|bootstrap|invite|generate-opaque-setup|healthcheck]\n',
        );
        process.exitCode = 2;
        return;
    }
  } catch (err) {
    if (err instanceof ConfigError) process.stderr.write(`afuera: ${err.message}\n`);
    else logError(command, err);
    process.exitCode = 1;
  }
  await closeDb();
  await closeRedis();
}

await main();
