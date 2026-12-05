// SPDX-License-Identifier: AGPL-3.0-or-later

import { Redis } from 'ioredis';
import { loadConfig } from './env.js';
import { logError } from './log.js';

let cached: Redis | null = null;

/** The shared Redis connection: OPAQUE state, sessions and rate-limit counters, nothing else. */
export function redis(): Redis {
  if (cached) return cached;
  cached = new Redis(loadConfig().redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });
  // ioredis prints unhandled errors with their message; route them through the zero-logging channel.
  cached.on('error', (err) => logError('redis', err));
  return cached;
}

/** Closes the connection (CLI commands and tests). */
export async function closeRedis(): Promise<void> {
  if (cached) await cached.quit();
  cached = null;
}
