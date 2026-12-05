// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Response primitives that make the public face indistinguishable: one 404,
// one CORS preflight answer, one latency floor.

import { loadConfig } from './env.js';

const NOT_FOUND_BODY = 'Not Found\n';

/**
 * The one and only 404. Unknown paths, known service paths without a valid
 * token, expired tokens, disabled users, pin mismatches and every protected
 * route without a session all return exactly these bytes.
 */
export function notFound(): Response {
  return new Response(NOT_FOUND_BODY, {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    },
  });
}

const ALLOWED_METHODS = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';
const HEADER_LIST_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+(\s*,\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+)*$/;

/**
 * The CORS preflight answer, identical for every path. It depends only on the
 * headers the browser asks for, never on whether the path exists, so browser
 * clients work and preflights reveal nothing about which slugs exist.
 */
export function preflight(req: Request): Response {
  const asked = req.headers.get('access-control-request-headers') ?? '';
  const headers = new Headers({
    'access-control-allow-origin': '*',
    'access-control-allow-methods': ALLOWED_METHODS,
    'access-control-max-age': '600',
    vary: 'access-control-request-headers',
  });
  if (asked && asked.length <= 2000 && HEADER_LIST_RE.test(asked)) {
    headers.set('access-control-allow-headers', asked);
  }
  return new Response(null, { status: 204, headers });
}

function randomInt(maxExclusive: number): number {
  if (maxExclusive <= 0) return 0;
  return (crypto.getRandomValues(new Uint32Array(1))[0] as number) % maxExclusive;
}

/**
 * Holds a 404 until the floor plus random jitter has passed since the request
 * arrived. The floor sits above the most expensive failing check (token lookup,
 * unwrapping, pin comparison), so every 404 takes the same time whatever path
 * produced it. Timing then says nothing about which slugs exist.
 */
export async function holdNotFound(startedAt: number): Promise<void> {
  const { notFoundFloorMs, notFoundJitterMs } = loadConfig();
  const target = notFoundFloorMs + randomInt(notFoundJitterMs + 1);
  const wait = target - (performance.now() - startedAt);
  if (wait > 0) await Bun.sleep(wait);
}

/** JSON response for the application API (never used on the public face). */
export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
  });
}

/** Headers for every page and asset the server itself produces. */
export const PAGE_SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

/** Content security policy of the login pages and the application. WASM needs wasm-unsafe-eval. */
export const CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
