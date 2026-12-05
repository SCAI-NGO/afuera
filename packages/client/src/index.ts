// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Everything the browser does with keys. Used by the static login pages, the
// application and the end-to-end tests, so the client side of every flow
// exists exactly once. Passwords, export keys, the vault key, DEKs and token
// secrets never leave this module unencrypted.

import {
  type CredentialPayload,
  decryptCredential,
  decryptTokenMeta,
  encryptCredential,
  encryptTokenMeta,
  formatRecoveryKey,
  fromB64url,
  mintToken,
  parseRecoveryKey,
  passwordKek,
  randomKey,
  recoveryKek,
  recoveryVerifier,
  sealGrant,
  toB64url,
  unwrapDek,
  unwrapVaultKeyWithPassword,
  unwrapVaultKeyWithRecovery,
  wrapDek,
  wrapVaultKeyWithPassword,
  wrapVaultKeyWithRecovery,
} from '@afuera/crypto-formats';
import { canonicalPin } from '@afuera/crypto-formats';
import type {
  ApiErrorBody,
  LoginFinishResponse,
  LoginStartResponse,
  MeResponse,
  PasswordStartResponse,
  RecoverStartResponse,
  RegisterStartResponse,
  ServiceTemplate,
  StoredCredential,
  TokenSummary,
} from '@afuera/shared';
import { pinFromTemplate } from '@afuera/shared';

/** sessionStorage key under which a tab keeps its KEK between the login page and the app. */
export const TAB_KEY_STORAGE = 'k';
import { client as opaque, ready as opaqueReady } from '@serenity-kit/opaque';

const KEY_STRETCHING = 'memory-constrained' as const;

/** An API failure. `status` and `body.error` say what went wrong; never contains secrets. */
export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | null,
  ) {
    super(body?.error ?? `HTTP ${status}`);
  }
}

/** The subset of fetch the client needs. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Minimal JSON API client. `fetchImpl` lets tests supply a cookie-keeping fetch. */
export class Api {
  constructor(
    readonly base = '',
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  /** Sends a JSON request and parses a JSON response; throws `ApiError` on non-2xx. */
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.base}/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        'x-requested-with': 'fetch',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) throw new ApiError(res.status, parsed as ApiErrorBody | null);
    return parsed as T;
  }

  /** Fetches a raw text resource from the API (template export). */
  async text(path: string): Promise<string> {
    const res = await this.fetchImpl(`${this.base}/api${path}`, { credentials: 'same-origin' });
    if (!res.ok) throw new ApiError(res.status, null);
    return res.text();
  }
}

/** An unlocked account: the vault key lives only in memory (and the tab's sessionStorage). */
export interface Unlocked {
  userId: string;
  vaultKey: Uint8Array;
}

/** An account just unlocked by a password flow, with the KEK the tab keeps to reopen it. */
export interface Opened extends Unlocked {
  kek: Uint8Array;
}

/** Generates a new recovery key and its display text. */
export function newRecoveryKey(): { key: Uint8Array; text: string } {
  const key = randomKey();
  return { key, text: formatRecoveryKey(key) };
}

/**
 * Registers through an invite. The recovery key must already have been shown
 * to and acknowledged by the person; OPAQUE state lives only 60 seconds on the
 * server, so this runs start and finish back to back.
 */
export async function registerWithInvite(
  api: Api,
  args: { code: string; username: string; password: string; recoveryKey: Uint8Array },
): Promise<Opened> {
  await opaqueReady;
  const { clientRegistrationState, registrationRequest } = opaque.startRegistration({
    password: args.password,
  });
  const start = await api.call<RegisterStartResponse>('POST', '/register/start', {
    code: args.code,
    username: args.username,
    registrationRequest,
  });
  const { registrationRecord, exportKey } = opaque.finishRegistration({
    clientRegistrationState,
    registrationResponse: start.registrationResponse,
    password: args.password,
    keyStretching: KEY_STRETCHING,
  });
  const vaultKey = randomKey();
  const kek = passwordKek(fromB64url(exportKey));
  await api.call('POST', '/register/finish', {
    sessionId: start.sessionId,
    registrationRecord,
    vaultKeyPassword: wrapVaultKeyWithPassword(kek, start.userId, vaultKey),
    vaultKeyRecovery: wrapVaultKeyWithRecovery(
      recoveryKek(args.recoveryKey),
      start.userId,
      vaultKey,
    ),
    recoveryVerifier: toB64url(recoveryVerifier(args.recoveryKey)),
  });
  return { userId: start.userId, vaultKey, kek };
}

