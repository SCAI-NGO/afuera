// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Role } from '@afuera/shared';
import type { Context, MiddlewareHandler } from 'hono';
import * as v from 'valibot';
import { json, notFound } from '../http.js';
import { type Session, getSession } from '../session.js';

/** Hono environment of the API: the resolved session, once a route requires one. */
export type ApiEnv = { Variables: { session: Session } };

/** base64url blob of bounded size. */
export const blob = (max = 65_536) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max), v.regex(/^[A-Za-z0-9_-]+$/));

/** A client-generated 16-byte identifier in base64url. */
export const id16 = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{22}$/));

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

/** Thrown for malformed request bodies; becomes a 400. */
export class BadRequest extends Error {
  override name = 'BadRequest';
}

/** Parses and validates a JSON body. */
export async function body<S extends v.GenericSchema>(
  c: Context,
  schema: S,
): Promise<v.InferOutput<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new BadRequest('body is not JSON');
  }
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) throw new BadRequest('body does not match');
  return parsed.output;
}

/** Generic failure for the public auth endpoints: says nothing about why. */
export function invalid(status = 401): Response {
  return json({ error: 'invalid' }, status);
}

/** 429 with Retry-After. */
export function tooMany(retryAfterSeconds: number): Response {
  return json({ error: 'rate_limited' }, 429, { 'retry-after': String(retryAfterSeconds) });
}

/**
 * Cross-site request protection for state-changing calls: a custom header a
 * cross-site form cannot send, plus Origin and Fetch Metadata checks when the
 * browser provides them. The cookie is SameSite=Strict on top.
 */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD') {
    if (c.req.header('x-requested-with') !== 'fetch') return notFound();
    const site = c.req.header('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return notFound();
    const origin = c.req.header('origin');
    if (origin) {
      let host: string | null = null;
      try {
        host = new URL(origin).host;
      } catch {
        host = null;
      }
      if (!host || host !== c.req.header('host')) return notFound();
    }
  }
  await next();
};

/** Requires a valid session; anything else is the indistinguishable 404. */
export const requireSession: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const session = await getSession(c.req.raw);
  if (!session) return notFound();
  c.set('session', session);
  await next();
};

/** Requires one of the given roles; anything else is the indistinguishable 404. */
export function requireRole(...roles: Role[]): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (!roles.includes(c.get('session').user.role)) return notFound();
    await next();
  };
}

/** A random 16-byte identifier, base64url. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Buffer.from(bytes).toString('base64url');
}
