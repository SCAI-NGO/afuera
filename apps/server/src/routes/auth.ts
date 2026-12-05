// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Public authentication: invite registration, login and recovery, all over
// OPAQUE. The server never sees a password, an export key or a vault key.

import { equalBytes, fromB64url, hashInviteCode, hashVerifier } from '@afuera/crypto-formats';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { db } from '../db.js';
import { loadConfig } from '../env.js';
import { json } from '../http.js';
import {
  ensureOpaqueReady,
  finishLogin,
  newOpaqueSessionId,
  registrationResponse,
  startLogin,
  storeOpaqueState,
  takeOpaqueState,
} from '../opaque.js';
import { anonymise, clientAddress, hit } from '../ratelimit.js';
import { createSession, destroyUserSessions } from '../session.js';
import { type ApiEnv, USERNAME_RE, blob, body, invalid, newId, tooMany } from './util.js';

const PER_ADDRESS_PER_MINUTE = 20;
const PER_USERNAME_PER_MINUTE = 10;

const username = v.pipe(v.string(), v.toLowerCase(), v.regex(USERNAME_RE));
const opaqueMessage = blob(4096);
const sessionId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{22}$/));

/** Socket address resolver, injected by the server so routes stay testable. */
export type AddressOf = (req: Request) => string | null;

async function limitAddress(req: Request, addressOf: AddressOf): Promise<Response | null> {
  const address = clientAddress(req, addressOf(req), loadConfig().trustProxy);
  const r = await hit(`addr:${anonymise(address)}`, PER_ADDRESS_PER_MINUTE, 60);
  return r.allowed ? null : tooMany(r.retryAfterSeconds);
}

async function limitUsername(name: string): Promise<Response | null> {
  const r = await hit(`name:${anonymise(name)}`, PER_USERNAME_PER_MINUTE, 60);
  return r.allowed ? null : tooMany(r.retryAfterSeconds);
}

function verifierMatches(presented: string, storedHash: string): boolean {
  let bytes: Uint8Array;
  try {
    bytes = fromB64url(presented);
  } catch {
    return false;
  }
  return equalBytes(fromB64url(hashVerifier(bytes)), fromB64url(storedHash));
}

