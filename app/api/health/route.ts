import { getSendMode } from "@/lib/env";
import { jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { getRedisClient } from "@/lib/redis";

export async function GET() {
  let dbHealthy = false;
  let redisHealthy = false;

  try {
    await prisma.$queryRaw`SELECT 1`;
    dbHealthy = true;
  } catch {
    dbHealthy = false;
  }

  const redis = getRedisClient();
  if (redis) {
    try {
      if (redis.status !== "ready") {
        await redis.connect();
      }
      const pong = await redis.ping();
      redisHealthy = pong === "PONG";
    } catch {
      redisHealthy = false;
    }
  }

  return jsonOk(
    {
      status: dbHealthy ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      sendMode: getSendMode(),
      services: {
        postgres: dbHealthy ? "up" : "down",
        redis: redis ? (redisHealthy ? "up" : "down") : "unconfigured",
      },
    },
    dbHealthy ? 200 : 503,
  );
}
