import { getRedisClient } from "./redis";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

interface MemoryBucket {
  count: number;
  resetAt: number;
}

const MEMORY_BUCKETS = new Map<string, MemoryBucket>();

export const RATE_LIMIT_POLICIES = {
  auth: { limit: 10, windowSeconds: 15 * 60 },
  send: { limit: 30, windowSeconds: 15 * 60 },
  api: { limit: 120, windowSeconds: 60 },
} as const;

export async function checkRateLimit(
  namespace: string,
  identifier: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const key = `ratelimit:${namespace}:${identifier}`;
  const now = Date.now();
  const windowMs = windowSeconds * 1000;

  const redis = getRedisClient();
  if (redis) {
    try {
      if (redis.status !== "ready") {
        await redis.connect();
      }
      const count = await redis.incr(key);
      if (count === 1) {
        await redis.pexpire(key, windowMs);
      }
      const ttlMs = await redis.pttl(key);
      const effectiveTtl = ttlMs > 0 ? ttlMs : windowMs;
      const resetAt = now + effectiveTtl;
      const allowed = count <= limit;
      return {
        allowed,
        limit,
        remaining: Math.max(0, limit - count),
        resetAt,
        retryAfterSeconds: allowed ? 0 : Math.ceil(effectiveTtl / 1000),
      };
    } catch {
      // Fall back to in-memory bucket if Redis is unreachable
    }
  }

  const existing = MEMORY_BUCKETS.get(key);
  if (!existing || now >= existing.resetAt) {
    const resetAt = now + windowMs;
    MEMORY_BUCKETS.set(key, { count: 1, resetAt });
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - 1),
      resetAt,
      retryAfterSeconds: 0,
    };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;
  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - existing.count),
    resetAt: existing.resetAt,
    retryAfterSeconds: allowed ? 0 : Math.ceil((existing.resetAt - now) / 1000),
  };
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };
  if (!result.allowed) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return headers;
}

export function clearInMemoryRateLimits(): void {
  MEMORY_BUCKETS.clear();
}
