// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Wire types of the JSON API between the browser and the server. Every blob
// field is base64url and opaque to the server.

import type { ServiceTemplate } from './template.js';

export type Role = 'super_admin' | 'admin' | 'user';
export type UserStatus = 'active' | 'disabled';

/** Per-user rate-limit override set by an admin; replaces the template defaults. */
export interface RateLimitOverride {
  perTokenPerMinute?: number;
  perUserPerDay?: number;
}

export interface RegisterStartRequest {
  code: string;
  username: string;
  registrationRequest: string;
}
export interface RegisterStartResponse {
  sessionId: string;
  registrationResponse: string;
  userId: string;
}
export interface RegisterFinishRequest {
  sessionId: string;
  registrationRecord: string;
  vaultKeyPassword: string;
  vaultKeyRecovery: string;
  recoveryVerifier: string;
}

export interface LoginStartRequest {
  username: string;
  startLoginRequest: string;
}
export interface LoginStartResponse {
  sessionId: string;
  loginResponse: string;
}
export interface LoginFinishRequest {
  sessionId: string;
  finishLoginRequest: string;
}
export interface LoginFinishResponse {
  userId: string;
  vaultKeyPassword: string;
}

export interface RecoverStartRequest {
  username: string;
  recoveryVerifier: string;
  registrationRequest: string;
}
export interface RecoverStartResponse {
  sessionId: string;
  registrationResponse: string;
  userId: string;
  vaultKeyRecovery: string;
}
export interface RecoverFinishRequest {
  sessionId: string;
  registrationRecord: string;
  vaultKeyPassword: string;
}

export interface PasswordStartRequest {
  registrationRequest: string;
}
export interface PasswordStartResponse {
  sessionId: string;
  registrationResponse: string;
}
export interface PasswordFinishRequest {
  sessionId: string;
  registrationRecord: string;
  vaultKeyPassword: string;
}

export interface RecoveryKeyUpdateRequest {
  vaultKeyRecovery: string;
  recoveryVerifier: string;
}

export interface MeResponse {
  userId: string;
  username: string;
  role: Role;
  vaultKeyPassword: string;
  version: string;
}

export interface StoredCredential {
  id: string;
  dek: string;
  payload: string;
}
export interface CredentialUpdateRequest {
  payload: string;
}

export interface GrantRecord {
  credentialId: string;
  sealed: string;
}
export interface TokenCreateRequest {
  id: string;
  meta: string;
  publicKey: string;
  encryptedPrivateKey: string;
  verifier: string;
  expiresAt: string | null;
  grants: GrantRecord[];
}
export interface TokenSummary {
  id: string;
  meta: string;
  publicKey: string;
  expiresAt: string | null;
  createdAt: string;
  grants: { credentialId: string }[];
}
export interface GrantPutRequest {
  sealed: string;
}

export interface TemplatesResponse {
  templates: ServiceTemplate[];
}

export interface AdminUser {
  id: string;
  username: string;
  role: Role;
  status: UserStatus;
  createdAt: string;
  rateLimit: RateLimitOverride | null;
}
export interface AdminUserPatch {
  status?: UserStatus;
  role?: 'admin' | 'user';
  rateLimit?: RateLimitOverride | null;
}

export interface AdminInvite {
  id: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
}
export interface InviteCreateRequest {
  expiresInHours: number;
}
export interface InviteCreateResponse {
  id: string;
  code: string;
  expiresAt: string;
}

export interface TemplateYamlRequest {
  yaml: string;
}
export interface TemplateImportRequest {
  yaml: string;
  replaceExisting: boolean;
}
export interface TemplateImportResponse {
  created: string[];
  replaced: string[];
  skipped: string[];
}

/** Error body of the JSON API. `errors` carries validation messages for admin forms. */
export interface ApiErrorBody {
  error: string;
  errors?: string[];
}
