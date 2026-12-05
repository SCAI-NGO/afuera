// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Integration test harness: runs the real server as a child process against
// MongoDB and Redis, with a mock upstream, and captures everything it prints
// so the no-leak test can search it.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api, type ApiError, type FetchLike } from '@afuera/client';
import { server as opaqueServer, ready } from '@serenity-kit/opaque';
import { Redis } from 'ioredis';
import { MongoClient } from 'mongodb';

const SERVER_ENTRY = new URL('../src/index.ts', import.meta.url).pathname;

export const MONGO_BASE = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017';
export const REDIS_BASE = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';

/** A cookie-keeping fetch bound to one base URL, standing in for one browser. */
export function browser(base: string): { api: Api; fetch: FetchLike } {
  let cookie = '';
  const f: FetchLike = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set('cookie', cookie);
    const res = await fetch(input, { ...init, headers, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) {
      const pair = set.split(';')[0] ?? '';
      cookie = pair.endsWith('=') ? '' : pair;
    }
    return res;
  };
  return { api: new Api(base, f), fetch: f };
}

function fakeWebDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'afuera-web-'));
  mkdirSync(join(dir, 'public', 's'), { recursive: true });
  mkdirSync(join(dir, 'app', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'public', 'index.html'), '<!doctype html><title>login</title>');
  writeFileSync(join(dir, 'public', 'co2.html'), '<!doctype html><pre>co2</pre>');
  writeFileSync(join(dir, 'public', 'invite.html'), '<!doctype html><title>invite</title>');
  writeFileSync(join(dir, 'public', 'recover.html'), '<!doctype html><title>recover</title>');
  writeFileSync(join(dir, 'public', 's', 'abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'app', 'index.html'), '<!doctype html><div id=root></div>');
  writeFileSync(join(dir, 'app', 'assets', 'def456.js'), 'console.log(2)');
  return dir;
}

export interface TestServer {
  base: string;
  env: Record<string, string>;
  output: () => string;
  stop: () => Promise<void>;
  dbName: string;
  redisDb: number;
  cli: (command: string) => Promise<string>;
}

async function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = s.port as number;
  s.stop(true);
  return port;
}

let redisDbCounter = 3;

/** Starts a server process with a fresh database. */
export async function startServer(overrides: Record<string, string> = {}): Promise<TestServer> {
  await ready;
  const port = await freePort();
  const dbName = `afuera_test_${crypto.randomUUID().replace(/-/g, '')}`;
  const redisDb = redisDbCounter++;
  const redis = new Redis(`${REDIS_BASE}/${redisDb}`);
  await redis.flushdb();
  await redis.quit();
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '/tmp',
    AFUERA_PORT: String(port),
    AFUERA_MONGO_URL: `${MONGO_BASE}/${dbName}`,
    AFUERA_REDIS_URL: `${REDIS_BASE}/${redisDb}`,
    OPAQUE_SERVER_SETUP: opaqueServer.createSetup(),
    AFUERA_SECURE_COOKIES: '0',
    AFUERA_ALLOW_PRIVATE_UPSTREAMS: '1',
    AFUERA_NOT_FOUND_FLOOR_MS: '20',
    AFUERA_NOT_FOUND_JITTER_MS: '5',
    AFUERA_WEB_DIR: fakeWebDir(),
    AFUERA_PUBLIC_URL: 'https://gateway.example.org',
    ...overrides,
  };
  let out = '';
  const proc = Bun.spawn(['bun', SERVER_ENTRY, 'serve'], { env, stdout: 'pipe', stderr: 'pipe' });
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      out += decoder.decode(value);
    }
  };
  void pump(proc.stdout);
  void pump(proc.stderr);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {
      // not up yet
    }
    await Bun.sleep(100);
  }
  const cli = async (command: string) => {
    const p = Bun.spawn(['bun', SERVER_ENTRY, command], { env, stdout: 'pipe', stderr: 'pipe' });
    const text = await new Response(p.stdout).text();
    const err = await new Response(p.stderr).text();
    await p.exited;
    out += text + err;
    return text;
  };
  return {
    base,
    env,
    dbName,
    redisDb,
    output: () => out,
    cli,
    stop: async () => {
      proc.kill('SIGTERM');
      await proc.exited;
      const mongo = new MongoClient(MONGO_BASE);
      await mongo.connect();
      await mongo.db(dbName).dropDatabase();
      await mongo.close();
    },
  };
}

/** Dumps every document of the test database as JSON text. */
export async function dumpMongo(dbName: string): Promise<string> {
  const mongo = new MongoClient(MONGO_BASE);
  await mongo.connect();
  const database = mongo.db(dbName);
  let text = '';
  for (const c of await database.listCollections().toArray()) {
    text += JSON.stringify(await database.collection(c.name).find().toArray());
  }
  await mongo.close();
  return text;
}

/** Dumps every key and value of the test Redis database. */
export async function dumpRedis(redisDb: number): Promise<string> {
  const redis = new Redis(`${REDIS_BASE}/${redisDb}`);
  let text = '';
  for (const key of await redis.keys('*')) {
    const type = await redis.type(key);
    let value: unknown;
    if (type === 'string') value = await redis.get(key);
    else if (type === 'set') value = await redis.smembers(key);
    else value = type;
    text += `${key}=${JSON.stringify(value)}\n`;
  }
  await redis.quit();
  return text;
}

/** A request the mock upstream received. */
export interface Seen {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

/** A mock upstream: echoes requests, streams, redirects, and notices aborted streams. */
export function startUpstream() {
  const seen: Seen[] = [];
  let aborted = 0;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => {
        headers[k] = v;
      });
      const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
      seen.push({ method: req.method, path: url.pathname, query: url.search, headers, body });
      if (url.pathname.endsWith('/redirect')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://elsewhere.example.net/' },
        });
      }
      if (url.pathname.endsWith('/stream')) {
        let i = 0;
        let timer: ReturnType<typeof setInterval> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            timer = setInterval(() => {
              try {
                controller.enqueue(new TextEncoder().encode(`data: chunk ${i++}\n\n`));
              } catch {
                clearInterval(timer);
              }
              if (i > 1000) {
                clearInterval(timer);
                controller.close();
              }
            }, 50);
          },
          cancel() {
            clearInterval(timer);
            aborted++;
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json(
        { method: req.method, path: url.pathname, query: url.search },
        { headers: { 'set-cookie': 'upstream=1', server: 'upstream-server', 'x-upstream': 'yes' } },
      );
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    seen,
    abortedCount: () => aborted,
    stop: () => server.stop(true),
  };
}

/** Awaits a promise that must fail with an API error, and returns the error. */
export async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (err) {
    return err as ApiError;
  }
  throw new Error('expected the call to fail');
}
