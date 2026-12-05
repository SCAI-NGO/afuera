// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every wrapped blob afuera stores or sends. One implementation, used by the
// browser and the server alike, so the formats exist exactly once.
//
// Blob layout (all multi-byte values big-endian, transported as base64url):
//
//   symmetric:  [version:1][kind:1][nonce:24][ciphertext||tag]
//   sealed:     [version:1][kind:1][ephemeral X25519 public key:32][nonce:24][ciphertext||tag]
//
// AEAD is XChaCha20-Poly1305. The associated data is the two header bytes
// followed by the UTF-8 context string of the blob's kind, which binds each
// blob to its owner (user, credential or token id) so blobs cannot be swapped
// between records in the database.

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { FormatError, concatBytes, fromB64url, fromUtf8, toB64url, utf8 } from './encoding.js';

/** Current blob format version. */
export const FORMAT_VERSION = 1;

/** Blob kinds. The numeric values are part of the wire format and never change meaning. */
export const BlobKind = {
  /** Vault key wrapped under the password-derived KEK. */
  VaultKeyPassword: 0x01,
  /** Vault key wrapped under the recovery-key-derived KEK. */
  VaultKeyRecovery: 0x02,
  /** A credential's data encryption key wrapped under the vault key. */
  CredentialDek: 0x03,
  /** A credential's JSON payload encrypted under its DEK. */
  CredentialPayload: 0x04,
  /** A gateway token's X25519 private key encrypted under the token key. */
  TokenPrivateKey: 0x05,
  /** A grant: DEK plus service slug, sealed to a token's public key. */
  SealedGrant: 0x06,
  /** Token metadata (label) encrypted under the vault key. */
  TokenMeta: 0x07,
} as const;
export type BlobKind = (typeof BlobKind)[keyof typeof BlobKind];

const NONCE_BYTES = 24;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const HEADER_BYTES = 2;

/**
 * HKDF info labels. Part of the format: changing one is a new format version.
 * Deliberately free of any product name, because they ship in the public login script.
 */
export const KdfLabel = {
  passwordKek: 'v1/kek-password',
  recoveryKek: 'v1/kek-recovery',
  recoveryVerifier: 'v1/recovery-verifier',
  tokenKey: 'v1/token-key',
  tokenVerifier: 'v1/token-verifier',
  seal: 'v1/seal',
} as const;

function kdf(ikm: Uint8Array, info: string, salt: Uint8Array = new Uint8Array(0)): Uint8Array {
  return hkdf(sha256, ikm, salt, utf8(info), KEY_BYTES);
}

function contextFor(kind: BlobKind, context: string): Uint8Array {
  return concatBytes(new Uint8Array([FORMAT_VERSION, kind]), utf8(context));
}

function assertKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) throw new FormatError('key must be 32 bytes');
}

/** Encrypts `plaintext` into a symmetric blob of the given kind. `nonce` is for test vectors only. */
export function encryptBlob(
  kind: BlobKind,
  key: Uint8Array,
  context: string,
  plaintext: Uint8Array,
  nonce: Uint8Array = randomBytes(NONCE_BYTES),
): string {
  assertKey(key);
  if (nonce.length !== NONCE_BYTES) throw new FormatError('nonce must be 24 bytes');
  const ct = xchacha20poly1305(key, nonce, contextFor(kind, context)).encrypt(plaintext);
  return toB64url(concatBytes(new Uint8Array([FORMAT_VERSION, kind]), nonce, ct));
}

/** Decrypts a symmetric blob, checking version, kind and context. Throws `FormatError` otherwise. */
export function decryptBlob(
  kind: BlobKind,
  key: Uint8Array,
  context: string,
  blob: string,
): Uint8Array {
  assertKey(key);
  const bytes = fromB64url(blob);
  if (bytes.length < HEADER_BYTES + NONCE_BYTES + TAG_BYTES)
    throw new FormatError('blob too short');
  if (bytes[0] !== FORMAT_VERSION) throw new FormatError('unsupported blob version');
  if (bytes[1] !== kind) throw new FormatError('unexpected blob kind');
  const nonce = bytes.subarray(HEADER_BYTES, HEADER_BYTES + NONCE_BYTES);
  const ct = bytes.subarray(HEADER_BYTES + NONCE_BYTES);
  try {
    return xchacha20poly1305(key, nonce, contextFor(kind, context)).decrypt(ct);
  } catch {
    throw new FormatError('blob authentication failed');
  }
}

// ---------------------------------------------------------------------------
// Vault key

