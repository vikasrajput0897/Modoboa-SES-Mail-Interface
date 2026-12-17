import Redis from "ioredis";
import { logger } from "@/lib/logger";

declare global {
  var __modoboaRedisClient: Redis | undefined;
}

const MEMORY_CACHE = new Map<string, { value: string; expiresAt: number }>();
const MEMORY_DNS_QUEUE = new Map<string, { domainId: string; runAt: number; attempts: number }>();
const MEMORY_REVOKED_JTIS = new Map<string, number>();

const DNS_QUEUE_ZSET_KEY = "dns:verify:queue";
const DNS_JOB_META_PREFIX = "dns:verify:job:";
const JWT_REVOKED_PREFIX = "jwt:revoked:";

function normalizeRedisUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const cliMatch = trimmed.match(/^(?:redis-cli\b.*?)(?:--tls\b.*?)?-u\s+(\S+)$/i);
  if (cliMatch?.[1]) {
    const extracted = cliMatch[1];
    if (/--tls/i.test(trimmed) && extracted.startsWith("redis://")) {
      return `rediss://${extracted.slice("redis://".length)}`;
    }
    return extracted;
  }
  return trimmed;
}

export function getRedisClient(): Redis | null {
  const rawRedisUrl = process.env.REDIS_URL?.trim();
  if (!rawRedisUrl) {
    return null;
  }
  const redisUrl = normalizeRedisUrl(rawRedisUrl);

  if (!globalThis.__modoboaRedisClient) {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      retryStrategy(times) {
        if (times > 3) {
          return null;
        }
        return Math.min(times * 250, 1500);
      },
    });

    client.on("error", (err) => {
      logger.warn("redis.connection_error", "Redis client error (falling back if needed)", {
        message: err.message,
      });
    });

    globalThis.__modoboaRedisClient = client;
  }

  return globalThis.__modoboaRedisClient;
}

async function ensureConnected(client: Redis | null): Promise<Redis | null> {
  if (!client) return null;
  if (client.status === "ready") return client;
  if (client.status === "connecting" || client.status === "connect") {
    return client;
  }
  try {
    await client.connect();
    return client;
  } catch {
    return null;
  }
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  const redis = await ensureConnected(getRedisClient());
  if (redis) {
    try {
      const raw = await redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      // Fall back to in-memory cache
    }
  }

  const mem = MEMORY_CACHE.get(key);
  if (!mem) return null;
  if (Date.now() > mem.expiresAt) {
    MEMORY_CACHE.delete(key);
    return null;
  }
  return JSON.parse(mem.value) as T;
}

