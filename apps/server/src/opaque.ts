// SPDX-License-Identifier: AGPL-3.0-or-later
//
// OPAQUE server wrapper, lifted from Chatsundere's auth-service
// (apps/auth-service/src/opaque/server.ts): the long-term server setup comes
// from OPAQUE_SERVER_SETUP, per-session intermediate state lives in Redis for
// 60 seconds and is consumed with an atomic GETDEL. Unknown usernames get the
// library's decoy login response (registrationRecord: null).

import { toB64url } from '@afuera/crypto-formats';
import { ready as opaqueReady, server as opaqueServer } from '@serenity-kit/opaque';
import { loadConfig } from './env.js';
import { redis } from './redis.js';

const STATE_TTL_SECONDS = 60;

export type OpaqueScope = 'register' | 'login' | 'recover' | 'password';

/** Waits for the OPAQUE WASM module. */
export async function ensureOpaqueReady(): Promise<void> {
  await opaqueReady;
}

/** The server's long-term OPAQUE key material; every registration record is bound to it. */
export function serverSetup(): string {
  return loadConfig().opaqueServerSetup;
}

/** Random identifier for one OPAQUE exchange. */
export function newOpaqueSessionId(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Stores the intermediate state of one OPAQUE exchange for 60 seconds. */
export async function storeOpaqueState(
  scope: OpaqueScope,
  sessionId: string,
  payload: Record<string, string>,
): Promise<void> {
  await redis().set(
    `opaque:${scope}:${sessionId}`,
    JSON.stringify(payload),
    'EX',
    STATE_TTL_SECONDS,
  );
}

/**
 * Fetches and deletes the state in one round trip, so two concurrent finish
 * calls cannot both succeed. Null when expired or unknown.
 */
export async function takeOpaqueState(
  scope: OpaqueScope,
  sessionId: string,
): Promise<Record<string, string> | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(sessionId)) return null;
  const raw = await redis().getdel(`opaque:${scope}:${sessionId}`);
  return raw ? (JSON.parse(raw) as Record<string, string>) : null;
}

/** Creates a registration response for a new or re-registered password. */
export function registrationResponse(userId: string, registrationRequest: string): string {
  return opaqueServer.createRegistrationResponse({
    serverSetup: serverSetup(),
    userIdentifier: userId,
    registrationRequest,
  }).registrationResponse;
}

/** Starts a login. With `record` null the library returns a decoy response indistinguishable from a real one. */
export function startLogin(
  userIdentifier: string,
  record: string | null,
  startLoginRequest: string,
): { serverLoginState: string; loginResponse: string } {
  return opaqueServer.startLogin({
    serverSetup: serverSetup(),
    registrationRecord: record,
    startLoginRequest,
    userIdentifier,
  });
}

/** Finishes a login; throws when the client did not prove knowledge of the password. */
export function finishLogin(serverLoginState: string, finishLoginRequest: string): void {
  opaqueServer.finishLogin({ serverLoginState, finishLoginRequest });
}

/** Generates a fresh server setup string (CLI). */
export function createServerSetup(): string {
  return opaqueServer.createSetup();
}
