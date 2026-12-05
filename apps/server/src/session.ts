// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Browser sessions: a random identifier in an HttpOnly, SameSite=Strict
// cookie; Redis holds only its SHA-256 and the user id, with a TTL. No
// activity is recorded anywhere.

import { toB64url, utf8 } from '@afuera/crypto-formats';
import { sha256 } from '@noble/hashes/sha2.js';
import { type UserDoc, db } from './db.js';
import { loadConfig } from './env.js';
import { redis } from './redis.js';

const COOKIE = 'sid';

function sessionKey(sid: string): string {
  return `session:${toB64url(sha256(utf8(sid)))}`;
}

function userSetKey(userId: string): string {
  return `user-sessions:${userId}`;
}

/** Creates a session and returns the Set-Cookie header value. */
export async function createSession(userId: string): Promise<string> {
  const { sessionTtlSeconds, secureCookies } = loadConfig();
  const sid = toB64url(crypto.getRandomValues(new Uint8Array(32)));
  const key = sessionKey(sid);
  await redis()
    .multi()
    .set(key, userId, 'EX', sessionTtlSeconds)
    .sadd(userSetKey(userId), key)
    .expire(userSetKey(userId), sessionTtlSeconds)
    .exec();
  const secure = secureCookies ? '; Secure' : '';
  return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionTtlSeconds}${secure}`;
}

/** The Set-Cookie value that removes the session cookie. */
export function clearCookie(): string {
  const secure = loadConfig().secureCookies ? '; Secure' : '';
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

function readSid(req: Request): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) {
      const value = rest.join('=');
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

/** An authenticated browser session. */
export interface Session {
  sid: string;
  user: UserDoc;
}

/** Resolves the session of a request; null for none, expired, or a user who is gone or disabled. */
export async function getSession(req: Request): Promise<Session | null> {
  const sid = readSid(req);
  if (!sid) return null;
  const userId = await redis().get(sessionKey(sid));
  if (!userId) return null;
  const user = await (await db()).users.findOne({ _id: userId });
  if (!user || user.status !== 'active') return null;
  return { sid, user };
}

/** Ends one session. */
export async function destroySession(sid: string, userId: string): Promise<void> {
  const key = sessionKey(sid);
  await redis().multi().del(key).srem(userSetKey(userId), key).exec();
}

/** Ends every session of a user (disable, delete, password change elsewhere). */
export async function destroyUserSessions(userId: string, keep?: string): Promise<void> {
  const keys = await redis().smembers(userSetKey(userId));
  const keepKey = keep ? sessionKey(keep) : null;
  const drop = keys.filter((k) => k !== keepKey);
  if (drop.length) await redis().del(...drop);
  await redis().del(userSetKey(userId));
  if (keepKey && keys.includes(keepKey)) {
    await redis().sadd(userSetKey(userId), keepKey);
    await redis().expire(userSetKey(userId), loadConfig().sessionTtlSeconds);
  }
}
