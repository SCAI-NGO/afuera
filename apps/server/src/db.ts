// SPDX-License-Identifier: AGPL-3.0-or-later

import type { RateLimitOverride, Role, ServiceTemplate, UserStatus } from '@afuera/shared';
import { type Collection, type Db, MongoClient } from 'mongodb';
import { loadConfig } from './env.js';

export interface UserDoc {
  _id: string;
  username: string;
  role: Role;
  status: UserStatus;
  createdAt: Date;
  opaqueRecord: string;
  vaultKeyPassword: string;
  vaultKeyRecovery: string;
  recoveryVerifierHash: string;
  rateLimit: RateLimitOverride | null;
}

export interface InviteDoc {
  _id: string;
  codeHash: string;
  role: Role;
  createdAt: Date;
  expiresAt: Date;
}

export interface TemplateDoc {
  _id: string;
  template: ServiceTemplate;
}

export interface CredentialDoc {
  _id: string;
  userId: string;
  dek: string;
  payload: string;
}

export interface GrantDoc {
  credentialId: string;
  sealed: string;
}

export interface TokenDoc {
  _id: string;
  userId: string;
  meta: string;
  publicKey: string;
  encryptedPrivateKey: string;
  verifier: string;
  expiresAt: Date | null;
  createdAt: Date;
  grants: GrantDoc[];
}

export interface Collections {
  users: Collection<UserDoc>;
  invites: Collection<InviteDoc>;
  templates: Collection<TemplateDoc>;
  credentials: Collection<CredentialDoc>;
  tokens: Collection<TokenDoc>;
}

let client: MongoClient | null = null;
let collections: Collections | null = null;

/** Connects once and returns the typed collections. */
export async function db(): Promise<Collections> {
  if (collections) return collections;
  client = new MongoClient(loadConfig().mongoUrl, { monitorCommands: false });
  await client.connect();
  const database: Db = client.db();
  collections = {
    users: database.collection<UserDoc>('users'),
    invites: database.collection<InviteDoc>('invites'),
    templates: database.collection<TemplateDoc>('templates'),
    credentials: database.collection<CredentialDoc>('credentials'),
    tokens: database.collection<TokenDoc>('tokens'),
  };
  await Promise.all([
    collections.users.createIndex({ username: 1 }, { unique: true }),
    collections.invites.createIndex({ codeHash: 1 }, { unique: true }),
    collections.invites.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    collections.credentials.createIndex({ userId: 1 }),
    collections.tokens.createIndex({ userId: 1 }),
    collections.tokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
  return collections;
}

/** Closes the connection (CLI commands and tests). */
export async function closeDb(): Promise<void> {
  await client?.close();
  client = null;
  collections = null;
}
