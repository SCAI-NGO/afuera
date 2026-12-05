// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The signed-in user's own data: account, credentials, tokens and grants.
// Every blob here is ciphertext produced in the browser; the server only
// stores, lists and deletes it, and checks ownership.

import { fromB64url, hashVerifier } from '@afuera/crypto-formats';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { db } from '../db.js';
import { loadConfig } from '../env.js';
import { json, notFound } from '../http.js';
import {
  ensureOpaqueReady,
  newOpaqueSessionId,
  registrationResponse,
  storeOpaqueState,
  takeOpaqueState,
} from '../opaque.js';
import { clearCookie, destroySession, destroyUserSessions } from '../session.js';
import { templateList } from '../templates.js';
import { type ApiEnv, blob, body, id16, invalid } from './util.js';

const MAX_CREDENTIALS = 200;
const MAX_TOKENS = 100;
const MAX_GRANTS = 50;

const grantSchema = v.object({ credentialId: id16, sealed: blob(1024) });

/** Deletes everything a user owns. Used by the kill switch and by admin deletion. */
export async function deleteUserData(userId: string): Promise<void> {
  const { users, credentials, tokens } = await db();
  await tokens.deleteMany({ userId });
  await credentials.deleteMany({ userId });
  await users.deleteOne({ _id: userId });
  await destroyUserSessions(userId);
}

