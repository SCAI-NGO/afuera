// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The gateway: /<slug>/<rest> → pinned upstream, with the user's own
// credential injected. Steps follow section 10 of the brief. Every failure
// before the request is known to be authentic, and a pin mismatch, returns
// the indistinguishable 404.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  type CredentialPayload,
  canonicalPin,
  decryptCredential,
  equalBytes,
  fromB64url,
  openGrant,
  openTokenPrivateKey,
  parseToken,
  tokenVerifier,
} from '@afuera/crypto-formats';
import {
  type ServiceTemplate,
  mirrorPattern,
  pinFromTemplate,
  renderInjectValue,
} from '@afuera/shared';
import { type TokenDoc, type UserDoc, db } from './db.js';
import { loadConfig } from './env.js';
import { notFound } from './http.js';
import { logError } from './log.js';
import { anonymise, hit } from './ratelimit.js';
import { getTemplate } from './templates.js';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Request headers that would identify the client or the gateway to the upstream. */
const NEVER_FORWARD = new Set([
  'host',
  'cookie',
  'origin',
  'referer',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-server',
  'x-real-ip',
  'via',
  'cf-connecting-ip',
  'true-client-ip',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-fetch-user',
]);

/** Response headers the gateway never passes back. */
const NEVER_RETURN = new Set([
  'set-cookie',
  'set-cookie2',
  'server',
  'x-powered-by',
  'alt-svc',
  'strict-transport-security',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-expose-headers',
  'access-control-max-age',
]);

/** Plain-text response for refusals after authentication. Static bodies only. */
function refuse(status: number, message: string, extra: Record<string, string> = {}): Response {
  return new Response(`${message}\n`, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      ...extra,
    },
  });
}

interface Presented {
  token: string;
  /** Where it came from, so it can be removed before forwarding. */
  from: { kind: 'bearer' } | { kind: 'header'; name: string } | { kind: 'query'; name: string };
}

function extractToken(req: Request, url: URL, t: ServiceTemplate): Presented | null {
  const auth = req.headers.get('authorization');
  const bearer = auth?.match(/^Bearer ([A-Za-z0-9_-]{64})$/);
  if (bearer?.[1]) return { token: bearer[1], from: { kind: 'bearer' } };
  if (!t.inboundAuth.mirrorInject) return null;
  for (const rule of t.inject) {
    const pattern = mirrorPattern(rule.value);
    const raw = rule.in === 'header' ? req.headers.get(rule.name) : url.searchParams.get(rule.name);
    const match = raw ? pattern.exec(raw) : null;
    if (match?.[1]) {
      return {
        token: match[1],
        from:
          rule.in === 'header'
            ? { kind: 'header', name: rule.name }
            : { kind: 'query', name: rule.name },
      };
    }
  }
  return null;
}

interface Authenticated {
  token: TokenDoc;
  user: UserDoc;
  secret: Uint8Array;
}

async function authenticate(presented: string): Promise<Authenticated | null> {
  const parsed = parseToken(presented);
  if (!parsed) return null;
  const { tokens, users } = await db();
  const token = await tokens.findOne({ _id: parsed.id });
  if (!token) return null;
  if (!equalBytes(tokenVerifier(parsed.secret), fromB64url(token.verifier))) return null;
  if (token.expiresAt && token.expiresAt.getTime() <= Date.now()) return null;
  const user = await users.findOne({ _id: token.userId });
  if (!user || user.status !== 'active') return null;
  return { token, user, secret: parsed.secret };
}

