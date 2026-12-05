// SPDX-License-Identifier: AGPL-3.0-or-later
// Deterministic inputs for the format test vectors. Every function here runs
// unchanged in bun (server build) and in Chromium (browser build, see e2e).

import {
  canonicalPin,
  encryptCredential,
  encryptTokenMeta,
  formatRecoveryKey,
  hashInviteCode,
  hashVerifier,
  mintToken,
  passwordKek,
  recoveryKek,
  recoveryVerifier,
  sealGrant,
  toB64url,
  wrapDek,
  wrapVaultKeyWithPassword,
  wrapVaultKeyWithRecovery,
} from '../src/index.js';
import type { CredentialPayload } from '../src/index.js';

/** Bytes 0..n-1 offset by `seed`, so every input is distinct and reproducible. */
export function seq(n: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (i + seed) & 0xff);
}

export const PAYLOAD: CredentialPayload = {
  v: 1,
  slug: 'example-com',
  label: 'work',
  fields: { token: 'tok_vector_value_0123456789' },
  pin: {
    origin: 'https://api.example.com',
    basePath: '/',
    inject: [{ in: 'header', name: 'x-example-token', value: 'APIKEY {{token}}' }],
  },
};

/** Computes every vector from fixed inputs. */
export function buildVectors(): Record<string, string> {
  const exportKey = seq(64, 1);
  const vaultKey = seq(32, 100);
  const recoveryKey = seq(32, 150);
  const dek = seq(32, 200);
  const userId = 'user-vector';
  const credentialId = 'cred-vector';
  const token = mintToken({
    id: seq(16, 10),
    secret: seq(32, 30),
    privateKey: seq(32, 70),
    nonce: seq(24, 5),
  });
  return {
    passwordKek: toB64url(passwordKek(exportKey)),
    vaultKeyPassword: wrapVaultKeyWithPassword(
      passwordKek(exportKey),
      userId,
      vaultKey,
      seq(24, 1),
    ),
    recoveryKeyText: formatRecoveryKey(recoveryKey),
    recoveryKek: toB64url(recoveryKek(recoveryKey)),
    recoveryVerifierHash: hashVerifier(recoveryVerifier(recoveryKey)),
    vaultKeyRecovery: wrapVaultKeyWithRecovery(
      recoveryKek(recoveryKey),
      userId,
      vaultKey,
      seq(24, 2),
    ),
    credentialDek: wrapDek(vaultKey, credentialId, dek, seq(24, 3)),
    credentialPayload: encryptCredential(dek, credentialId, PAYLOAD, seq(24, 4)),
    canonicalPin: canonicalPin(PAYLOAD.pin),
    tokenId: token.id,
    tokenString: token.token,
    tokenPublicKey: token.publicKey,
    tokenPrivateKey: token.encryptedPrivateKey,
    tokenVerifier: token.verifier,
    tokenMeta: encryptTokenMeta(vaultKey, token.id, 'laptop', seq(24, 6)),
    sealedGrant: sealGrant(token.publicKeyBytes, token.id, credentialId, dek, 'example-com', {
      ephemeralPrivateKey: seq(32, 90),
      nonce: seq(24, 7),
    }),
    inviteCodeHash: hashInviteCode('invite-vector'),
  };
}