/** Logs in and unlocks the vault. Throws `ApiError` 401 for any wrong username or password. */
export async function login(api: Api, username: string, password: string): Promise<Opened> {
  await opaqueReady;
  const { clientLoginState, startLoginRequest } = opaque.startLogin({ password });
  const start = await api.call<LoginStartResponse>('POST', '/login/start', {
    username,
    startLoginRequest,
  });
  const finished = opaque.finishLogin({
    clientLoginState,
    loginResponse: start.loginResponse,
    password,
    keyStretching: KEY_STRETCHING,
  });
  if (!finished) {
    // Tell the server the attempt is over; the answer is the same as for a wrong password.
    throw new ApiError(401, { error: 'invalid' });
  }
  const done = await api.call<LoginFinishResponse>('POST', '/login/finish', {
    sessionId: start.sessionId,
    finishLoginRequest: finished.finishLoginRequest,
  });
  const kek = passwordKek(fromB64url(finished.exportKey));
  const vaultKey = unwrapVaultKeyWithPassword(kek, done.userId, done.vaultKeyPassword);
  return { userId: done.userId, vaultKey, kek };
}

/** Recovers an account with the recovery key and sets a new password. */
export async function recover(
  api: Api,
  args: { username: string; recoveryKeyText: string; newPassword: string },
): Promise<Opened> {
  await opaqueReady;
  const key = parseRecoveryKey(args.recoveryKeyText);
  const { clientRegistrationState, registrationRequest } = opaque.startRegistration({
    password: args.newPassword,
  });
  const start = await api.call<RecoverStartResponse>('POST', '/recover/start', {
    username: args.username,
    recoveryVerifier: toB64url(recoveryVerifier(key)),
    registrationRequest,
  });
  const vaultKey = unwrapVaultKeyWithRecovery(
    recoveryKek(key),
    start.userId,
    start.vaultKeyRecovery,
  );
  const { registrationRecord, exportKey } = opaque.finishRegistration({
    clientRegistrationState,
    registrationResponse: start.registrationResponse,
    password: args.newPassword,
    keyStretching: KEY_STRETCHING,
  });
  const kek = passwordKek(fromB64url(exportKey));
  await api.call('POST', '/recover/finish', {
    sessionId: start.sessionId,
    registrationRecord,
    vaultKeyPassword: wrapVaultKeyWithPassword(kek, start.userId, vaultKey),
  });
  return { userId: start.userId, vaultKey, kek };
}

/** Re-registers the password while signed in. Only the vault key's password wrap changes. Returns the new KEK. */
export async function changePassword(
  api: Api,
  unlocked: Unlocked,
  newPassword: string,
): Promise<Uint8Array> {
  await opaqueReady;
  const { clientRegistrationState, registrationRequest } = opaque.startRegistration({
    password: newPassword,
  });
  const start = await api.call<PasswordStartResponse>('POST', '/me/password/start', {
    registrationRequest,
  });
  const { registrationRecord, exportKey } = opaque.finishRegistration({
    clientRegistrationState,
    registrationResponse: start.registrationResponse,
    password: newPassword,
    keyStretching: KEY_STRETCHING,
  });
  const kek = passwordKek(fromB64url(exportKey));
  await api.call('POST', '/me/password/finish', {
    sessionId: start.sessionId,
    registrationRecord,
    vaultKeyPassword: wrapVaultKeyWithPassword(kek, unlocked.userId, unlocked.vaultKey),
  });
  return kek;
}

/** Replaces the recovery key. Returns the new key's text, to be shown once. */
export async function replaceRecoveryKey(api: Api, unlocked: Unlocked): Promise<string> {
  const { key, text } = newRecoveryKey();
  await api.call('PUT', '/me/recovery', {
    vaultKeyRecovery: wrapVaultKeyWithRecovery(
      recoveryKek(key),
      unlocked.userId,
      unlocked.vaultKey,
    ),
    recoveryVerifier: toB64url(recoveryVerifier(key)),
  });
  return text;
}

/** Account details of the signed-in user. */
export function me(api: Api): Promise<MeResponse> {
  return api.call<MeResponse>('GET', '/me');
}

/** Unlocks the vault key from the password wrap with a KEK kept for this tab. */
export function unlockWithKek(kek: Uint8Array, account: MeResponse): Unlocked {
  return {
    userId: account.userId,
    vaultKey: unwrapVaultKeyWithPassword(kek, account.userId, account.vaultKeyPassword),
  };
}

// ---------------------------------------------------------------------------
// Credentials

/** A credential decrypted in the browser. */
export interface Credential {
  id: string;
  dek: Uint8Array;
  payload: CredentialPayload;
}

/** The state of a credential against the live catalogue. */
export type PinState = 'ok' | 'changed' | 'removed';

/** Compares a credential's pin with the live template. */
export function pinState(credential: Credential, templates: ServiceTemplate[]): PinState {
  const t = templates.find((x) => x.slug === credential.payload.slug);
  if (!t) return 'removed';
  return canonicalPin(credential.payload.pin) === canonicalPin(pinFromTemplate(t))
    ? 'ok'
    : 'changed';
}

/** Lists and decrypts the user's credentials. Undecryptable records are skipped. */
export async function listCredentials(api: Api, unlocked: Unlocked): Promise<Credential[]> {
  const stored = await api.call<StoredCredential[]>('GET', '/credentials');
  const out: Credential[] = [];
  for (const s of stored) {
    try {
      const dek = unwrapDek(unlocked.vaultKey, s.id, s.dek);
      out.push({ id: s.id, dek, payload: decryptCredential(dek, s.id, s.payload) });
    } catch {
      // A blob that does not open is not shown; it cannot be used either.
    }
  }
  return out.sort((a, b) =>
    `${a.payload.slug}/${a.payload.label}`.localeCompare(`${b.payload.slug}/${b.payload.label}`),
  );
}