/** Derives the password KEK from the OPAQUE export key. */
export function passwordKek(exportKey: Uint8Array): Uint8Array {
  return kdf(exportKey, KdfLabel.passwordKek);
}

/** Generates a fresh random 256-bit key (vault key, DEK, token secret). */
export function randomKey(): Uint8Array {
  return randomBytes(KEY_BYTES);
}

/** Wraps the vault key under the password KEK for the given user. */
export function wrapVaultKeyWithPassword(
  kek: Uint8Array,
  userId: string,
  vaultKey: Uint8Array,
  nonce?: Uint8Array,
): string {
  return encryptBlob(BlobKind.VaultKeyPassword, kek, `vault-key:${userId}`, vaultKey, nonce);
}

/** Unwraps the vault key with the password KEK. */
export function unwrapVaultKeyWithPassword(
  kek: Uint8Array,
  userId: string,
  blob: string,
): Uint8Array {
  return decryptBlob(BlobKind.VaultKeyPassword, kek, `vault-key:${userId}`, blob);
}

// ---------------------------------------------------------------------------
// Recovery key

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Formats a 32-byte recovery key as Crockford base32 in dash-separated groups of four. */
export function formatRecoveryKey(key: Uint8Array): string {
  if (key.length !== KEY_BYTES) throw new FormatError('recovery key must be 32 bytes');
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of key) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(value >> bits) & 31];
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)?.join('-') ?? out;
}

/** Parses a recovery key typed by a person: case, dashes and spaces are forgiven, as are I/L/O. */
export function parseRecoveryKey(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  if (clean.length !== 52) throw new FormatError('recovery key has the wrong length');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) throw new FormatError('recovery key contains an invalid character');
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return new Uint8Array(out.slice(0, KEY_BYTES));
}

/** Derives the recovery KEK. */
export function recoveryKek(recoveryKey: Uint8Array): Uint8Array {
  return kdf(recoveryKey, KdfLabel.recoveryKek);
}

/** Derives the recovery verifier the client presents to prove possession of the recovery key. */
export function recoveryVerifier(recoveryKey: Uint8Array): Uint8Array {
  return kdf(recoveryKey, KdfLabel.recoveryVerifier);
}

/** What the server stores for a verifier: SHA-256 of it. Used for recovery and invite codes. */
export function hashVerifier(verifier: Uint8Array): string {
  return toB64url(sha256(verifier));
}

/** Wraps the vault key under the recovery KEK. */
export function wrapVaultKeyWithRecovery(
  kek: Uint8Array,
  userId: string,
  vaultKey: Uint8Array,
  nonce?: Uint8Array,
): string {
  return encryptBlob(BlobKind.VaultKeyRecovery, kek, `vault-key:${userId}`, vaultKey, nonce);
}

/** Unwraps the vault key with the recovery KEK. */
export function unwrapVaultKeyWithRecovery(
  kek: Uint8Array,
  userId: string,
  blob: string,
): Uint8Array {
  return decryptBlob(BlobKind.VaultKeyRecovery, kek, `vault-key:${userId}`, blob);
}

// ---------------------------------------------------------------------------
// Credentials

/** One injection rule, as in a service template. */
export interface InjectRule {
  in: 'header' | 'query';
  name: string;
  value: string;
}

/** The destination a credential is pinned to, stored inside the encrypted credential. */
export interface Pin {
  origin: string;
  basePath: string;
  inject: InjectRule[];
}

/** The encrypted payload of a stored credential. */
export interface CredentialPayload {
  v: 1;
  slug: string;
  label: string;
  fields: Record<string, string>;
  pin: Pin;
}

/** Canonical string form of a pin, used to compare a credential's pin with a live template. */
export function canonicalPin(pin: Pin): string {
  return JSON.stringify({
    origin: pin.origin,
    basePath: pin.basePath,
    inject: pin.inject.map((r) => ({ in: r.in, name: r.name, value: r.value })),
  });
}

/** Wraps a credential's DEK under the vault key. */
export function wrapDek(
  vaultKey: Uint8Array,
  credentialId: string,
  dek: Uint8Array,
  nonce?: Uint8Array,
): string {
  return encryptBlob(BlobKind.CredentialDek, vaultKey, `credential:${credentialId}`, dek, nonce);
}

/** Unwraps a credential's DEK with the vault key. */
export function unwrapDek(vaultKey: Uint8Array, credentialId: string, blob: string): Uint8Array {
  return decryptBlob(BlobKind.CredentialDek, vaultKey, `credential:${credentialId}`, blob);
}