/** Registers the public authentication routes. */
export function registerAuthRoutes(app: Hono<ApiEnv>, addressOf: AddressOf): void {
  app.post('/register/start', async (c) => {
    const limited = await limitAddress(c.req.raw, addressOf);
    if (limited) return limited;
    await ensureOpaqueReady();
    const b = await body(
      c,
      v.object({
        code: v.pipe(v.string(), v.maxLength(100)),
        username,
        registrationRequest: opaqueMessage,
      }),
    );
    const { invites, users } = await db();
    const invite = await invites.findOne({
      codeHash: hashInviteCode(b.code),
      expiresAt: { $gt: new Date() },
    });
    if (!invite) return invalid();
    if (await users.findOne({ username: b.username }, { projection: { _id: 1 } })) {
      return json({ error: 'username_taken' }, 409);
    }
    const userId = newId();
    const id = newOpaqueSessionId();
    await storeOpaqueState('register', id, {
      inviteId: invite._id,
      username: b.username,
      userId,
    });
    return json({
      sessionId: id,
      registrationResponse: registrationResponse(userId, b.registrationRequest),
      userId,
    });
  });

  app.post('/register/finish', async (c) => {
    const b = await body(
      c,
      v.object({
        sessionId,
        registrationRecord: opaqueMessage,
        vaultKeyPassword: blob(512),
        vaultKeyRecovery: blob(512),
        recoveryVerifier: blob(64),
      }),
    );
    const state = await takeOpaqueState('register', b.sessionId);
    if (!state?.inviteId || !state.username || !state.userId) return invalid();
    const { invites, users } = await db();
    // Single use: the invite is consumed atomically; a second finish finds nothing.
    const invite = await invites.findOneAndDelete({
      _id: state.inviteId,
      expiresAt: { $gt: new Date() },
    });
    if (!invite) return invalid();
    try {
      await users.insertOne({
        _id: state.userId,
        username: state.username,
        role: invite.role,
        status: 'active',
        createdAt: new Date(),
        opaqueRecord: b.registrationRecord,
        vaultKeyPassword: b.vaultKeyPassword,
        vaultKeyRecovery: b.vaultKeyRecovery,
        recoveryVerifierHash: hashVerifier(fromB64url(b.recoveryVerifier)),
        rateLimit: null,
      });
    } catch {
      // Username taken between start and finish: give the invite back.
      await invites.insertOne(invite);
      return json({ error: 'username_taken' }, 409);
    }
    return json({ ok: true }, 200, { 'set-cookie': await createSession(state.userId) });
  });

  app.post('/login/start', async (c) => {
    const limited = await limitAddress(c.req.raw, addressOf);
    if (limited) return limited;
    await ensureOpaqueReady();
    const b = await body(
      c,
      v.object({
        username: v.pipe(v.string(), v.maxLength(64), v.toLowerCase()),
        startLoginRequest: opaqueMessage,
      }),
    );
    const byName = await limitUsername(b.username);
    if (byName) return byName;
    const user = await (await db()).users.findOne({ username: b.username });
    const id = newOpaqueSessionId();
    if (!user || user.status !== 'active') {
      // Unknown or disabled: the library's decoy response, same shape and cost as a real one.
      const { serverLoginState, loginResponse } = startLogin(
        `decoy:${b.username}`,
        null,
        b.startLoginRequest,
      );
      await storeOpaqueState('login', id, { decoy: '1', serverLoginState });
      return json({ sessionId: id, loginResponse });
    }
    const { serverLoginState, loginResponse } = startLogin(
      user._id,
      user.opaqueRecord,
      b.startLoginRequest,
    );
    await storeOpaqueState('login', id, { userId: user._id, serverLoginState });
    return json({ sessionId: id, loginResponse });
  });

  app.post('/login/finish', async (c) => {
    await ensureOpaqueReady();
    const b = await body(c, v.object({ sessionId, finishLoginRequest: opaqueMessage }));
    const state = await takeOpaqueState('login', b.sessionId);
    if (!state || state.decoy || !state.userId || !state.serverLoginState) return invalid();
    try {
      finishLogin(state.serverLoginState, b.finishLoginRequest);
    } catch {
      return invalid();
    }
    const user = await (await db()).users.findOne({ _id: state.userId });
    if (!user || user.status !== 'active') return invalid();
    return json({ userId: user._id, vaultKeyPassword: user.vaultKeyPassword }, 200, {
      'set-cookie': await createSession(user._id),
    });
  });

  app.post('/recover/start', async (c) => {
    const limited = await limitAddress(c.req.raw, addressOf);
    if (limited) return limited;
    await ensureOpaqueReady();
    const b = await body(
      c,
      v.object({
        username: v.pipe(v.string(), v.maxLength(64), v.toLowerCase()),
        recoveryVerifier: blob(64),
        registrationRequest: opaqueMessage,
      }),
    );
    const byName = await limitUsername(b.username);
    if (byName) return byName;
    const user = await (await db()).users.findOne({ username: b.username });
    if (
      !user ||
      user.status !== 'active' ||
      !verifierMatches(b.recoveryVerifier, user.recoveryVerifierHash)
    ) {
      return invalid();
    }
    const id = newOpaqueSessionId();
    await storeOpaqueState('recover', id, { userId: user._id });
    return json({
      sessionId: id,
      registrationResponse: registrationResponse(user._id, b.registrationRequest),
      userId: user._id,
      vaultKeyRecovery: user.vaultKeyRecovery,
    });
  });

  app.post('/recover/finish', async (c) => {
    const b = await body(
      c,
      v.object({ sessionId, registrationRecord: opaqueMessage, vaultKeyPassword: blob(512) }),
    );
    const state = await takeOpaqueState('recover', b.sessionId);
    if (!state?.userId) return invalid();
    const result = await (await db()).users.updateOne(
      { _id: state.userId, status: 'active' },
      { $set: { opaqueRecord: b.registrationRecord, vaultKeyPassword: b.vaultKeyPassword } },
    );
    if (result.matchedCount !== 1) return invalid();
    await destroyUserSessions(state.userId);
    return json({ ok: true }, 200, { 'set-cookie': await createSession(state.userId) });
  });
}
