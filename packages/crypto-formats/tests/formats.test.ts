// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { createPrivateKey, createPublicKey, hkdfSync } from 'node:crypto';
import {
  FormatError,
  decryptCredential,
  decryptTokenMeta,
  equalBytes,
  formatRecoveryKey,
  fromB64url,
  mintToken,
  openGrant,
  openTokenPrivateKey,
  parseRecoveryKey,
  parseToken,
  passwordKek,
  randomKey,
  recoveryKek,
  sealGrant,
  toB64url,
  tokenVerifier,
  unwrapDek,
  unwrapVaultKeyWithPassword,
  unwrapVaultKeyWithRecovery,
} from '../src/index.js';
import { PAYLOAD, buildVectors, seq } from './vector-inputs.js';
import vectors from './vectors.json';

describe('test vectors', () => {
  test('every format reproduces its recorded vector', () => {
    expect(buildVectors()).toEqual(vectors);
  });

  test('password KEK matches an independent HKDF implementation (node:crypto)', () => {
    const reference = new Uint8Array(
      hkdfSync('sha256', seq(64, 1), new Uint8Array(0), 'v1/kek-password', 32),
    );
    expect(toB64url(reference)).toBe(vectors.passwordKek);
  });

  test('token public key matches an independent X25519 implementation (node:crypto)', () => {
    // PKCS8 prefix for a raw X25519 private key.
    const prefix = Buffer.from('302e020100300506032b656e04220420', 'hex');
    const priv = createPrivateKey({
      key: Buffer.concat([prefix, Buffer.from(seq(32, 70))]),
      format: 'der',
      type: 'pkcs8',
    });
    const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' });
    expect(toB64url(new Uint8Array(pub.subarray(pub.length - 32)))).toBe(vectors.tokenPublicKey);
  });

  test('recorded blobs open with the recorded keys', () => {
    const vaultKey = seq(32, 100);
    expect(
      unwrapVaultKeyWithPassword(passwordKek(seq(64, 1)), 'user-vector', vectors.vaultKeyPassword),
    ).toEqual(vaultKey);
    expect(
      unwrapVaultKeyWithRecovery(
        recoveryKek(seq(32, 150)),
        'user-vector',
        vectors.vaultKeyRecovery,
      ),
    ).toEqual(vaultKey);
    const dek = unwrapDek(vaultKey, 'cred-vector', vectors.credentialDek);
    expect(dek).toEqual(seq(32, 200));
    expect(decryptCredential(dek, 'cred-vector', vectors.credentialPayload)).toEqual(PAYLOAD);
    const parsed = parseToken(vectors.tokenString);
    expect(parsed?.id).toBe(vectors.tokenId);
    const priv = openTokenPrivateKey(parsed!.secret, vectors.tokenId, vectors.tokenPrivateKey);
    expect(priv).toEqual(seq(32, 70));
    expect(openGrant(priv, vectors.tokenId, 'cred-vector', vectors.sealedGrant)).toEqual({
      dek,
      slug: 'example-com',
    });
    expect(decryptTokenMeta(vaultKey, vectors.tokenId, vectors.tokenMeta)).toBe('laptop');
  });
});

describe('binding and tamper resistance', () => {
  const vaultKey = seq(32, 100);

  test('a blob does not open under another owner context', () => {
    expect(() => unwrapDek(vaultKey, 'other-credential', vectors.credentialDek)).toThrow(
      FormatError,
    );
    expect(() =>
      unwrapVaultKeyWithPassword(passwordKek(seq(64, 1)), 'other-user', vectors.vaultKeyPassword),
    ).toThrow(FormatError);
  });

  test('a blob of one kind is refused as another kind', () => {
    expect(() =>
      unwrapVaultKeyWithRecovery(passwordKek(seq(64, 1)), 'user-vector', vectors.vaultKeyPassword),
    ).toThrow(FormatError);
  });

  test('any flipped byte is detected', () => {
    const bytes = fromB64url(vectors.credentialDek);
    for (let i = 0; i < bytes.length; i++) {
      const copy = bytes.slice();
      copy[i] = (copy[i] as number) ^ 1;
      expect(() => unwrapDek(vaultKey, 'cred-vector', toB64url(copy))).toThrow(FormatError);
    }
  });

  test('a sealed grant moved to another credential id does not open', () => {
    const priv = seq(32, 70);
    expect(() => openGrant(priv, vectors.tokenId, 'cred-other', vectors.sealedGrant)).toThrow(
      FormatError,
    );
  });

  test('a grant sealed to one token does not open with another', () => {
    const a = mintToken();
    const b = mintToken();
    const sealed = sealGrant(a.publicKeyBytes, a.id, 'c', randomKey(), 'svc');
    const bPriv = openTokenPrivateKey(parseToken(b.token)!.secret, b.id, b.encryptedPrivateKey);
    expect(() => openGrant(bPriv, a.id, 'c', sealed)).toThrow(FormatError);
  });
});

describe('tokens', () => {
  test('a minted token round-trips and its verifier matches', () => {
    const t = mintToken();
    expect(t.token).toHaveLength(64);
    const parsed = parseToken(t.token);
    expect(parsed?.id).toBe(t.id);
    expect(equalBytes(tokenVerifier(parsed!.secret), fromB64url(t.verifier))).toBe(true);
  });

  test('malformed token strings are rejected without throwing', () => {
    for (const s of ['', 'abc', 'x'.repeat(63), `${'A'.repeat(63)}!`, 'A'.repeat(65)]) {
      expect(parseToken(s)).toBeNull();
    }
  });
});

describe('recovery key text', () => {
  test('format and parse round-trip, forgiving case, dashes and look-alikes', () => {
    const key = seq(32, 150);
    const text = formatRecoveryKey(key);
    expect(parseRecoveryKey(text)).toEqual(key);
    expect(parseRecoveryKey(text.toLowerCase().replace(/-/g, ' '))).toEqual(key);
    expect(parseRecoveryKey(text.replace(/1/g, 'l').replace(/0/g, 'O'))).toEqual(key);
  });

  test('a recovery key of the wrong length is refused', () => {
    expect(() => parseRecoveryKey('ABCD-EFGH')).toThrow(FormatError);
  });
});
