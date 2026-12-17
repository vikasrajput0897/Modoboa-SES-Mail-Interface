import fs from "node:fs";

if (fs.existsSync(".env") && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(".env");
}

import { verifyDomainUnified } from "../lib/dns";
import { logger } from "../lib/logger";
import { disconnectPrisma, prisma } from "../lib/prisma";
import {
  dequeueDueDnsJobs,
  enqueueDnsVerificationJob,
  getRedisClient,
} from "../lib/redis";

const workerLogger = logger.child({ component: "dns-worker" });
const POLL_INTERVAL_MS = Math.max(5000, Number(process.env.DNS_POLL_INTERVAL_MS ?? "15000"));

let shuttingDown = false;

async function syncPendingDomainsToQueue() {
  const pending = await prisma.domain.findMany({
    where: { status: "PENDING_DNS" },
    select: { id: true, name: true },
  });

  for (const domain of pending) {
    await enqueueDnsVerificationJob(domain.id, domain.name, 0, 0);
  }
}

async function runCycle() {
  const jobs = await dequeueDueDnsJobs(10);
  if (jobs.length === 0) {
    return;
  }

  workerLogger.info("worker.cycle.jobs", `Processing ${jobs.length} due DNS verification job(s)`);

  for (const job of jobs) {
    if (shuttingDown) break;
    try {
      await verifyDomainUnified(job.domainId, {
        attempt: job.attempts,
        rescheduleOnPending: true,
      });
    } catch (err) {
      workerLogger.error("worker.job.failed", "DNS verification job failed", {
        domainId: job.domainId,
        err,
      });
      await enqueueDnsVerificationJob(job.domainId, job.domainName, 60000, job.attempts + 1);
    }
  }
}

async function main() {
  workerLogger.info("worker.started", "DNS verification background poller started", {
    pollIntervalMs: POLL_INTERVAL_MS,
  });

  await syncPendingDomainsToQueue();

  while (!shuttingDown) {
    try {
      await runCycle();
    } catch (err) {
      workerLogger.error("worker.cycle.error", "Unexpected error in DNS polling cycle", { err });
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

async function shutdown(signal: string) {
  workerLogger.info("worker.shutdown", `Received ${signal}, shutting down DNS poller`);
  shuttingDown = true;
  const redis = getRedisClient();
  if (redis) {
    await redis.quit().catch(() => undefined);
  }
  await disconnectPrisma().catch(() => undefined);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch((err) => {
  workerLogger.error("worker.fatal", "DNS poller crashed", { err });
  process.exit(1);
});
