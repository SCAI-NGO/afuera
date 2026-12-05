// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Rate-limit counters. They live in Redis with TTLs and nowhere else. Client
// addresses and usernames never reach Redis in clear: the counter key is an
// HMAC under a random key that exists only in this process's memory and
// rotates every UTC day.

import { toB64url, utf8 } from '@afuera/crypto-formats';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { redis } from './redis.js';

let dailyKey: Uint8Array = crypto.getRandomValues(new Uint8Array(32));
let dailyKeyDay = currentDay();

function currentDay(): number {
  return Math.floor(Date.now() / 86_400_000);
}

/** Pseudonymises a value under the rotating in-memory key. */
export function anonymise(value: string): string {
  const day = currentDay();
  if (day !== dailyKeyDay) {
    dailyKey = crypto.getRandomValues(new Uint8Array(32));
    dailyKeyDay = day;
  }
  return toB64url(hmac(sha256, dailyKey, utf8(value)).subarray(0, 16));
}

export interface LimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** Counts one hit in a fixed window. `key` must already be pseudonymous. */
export async function hit(key: string, limit: number, windowSeconds: number): Promise<LimitResult> {
  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / windowSeconds);
  const redisKey = `rl:${key}:${window}`;
  const results = await redis()
    .multi()
    .incr(redisKey)
    .expire(redisKey, windowSeconds + 1)
    .exec();
  const count = Number(results?.[0]?.[1] ?? 0);
  const retryAfterSeconds = (window + 1) * windowSeconds - now;
  return { allowed: count <= limit, retryAfterSeconds: Math.max(1, retryAfterSeconds) };
}

/** Client address for rate limiting: right-most X-Forwarded-For entry behind a trusted proxy. */
export function clientAddress(
  req: Request,
  socketAddress: string | null,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const xff = req.headers.get('x-forwarded-for');
    const last = xff?.split(',').pop()?.trim();
    if (last) return last;
  }
  return socketAddress ?? 'unknown';
}