/** Registers the routes of the signed-in user. The caller mounts requireSession before them. */
export function registerVaultRoutes(app: Hono<ApiEnv>): void {
  app.get('/me', (c) => {
    const { user } = c.get('session');
    return json({
      userId: user._id,
      username: user.username,
      role: user.role,
      vaultKeyPassword: user.vaultKeyPassword,
      version: loadConfig().version,
    });
  });

  app.post('/logout', async (c) => {
    const { sid, user } = c.get('session');
    await destroySession(sid, user._id);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
  });

  app.post('/me/password/start', async (c) => {
    await ensureOpaqueReady();
    const { user } = c.get('session');
    const b = await body(c, v.object({ registrationRequest: blob(4096) }));
    const id = newOpaqueSessionId();
    await storeOpaqueState('password', id, { userId: user._id });
    return json({
      sessionId: id,
      registrationResponse: registrationResponse(user._id, b.registrationRequest),
    });
  });

  app.post('/me/password/finish', async (c) => {
    const { sid, user } = c.get('session');
    const b = await body(
      c,
      v.object({
        sessionId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{22}$/)),
        registrationRecord: blob(4096),
        vaultKeyPassword: blob(512),
      }),
    );
    const state = await takeOpaqueState('password', b.sessionId);
    if (state?.userId !== user._id) return invalid(400);
    await (await db()).users.updateOne(
      { _id: user._id },
      { $set: { opaqueRecord: b.registrationRecord, vaultKeyPassword: b.vaultKeyPassword } },
    );
    await destroyUserSessions(user._id, sid);
    return json({ ok: true });
  });

  app.put('/me/recovery', async (c) => {
    const { user } = c.get('session');
    const b = await body(c, v.object({ vaultKeyRecovery: blob(512), recoveryVerifier: blob(64) }));
    await (await db()).users.updateOne(
      { _id: user._id },
      {
        $set: {
          vaultKeyRecovery: b.vaultKeyRecovery,
          recoveryVerifierHash: hashVerifier(fromB64url(b.recoveryVerifier)),
        },
      },
    );
    return json({ ok: true });
  });

  // Kill switch: only the user can trigger it, and it takes effect at once.
  app.delete('/me', async (c) => {
    const { user } = c.get('session');
    const b = await body(c, v.object({ confirm: v.string() }));
    if (b.confirm !== user.username) return invalid(400);
    await deleteUserData(user._id);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
  });

  app.get('/templates', (c) => json({ templates: templateList() }));

  app.get('/credentials', async (c) => {
    const { user } = c.get('session');
    const list = await (await db()).credentials.find({ userId: user._id }).toArray();
    return json(list.map((d) => ({ id: d._id, dek: d.dek, payload: d.payload })));
  });

  app.post('/credentials', async (c) => {
    const { user } = c.get('session');
    const b = await body(c, v.object({ id: id16, dek: blob(512), payload: blob(32_768) }));
    const { credentials } = await db();
    if ((await credentials.countDocuments({ userId: user._id })) >= MAX_CREDENTIALS) {
      return json({ error: 'too_many_credentials' }, 409);
    }
    try {
      await credentials.insertOne({ _id: b.id, userId: user._id, dek: b.dek, payload: b.payload });
    } catch {
      return json({ error: 'conflict' }, 409);
    }
    return json({ ok: true }, 201);
  });

  // Rotation and pin confirmation: the payload is re-encrypted under the same DEK,
  // so every sealed grant keeps working.
  app.put('/credentials/:id', async (c) => {
    const { user } = c.get('session');
    const b = await body(c, v.object({ payload: blob(32_768) }));
    const r = await (await db()).credentials.updateOne(
      { _id: c.req.param('id'), userId: user._id },
      { $set: { payload: b.payload } },
    );
    return r.matchedCount === 1 ? json({ ok: true }) : notFound();
  });

  app.delete('/credentials/:id', async (c) => {
    const { user } = c.get('session');
    const id = c.req.param('id');
    const { credentials, tokens } = await db();
    const r = await credentials.deleteOne({ _id: id, userId: user._id });
    if (r.deletedCount !== 1) return notFound();
    await tokens.updateMany({ userId: user._id }, { $pull: { grants: { credentialId: id } } });
    return json({ ok: true });
  });

  app.get('/tokens', async (c) => {
    const { user } = c.get('session');
    const list = await (await db()).tokens.find({ userId: user._id }).toArray();
    return json(
      list.map((t) => ({
        id: t._id,
        meta: t.meta,
        publicKey: t.publicKey,
        expiresAt: t.expiresAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
        grants: t.grants.map((g) => ({ credentialId: g.credentialId })),
      })),
    );
  });

  app.post('/tokens', async (c) => {
    const { user } = c.get('session');
    const b = await body(
      c,
      v.object({
        id: id16,
        meta: blob(2048),
        publicKey: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{43}$/)),
        encryptedPrivateKey: blob(512),
        verifier: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{43}$/)),
        expiresAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
        grants: v.pipe(v.array(grantSchema), v.maxLength(MAX_GRANTS)),
      }),
    );
    const expiresAt = b.expiresAt ? new Date(b.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) return invalid(400);
    const { tokens, credentials } = await db();
    if ((await tokens.countDocuments({ userId: user._id })) >= MAX_TOKENS) {
      return json({ error: 'too_many_tokens' }, 409);
    }
    const ids = [...new Set(b.grants.map((g) => g.credentialId))];
    if (ids.length !== b.grants.length) return invalid(400);
    if (
      ids.length &&
      (await credentials.countDocuments({ _id: { $in: ids }, userId: user._id })) !== ids.length
    ) {
      return invalid(400);
    }
    try {
      await tokens.insertOne({
        _id: b.id,
        userId: user._id,
        meta: b.meta,
        publicKey: b.publicKey,
        encryptedPrivateKey: b.encryptedPrivateKey,
        verifier: b.verifier,
        expiresAt,
        createdAt: new Date(),
        grants: b.grants,
      });
    } catch {
      return json({ error: 'conflict' }, 409);
    }
    return json({ ok: true }, 201);
  });

  app.put('/tokens/:id/grants/:credentialId', async (c) => {
    const { user } = c.get('session');
    const tokenId = c.req.param('id');
    const credentialId = c.req.param('credentialId');
    const b = await body(c, v.object({ sealed: blob(1024) }));
    const { tokens, credentials } = await db();
    if (
      !(await credentials.findOne(
        { _id: credentialId, userId: user._id },
        { projection: { _id: 1 } },
      ))
    ) {
      return notFound();
    }
    const token = await tokens.findOne(
      { _id: tokenId, userId: user._id },
      { projection: { grants: 1 } },
    );
    if (!token) return notFound();
    const others = token.grants.filter((g) => g.credentialId !== credentialId);
    if (others.length >= MAX_GRANTS) return json({ error: 'too_many_grants' }, 409);
    await tokens.updateOne(
      { _id: tokenId, userId: user._id },
      { $set: { grants: [...others, { credentialId, sealed: b.sealed }] } },
    );
    return json({ ok: true });
  });

  app.delete('/tokens/:id/grants/:credentialId', async (c) => {
    const { user } = c.get('session');
    const r = await (await db()).tokens.updateOne(
      { _id: c.req.param('id'), userId: user._id },
      { $pull: { grants: { credentialId: c.req.param('credentialId') } } },
    );
    return r.matchedCount === 1 ? json({ ok: true }) : notFound();
  });

  app.delete('/tokens/:id', async (c) => {
    const { user } = c.get('session');
    const r = await (await db()).tokens.deleteOne({ _id: c.req.param('id'), userId: user._id });
    return r.deletedCount === 1 ? json({ ok: true }) : notFound();
  });
}