/** Encrypts a credential payload under its DEK. */
export function encryptCredential(
  dek: Uint8Array,
  credentialId: string,
  payload: CredentialPayload,
  nonce?: Uint8Array,
): string {
  return encryptBlob(
    BlobKind.CredentialPayload,
    dek,
    `credential:${credentialId}`,
    utf8(JSON.stringify(payload)),
    nonce,
  );
}

/** Decrypts a credential payload and checks its shape. */
export function decryptCredential(
  dek: Uint8Array,
  credentialId: string,
  blob: string,
): CredentialPayload {
  const raw = decryptBlob(BlobKind.CredentialPayload, dek, `credential:${credentialId}`, blob);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(raw));
  } catch {
    throw new FormatError('credential payload is not JSON');
  }
  if (!isCredentialPayload(parsed)) throw new FormatError('credential payload has the wrong shape');
  return parsed;
}

function isCredentialPayload(v: unknown): v is CredentialPayload {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  if (p.v !== 1 || typeof p.slug !== 'string' || typeof p.label !== 'string') return false;
  if (typeof p.fields !== 'object' || p.fields === null) return false;
  if (!Object.values(p.fields).every((f) => typeof f === 'string')) return false;
  const pin = p.pin as Record<string, unknown> | null;
  if (typeof pin !== 'object' || pin === null) return false;
  if (typeof pin.origin !== 'string' || typeof pin.basePath !== 'string') return false;
  if (!Array.isArray(pin.inject)) return false;
  return pin.inject.every(
    (r: unknown) =>
      typeof r === 'object' &&
      r !== null &&
      ((r as InjectRule).in === 'header' || (r as InjectRule).in === 'query') &&
      typeof (r as InjectRule).name === 'string' &&
      typeof (r as InjectRule).value === 'string',
  );
}

// ---------------------------------------------------------------------------
// Gateway tokens

const TOKEN_ID_BYTES = 16;
const TOKEN_STRING_BYTES = TOKEN_ID_BYTES + KEY_BYTES;

/** A freshly minted gateway token, as the browser creates it. */
export interface MintedToken {
  /** base64url of the 16-byte identifier; the database key. */
  id: string;
  /** The full token string, shown to the user exactly once. */
  token: string;
  /** base64url X25519 public key; grants are sealed to it. */
  publicKey: string;
  /** The private key, encrypted under the token key. */
  encryptedPrivateKey: string;
  /** base64url verifier derived from the secret; the server compares against it. */
  verifier: string;
  /** Raw X25519 public key, for sealing the initial grants. */
  publicKeyBytes: Uint8Array;
}

/** Deterministic inputs for test vectors; production callers omit them. */
export interface MintInputs {
  id?: Uint8Array;
  secret?: Uint8Array;
  privateKey?: Uint8Array;
  nonce?: Uint8Array;
}

/** Mints a gateway token: identifier, secret, X25519 key pair and verifier. */
export function mintToken(inputs: MintInputs = {}): MintedToken {
  const idBytes = inputs.id ?? randomBytes(TOKEN_ID_BYTES);
  const secret = inputs.secret ?? randomBytes(KEY_BYTES);
  const privateKey = inputs.privateKey ?? x25519.utils.randomSecretKey();
  const publicKeyBytes = x25519.getPublicKey(privateKey);
  const id = toB64url(idBytes);
  return {
    id,
    token: toB64url(concatBytes(idBytes, secret)),
    publicKey: toB64url(publicKeyBytes),
    encryptedPrivateKey: encryptBlob(
      BlobKind.TokenPrivateKey,
      kdf(secret, KdfLabel.tokenKey),
      `token:${id}`,
      privateKey,
      inputs.nonce,
    ),
    verifier: toB64url(kdf(secret, KdfLabel.tokenVerifier)),
    publicKeyBytes,
  };
}

/** A token string split into its parts. */
export interface ParsedToken {
  id: string;
  secret: Uint8Array;
}