function newId(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Stores a new credential, pinned to the template as it is now. */
export async function addCredential(
  api: Api,
  unlocked: Unlocked,
  template: ServiceTemplate,
  label: string,
  fields: Record<string, string>,
): Promise<Credential> {
  const id = newId();
  const dek = randomKey();
  const payload: CredentialPayload = {
    v: 1,
    slug: template.slug,
    label,
    fields,
    pin: pinFromTemplate(template),
  };
  await api.call('POST', '/credentials', {
    id,
    dek: wrapDek(unlocked.vaultKey, id, dek),
    payload: encryptCredential(dek, id, payload),
  });
  return { id, dek, payload };
}

/**
 * Rewrites a credential under its existing DEK: new field values (key
 * rotation), a new label, or a confirmed new pin. Grants keep working.
 */
export async function updateCredential(
  api: Api,
  credential: Credential,
  payload: CredentialPayload,
): Promise<Credential> {
  await api.call('PUT', `/credentials/${credential.id}`, {
    payload: encryptCredential(credential.dek, credential.id, payload),
  });
  return { ...credential, payload };
}

/** Accepts the live template's destination for a credential whose pin changed. */
export function confirmPin(
  api: Api,
  credential: Credential,
  template: ServiceTemplate,
): Promise<Credential> {
  return updateCredential(api, credential, {
    ...credential.payload,
    pin: pinFromTemplate(template),
  });
}

/** Deletes a credential and every grant that names it. */
export async function deleteCredential(api: Api, id: string): Promise<void> {
  await api.call('DELETE', `/credentials/${id}`);
}

// ---------------------------------------------------------------------------
// Tokens and grants

/** A token with its label decrypted. */
export interface Token extends TokenSummary {
  label: string;
}

/** Lists the user's tokens with decrypted labels. */
export async function listTokens(api: Api, unlocked: Unlocked): Promise<Token[]> {
  const list = await api.call<TokenSummary[]>('GET', '/tokens');
  return list.map((t) => {
    let label = '';
    try {
      label = decryptTokenMeta(unlocked.vaultKey, t.id, t.meta);
    } catch {
      label = '(unreadable)';
    }
    return { ...t, label };
  });
}

/**
 * Mints a token in the browser and stores everything but its secret.
 * Returns the token string, which is shown exactly once.
 */
export async function createToken(
  api: Api,
  unlocked: Unlocked,
  args: { label: string; expiresAt: Date | null; credentials: Credential[] },
): Promise<string> {
  const slugs = new Set<string>();
  for (const c of args.credentials) {
    if (slugs.has(c.payload.slug))
      throw new Error('A token can use only one credential per service.');
    slugs.add(c.payload.slug);
  }
  const minted = mintToken();
  await api.call('POST', '/tokens', {
    id: minted.id,
    meta: encryptTokenMeta(unlocked.vaultKey, minted.id, args.label),
    publicKey: minted.publicKey,
    encryptedPrivateKey: minted.encryptedPrivateKey,
    verifier: minted.verifier,
    expiresAt: args.expiresAt?.toISOString() ?? null,
    grants: args.credentials.map((c) => ({
      credentialId: c.id,
      sealed: sealGrant(minted.publicKeyBytes, minted.id, c.id, c.dek, c.payload.slug),
    })),
  });
  return minted.token;
}

/**
 * Grants a token one credential, sealed to the token's public key. The token
 * secret is not needed. Any other grant of the token for the same service is
 * removed first, so a token never has two credentials for one service.
 */
export async function grant(
  api: Api,
  token: TokenSummary,
  credential: Credential,
  allCredentials: Credential[],
): Promise<void> {
  for (const g of token.grants) {
    const other = allCredentials.find((c) => c.id === g.credentialId);
    if (other && other.id !== credential.id && other.payload.slug === credential.payload.slug) {
      await revokeGrant(api, token.id, other.id);
    }
  }
  const sealed = sealGrant(
    fromB64url(token.publicKey),
    token.id,
    credential.id,
    credential.dek,
    credential.payload.slug,
  );
  await api.call('PUT', `/tokens/${token.id}/grants/${credential.id}`, { sealed });
}

/** Removes one grant from a token. */
export async function revokeGrant(api: Api, tokenId: string, credentialId: string): Promise<void> {
  await api.call('DELETE', `/tokens/${tokenId}/grants/${credentialId}`);
}

/** Deletes a token. */
export async function revokeToken(api: Api, tokenId: string): Promise<void> {
  await api.call('DELETE', `/tokens/${tokenId}`);
}

/** Kill switch: deletes vault, credentials and tokens at once. */
export async function destroyAccount(api: Api, username: string): Promise<void> {
  await api.call('DELETE', '/me', { confirm: username });
}

export { formatRecoveryKey, passwordKek, toB64url, fromB64url } from '@afuera/crypto-formats';
