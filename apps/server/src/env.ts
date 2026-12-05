// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from 'node:fs';

/** Runtime configuration, read once from the environment. */
export interface Config {
  port: number;
  mongoUrl: string;
  redisUrl: string;
  opaqueServerSetup: string;
  /** Use X-Forwarded-For for rate-limit keys. Only behind a reverse proxy that sets it. */
  trustProxy: boolean;
  /** Mark the session cookie Secure. Off only for plain-HTTP local development. */
  secureCookies: boolean;
  /** Optional public base URL, used only by the CLI to print complete invite links. */
  publicUrl: string | null;
  sessionTtlSeconds: number;
  /** Minimum time before any 404 is answered, so failure paths cannot be told apart by timing. */
  notFoundFloorMs: number;
  /** Random extra delay added on top of the floor. */
  notFoundJitterMs: number;
  /** Development and tests only: allow upstreams on private and loopback addresses. */
  allowPrivateUpstreams: boolean;
  /** Static files: the built web app and the public pages. */
  webDir: string;
  version: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new ConfigError(`${name} is required`);
  return value;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0)
    throw new ConfigError(`${name} must be a non-negative integer`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
}

/** Configuration problems at start-up; the message names the variable, never its value. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

let cached: Config | null = null;

/** Loads and validates configuration. Refuses to start without the OPAQUE server setup. */
export function loadConfig(): Config {
  if (cached) return cached;
  cached = {
    port: int('AFUERA_PORT', 8080),
    mongoUrl: required('AFUERA_MONGO_URL'),
    redisUrl: required('AFUERA_REDIS_URL'),
    opaqueServerSetup: required('OPAQUE_SERVER_SETUP'),
    trustProxy: bool('AFUERA_TRUST_PROXY', false),
    secureCookies: bool('AFUERA_SECURE_COOKIES', true),
    publicUrl: process.env.AFUERA_PUBLIC_URL?.replace(/\/+$/, '') || null,
    sessionTtlSeconds: int('AFUERA_SESSION_TTL_HOURS', 12) * 3600,
    notFoundFloorMs: int('AFUERA_NOT_FOUND_FLOOR_MS', 150),
    notFoundJitterMs: int('AFUERA_NOT_FOUND_JITTER_MS', 50),
    allowPrivateUpstreams: bool('AFUERA_ALLOW_PRIVATE_UPSTREAMS', false),
    webDir: process.env.AFUERA_WEB_DIR || new URL('../../web/dist', import.meta.url).pathname,
    version: process.env.AFUERA_VERSION || readVersionFile() || '0.0.0-dev',
  };
  return cached;
}

function readVersionFile(): string | null {
  try {
    const text = readFileSync('/app/VERSION', 'utf8');
    return text.trim().split(' ')[0] || null;
  } catch {
    return null;
  }
}

/** Test hook: forget the cached configuration. */
export function resetConfigForTests(): void {
  cached = null;
}