/** Splits a presented token string. Returns null for anything that is not a well-formed token. */
export function parseToken(token: string): ParsedToken | null {
  if (token.length !== 64 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const bytes = fromB64url(token);
  if (bytes.length !== TOKEN_STRING_BYTES) return null;
  return {
    id: toB64url(bytes.subarray(0, TOKEN_ID_BYTES)),
    secret: bytes.subarray(TOKEN_ID_BYTES),
  };
}

/** Derives the verifier for a presented secret, for constant-time comparison with the stored one. */
export function tokenVerifier(secret: Uint8Array): Uint8Array {
  return kdf(secret, KdfLabel.tokenVerifier);
}

/** Decrypts a token's private key with its secret. */
export function openTokenPrivateKey(secret: Uint8Array, tokenId: string, blob: string): Uint8Array {
  return decryptBlob(
    BlobKind.TokenPrivateKey,
    kdf(secret, KdfLabel.tokenKey),
    `token:${tokenId}`,
    blob,
  );
}

/** Encrypts token metadata (its label) under the vault key. */
export function encryptTokenMeta(
  vaultKey: Uint8Array,
  tokenId: string,
  label: string,
  nonce?: Uint8Array,
): string {
  return encryptBlob(BlobKind.TokenMeta, vaultKey, `token:${tokenId}`, utf8(label), nonce);
}

/** Decrypts token metadata. */
export function decryptTokenMeta(vaultKey: Uint8Array, tokenId: string, blob: string): string {
  return fromUtf8(decryptBlob(BlobKind.TokenMeta, vaultKey, `token:${tokenId}`, blob));
}

// ---------------------------------------------------------------------------
// Grants: DEK + slug sealed to a token's public key

function grantContext(tokenId: string, credentialId: string): string {
  return `grant:${tokenId}:${credentialId}`;
}

/** Seals a credential's DEK and its service slug to a token's public key. */
export function sealGrant(
  recipientPublicKey: Uint8Array,
  tokenId: string,
  credentialId: string,
  dek: Uint8Array,
  slug: string,
  deterministic: { ephemeralPrivateKey?: Uint8Array; nonce?: Uint8Array } = {},
): string {
  assertKey(dek);
  const ephPriv = deterministic.ephemeralPrivateKey ?? x25519.utils.randomSecretKey();
  const ephPub = x25519.getPublicKey(ephPriv);
  const shared = x25519.getSharedSecret(ephPriv, recipientPublicKey);
  const key = kdf(shared, KdfLabel.seal, concatBytes(ephPub, recipientPublicKey));
  const nonce = deterministic.nonce ?? randomBytes(NONCE_BYTES);
  const aad = contextFor(BlobKind.SealedGrant, grantContext(tokenId, credentialId));
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(concatBytes(dek, utf8(slug)));
  return toB64url(
    concatBytes(new Uint8Array([FORMAT_VERSION, BlobKind.SealedGrant]), ephPub, nonce, ct),
  );
}

/** An opened grant. */
export interface OpenedGrant {
  dek: Uint8Array;
  slug: string;
}

/** Opens a sealed grant with the token's private key. */
export function openGrant(
  privateKey: Uint8Array,
  tokenId: string,
  credentialId: string,
  blob: string,
): OpenedGrant {
  const bytes = fromB64url(blob);
  const minLength = HEADER_BYTES + KEY_BYTES + NONCE_BYTES + TAG_BYTES + KEY_BYTES;
  if (bytes.length < minLength) throw new FormatError('sealed grant too short');
  if (bytes[0] !== FORMAT_VERSION) throw new FormatError('unsupported blob version');
  if (bytes[1] !== BlobKind.SealedGrant) throw new FormatError('unexpected blob kind');
  const ephPub = bytes.subarray(HEADER_BYTES, HEADER_BYTES + KEY_BYTES);
  const nonce = bytes.subarray(HEADER_BYTES + KEY_BYTES, HEADER_BYTES + KEY_BYTES + NONCE_BYTES);
  const ct = bytes.subarray(HEADER_BYTES + KEY_BYTES + NONCE_BYTES);
  const recipientPub = x25519.getPublicKey(privateKey);
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(privateKey, ephPub);
  } catch {
    throw new FormatError('sealed grant has an invalid ephemeral key');
  }
  const key = kdf(shared, KdfLabel.seal, concatBytes(ephPub, recipientPub));
  const aad = contextFor(BlobKind.SealedGrant, grantContext(tokenId, credentialId));
  let plain: Uint8Array;
  try {
    plain = xchacha20poly1305(key, nonce, aad).decrypt(ct);
  } catch {
    throw new FormatError('sealed grant authentication failed');
  }
  return { dek: plain.slice(0, KEY_BYTES), slug: fromUtf8(plain.subarray(KEY_BYTES)) };
}

// ---------------------------------------------------------------------------
// Invite codes

/** Generates an invite code (base64url of 32 random bytes). */
export function generateInviteCode(): string {
  return toB64url(randomBytes(KEY_BYTES));
}

/** What the server stores for an invite code. */
export function hashInviteCode(code: string): string {
  return toB64url(sha256(utf8(`v1/invite:${code}`)));
}