export async function setCachedJson<T>(
  key: string,
  value: T,
  ttlSeconds: number,
): Promise<void> {
  const serialized = JSON.stringify(value);
  const redis = await ensureConnected(getRedisClient());
  if (redis) {
    try {
      await redis.set(key, serialized, "EX", ttlSeconds);
      return;
    } catch {
      // Fall back to in-memory cache
    }
  }

  MEMORY_CACHE.set(key, {
    value: serialized,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

export async function deleteCacheByPrefix(prefix: string): Promise<void> {
  for (const key of MEMORY_CACHE.keys()) {
    if (key.startsWith(prefix)) {
      MEMORY_CACHE.delete(key);
    }
  }

  const redis = await ensureConnected(getRedisClient());
  if (!redis) return;

  try {
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== "0");
  } catch (err) {
    logger.warn("redis.invalidate_failed", "Failed to invalidate Redis cache prefix", {
      prefix,
      err,
    });
  }
}

export interface DnsPollJob {
  domainId: string;
  domainName: string;
  attempts: number;
  enqueuedAt: string;
  nextRunAt: number;
}

/**
 * Enqueues a domain for background DNS verification polling via Redis sorted set.
 */
export async function enqueueDnsVerificationJob(
  domainId: string,
  domainName: string,
  delayMs = 15000,
  attempts = 0,
): Promise<void> {
  const nextRunAt = Date.now() + delayMs;
  const meta: DnsPollJob = {
    domainId,
    domainName,
    attempts,
    enqueuedAt: new Date().toISOString(),
    nextRunAt,
  };

  MEMORY_DNS_QUEUE.set(domainId, { domainId, runAt: nextRunAt, attempts });

  const redis = await ensureConnected(getRedisClient());
  if (!redis) return;

  try {
    await redis
      .multi()
      .zadd(DNS_QUEUE_ZSET_KEY, nextRunAt, domainId)
      .set(`${DNS_JOB_META_PREFIX}${domainId}`, JSON.stringify(meta), "EX", 86400 * 7)
      .exec();
  } catch (err) {
    logger.warn("dns_queue.enqueue_failed", "Failed to enqueue DNS job in Redis", {
      domainId,
      domainName,
      err,
    });
  }
}

/**
 * Pops due domain IDs whose scheduled poll timestamp <= now.
 */
export async function dequeueDueDnsJobs(limit = 10): Promise<DnsPollJob[]> {
  const now = Date.now();
  const redis = await ensureConnected(getRedisClient());

  if (redis) {
    try {
      const dueIds = await redis.zrangebyscore(DNS_QUEUE_ZSET_KEY, 0, now, "LIMIT", 0, limit);
      if (dueIds.length === 0) return [];

      const jobs: DnsPollJob[] = [];
      for (const domainId of dueIds) {
        const removed = await redis.zrem(DNS_QUEUE_ZSET_KEY, domainId);
        if (removed === 0) continue; // Claimed by another worker
        const rawMeta = await redis.get(`${DNS_JOB_META_PREFIX}${domainId}`);
        if (rawMeta) {
          jobs.push(JSON.parse(rawMeta) as DnsPollJob);
        } else {
          jobs.push({
            domainId,
            domainName: "",
            attempts: 0,
            enqueuedAt: new Date().toISOString(),
            nextRunAt: now,
          });
        }
      }
      return jobs;
    } catch (err) {
      logger.warn("dns_queue.dequeue_failed", "Failed to dequeue DNS jobs from Redis", { err });
    }
  }

  const jobs: DnsPollJob[] = [];
  for (const [domainId, entry] of MEMORY_DNS_QUEUE.entries()) {
    if (entry.runAt <= now && jobs.length < limit) {
      MEMORY_DNS_QUEUE.delete(domainId);
      jobs.push({
        domainId,
        domainName: "",
        attempts: entry.attempts,
        enqueuedAt: new Date().toISOString(),
        nextRunAt: entry.runAt,
      });
    }
  }
  return jobs;
}

export async function removeDnsVerificationJob(domainId: string): Promise<void> {
  MEMORY_DNS_QUEUE.delete(domainId);
  const redis = await ensureConnected(getRedisClient());
  if (!redis) return;
  try {
    await redis
      .multi()
      .zrem(DNS_QUEUE_ZSET_KEY, domainId)
      .del(`${DNS_JOB_META_PREFIX}${domainId}`)
      .exec();
  } catch {
    // Ignore cleanup errors
  }
}

export async function revokeJwtId(jti: string, ttlSeconds: number): Promise<void> {
  const expiresAt = Date.now() + ttlSeconds * 1000;
  MEMORY_REVOKED_JTIS.set(jti, expiresAt);

  const redis = await ensureConnected(getRedisClient());
  if (!redis) return;
  try {
    await redis.set(`${JWT_REVOKED_PREFIX}${jti}`, "1", "EX", ttlSeconds);
  } catch {
    // In-memory revocation still guards this instance
  }
}

export async function isJwtIdRevoked(jti: string): Promise<boolean> {
  const memExp = MEMORY_REVOKED_JTIS.get(jti);
  if (memExp !== undefined) {
    if (Date.now() <= memExp) {
      return true;
    }
    MEMORY_REVOKED_JTIS.delete(jti);
  }

  const redis = await ensureConnected(getRedisClient());
  if (!redis) return false;
  try {
    const val = await redis.get(`${JWT_REVOKED_PREFIX}${jti}`);
    return val === "1";
  } catch {
    return false;
  }
}