async function unlockCredential(
  auth: Authenticated,
  slug: string,
): Promise<CredentialPayload | null> {
  let privateKey: Uint8Array;
  try {
    privateKey = openTokenPrivateKey(auth.secret, auth.token._id, auth.token.encryptedPrivateKey);
  } catch {
    return null;
  }
  try {
    for (const grant of auth.token.grants) {
      let opened: ReturnType<typeof openGrant>;
      try {
        opened = openGrant(privateKey, auth.token._id, grant.credentialId, grant.sealed);
      } catch {
        continue;
      }
      try {
        if (opened.slug !== slug) continue;
        const doc = await (await db()).credentials.findOne({
          _id: grant.credentialId,
          userId: auth.user._id,
        });
        if (!doc) return null;
        const payload = decryptCredential(opened.dek, doc._id, doc.payload);
        return payload.slug === slug ? payload : null;
      } finally {
        opened.dek.fill(0);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    privateKey.fill(0);
  }
}

/** Rejects `.`/`..` segments (also percent-encoded), backslashes and empty segments. */
function isCleanPath(path: string): boolean {
  if (path.includes('\\') || path.includes('//')) return false;
  for (const segment of path.split('/')) {
    const decoded = segment.replace(/%2e/gi, '.');
    if (decoded === '.' || decoded === '..') return false;
  }
  return !/%2f|%5c/i.test(path);
}

function joinPath(basePath: string, rest: string): string {
  const base = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  return `${base}${rest}`;
}

/** Private, loopback, link-local, CGNAT, multicast and unspecified ranges for IPv4 and IPv6. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    const first = Number.parseInt(lower.split(':')[0] || '0', 16);
    return (
      (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
      (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (first & 0xff00) === 0xff00 || // multicast
      lower.startsWith('64:ff9b:') || // NAT64 can reach IPv4 private space
      lower.startsWith('2002:') // 6to4 embeds IPv4
    );
  }
  return true;
}

async function destinationAllowed(hostname: string): Promise<boolean> {
  if (loadConfig().allowPrivateUpstreams) return true;
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return !isPrivateAddress(host);
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    return addresses.length > 0 && addresses.every((a) => !isPrivateAddress(a.address));
  } catch {
    return false;
  }
}

function limitedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) controller.error(new BodyTooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
}

class BodyTooLarge extends Error {
  override name = 'BodyTooLarge';
}

/**
 * Handles one gateway request. Returns the indistinguishable 404 for every
 * failure the brief lists (unknown slug, missing or invalid token, expired
 * token, disabled user, pin mismatch); the caller applies the latency floor.
 */
export async function proxy(req: Request, url: URL): Promise<Response> {
  const match = url.pathname.match(/^\/([a-z0-9-]{1,63})(\/.*)?$/);
  if (!match?.[1]) return notFound();
  const slug = match[1];
  const rest = match[2] ?? '/';
  const template = getTemplate(slug);
  if (!template) return notFound();

  const presented = extractToken(req, url, template);
  if (!presented) return notFound();
  const auth = await authenticate(presented.token);
  if (!auth) return notFound();

  const limits = {
    perTokenPerMinute:
      auth.user.rateLimit?.perTokenPerMinute ?? template.rateLimit.perTokenPerMinute,
    perUserPerDay: auth.user.rateLimit?.perUserPerDay ?? template.rateLimit.perUserPerDay,
  };
  const perToken = await hit(
    `tok:${anonymise(`${auth.token._id}:${slug}`)}`,
    limits.perTokenPerMinute,
    60,
  );
  if (!perToken.allowed)
    return refuse(429, 'rate limited', { 'retry-after': String(perToken.retryAfterSeconds) });
  const perUser = await hit(
    `usr:${anonymise(`${auth.user._id}:${slug}`)}`,
    limits.perUserPerDay,
    86_400,
  );
  if (!perUser.allowed)
    return refuse(429, 'rate limited', { 'retry-after': String(perUser.retryAfterSeconds) });

  const credential = await unlockCredential(auth, slug);
  if (!credential) return notFound();
  if (canonicalPin(credential.pin) !== canonicalPin(pinFromTemplate(template))) return notFound();

  const method = req.method.toUpperCase();
  if (!(template.allow.methods as string[]).includes(method))
    return refuse(405, 'method not allowed');
  if (!isCleanPath(rest) || !template.allow.pathPrefixes.some((p) => rest.startsWith(p))) {
    return refuse(403, 'path not allowed');
  }
  const maxBytes = Math.floor(template.allow.maxRequestBodyMb * 1024 * 1024);
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes)
    return refuse(413, 'request body too large');

  const pin = credential.pin;
  const target = new URL(pin.origin);
  target.pathname = joinPath(pin.basePath, rest);
  const query = new URLSearchParams(url.search);
  if (presented.from.kind === 'query') query.delete(presented.from.name);

  const headers = new Headers();
  const strip = new Set(template.stripRequestHeaders.map((h) => h.toLowerCase()));
  req.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || NEVER_FORWARD.has(lower) || strip.has(lower)) return;
    if (presented.from.kind === 'bearer' && lower === 'authorization') return;
    if (presented.from.kind === 'header' && lower === presented.from.name.toLowerCase()) return;
    headers.set(name, value);
  });
  for (const rule of pin.inject) {
    const value = renderInjectValue(rule.value, credential.fields);
    if (/[\r\n\0]/.test(value)) return refuse(502, 'stored credential is malformed');
    if (rule.in === 'header') headers.set(rule.name, value);
    else query.set(rule.name, value);
  }
  target.search = query.toString();

  if (!(await destinationAllowed(target.hostname))) return refuse(502, 'upstream address refused');

  const hasBody = method !== 'GET' && method !== 'HEAD' && req.body !== null;
  let upstream: Response;
  try {
    const init: BunFetchRequestInit = {
      method,
      headers,
      body: hasBody ? limitedBody(req.body as ReadableStream<Uint8Array>, maxBytes) : undefined,
      redirect: 'manual',
      signal: req.signal,
      // Pass compressed bodies through untouched; Content-Encoding stays truthful.
      decompress: false,
    };
    upstream = await fetch(target, init);
  } catch (err) {
    if (
      err instanceof BodyTooLarge ||
      (err instanceof Error && err.cause instanceof BodyTooLarge)
    ) {
      return refuse(413, 'request body too large');
    }
    if (req.signal.aborted) return refuse(499, 'client closed request');
    logError('proxy upstream', err);
    return refuse(502, 'upstream unreachable');
  } finally {
    for (const key of Object.keys(credential.fields)) credential.fields[key] = '';
  }

  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    await upstream.body?.cancel();
    return refuse(502, 'upstream redirect refused');
  }
  if (
    !template.allow.streaming &&
    (upstream.headers.get('content-type') ?? '').includes('text/event-stream')
  ) {
    await upstream.body?.cancel();
    return refuse(502, 'streaming not allowed for this service');
  }

  const out = new Headers();
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || NEVER_RETURN.has(lower)) return;
    out.append(name, value);
  });
  out.set('access-control-allow-origin', '*');
  out.set('access-control-expose-headers', '*');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  });
}
