// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Top-level request dispatch. The public face is a 1994 login page, a decoy
// CSV and one 404; everything else needs a session or a gateway token.

import { join, normalize } from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { loadConfig } from './env.js';
import { CSP, PAGE_SECURITY_HEADERS, holdNotFound, json, notFound, preflight } from './http.js';
import { logError } from './log.js';
import { proxy } from './proxy.js';
import { registerAdminRoutes } from './routes/admin.js';
import { type AddressOf, registerAuthRoutes } from './routes/auth.js';
import { type ApiEnv, BadRequest, requireRole, requireSession, sameOrigin } from './routes/util.js';
import { registerVaultRoutes } from './routes/vault.js';
import { getSession } from './session.js';

const PUBLIC_PAGES: Record<string, string> = {
  '/': 'public/index.html',
  '/invite': 'public/invite.html',
  '/recover': 'public/recover.html',
  '/co2': 'public/co2.html',
};

const ASSET_RE = /^[A-Za-z0-9_-]+\.(js|css|wasm|woff2|svg|png)$/;
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
  png: 'image/png',
};

/** Serves a static file. Bun drops the body of HEAD responses itself and keeps the real length. */
async function serveFile(relative: string, immutable: boolean): Promise<Response> {
  const root = loadConfig().webDir;
  const path = normalize(join(root, relative));
  if (!path.startsWith(root)) return notFound();
  const file = Bun.file(path);
  if (!(await file.exists())) return notFound();
  const ext = path.split('.').pop() ?? '';
  const headers: Record<string, string> = {
    ...PAGE_SECURITY_HEADERS,
    'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
    'cache-control': immutable ? 'private, max-age=31536000, immutable' : 'no-store',
  };
  if (ext === 'html') headers['content-security-policy'] = CSP;
  return new Response(file, { headers });
}

function buildApi(addressOf: AddressOf): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>().basePath('/api');
  api.use(
    '*',
    bodyLimit({ maxSize: 1024 * 1024, onError: () => json({ error: 'too_large' }, 413) }),
  );
  api.use('*', sameOrigin);
  registerAuthRoutes(api, addressOf);
  const authed = new Hono<ApiEnv>();
  authed.use('*', requireSession);
  registerVaultRoutes(authed);
  const admin = new Hono<ApiEnv>();
  admin.use('/admin/*', requireSession, requireRole('admin', 'super_admin'));
  registerAdminRoutes(admin);
  api.route('/', admin);
  api.route('/', authed);
  api.notFound(() => notFound());
  api.onError((err) => {
    if (err instanceof BadRequest) return json({ error: 'bad_request' }, 400);
    logError('api', err);
    return json({ error: 'internal' }, 500);
  });
  return api;
}

/** Builds the fetch handler. `addressOf` resolves the socket address of a request. */
export function createHandler(addressOf: AddressOf): (req: Request) => Promise<Response> {
  const api = buildApi(addressOf);

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;
    if (method === 'OPTIONS') return preflight(req);

    if (path.startsWith('/api/')) return api.fetch(req);

    if (method === 'GET' || method === 'HEAD') {
      const page = PUBLIC_PAGES[path];
      if (page) return serveFile(page, false);
      if (path === '/healthz')
        return new Response('ok\n', { headers: { 'content-type': 'text/plain' } });
      if (path.startsWith('/s/')) {
        const name = path.slice(3);
        return ASSET_RE.test(name) ? serveFile(`public/s/${name}`, true) : notFound();
      }
      if (path === '/app' || path.startsWith('/app/')) {
        // The application bundle exists only for a valid session.
        if (!(await getSession(req))) return notFound();
        if (path.startsWith('/app/assets/')) {
          const name = path.slice('/app/assets/'.length);
          return ASSET_RE.test(name) ? serveFile(`app/assets/${name}`, true) : notFound();
        }
        return serveFile('app/index.html', false);
      }
    }
    return proxy(req, url);
  }

  return async (req: Request) => {
    const startedAt = performance.now();
    let res: Response;
    try {
      res = await route(req);
    } catch (err) {
      logError('request', err);
      res = notFound();
    }
    if (res.status === 404) {
      // Drop whatever produced it and answer with the canonical bytes after the floor.
      await res.body?.cancel();
      await holdNotFound(startedAt);
      return notFound();
    }
    return res;
  };
}
