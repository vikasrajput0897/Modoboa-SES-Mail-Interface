import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export interface AuditEntryInput {
  actorUserId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  status?: "SUCCESS" | "FAILURE";
  ipAddress?: string | null;
  metadata?: Record<string, unknown> | null;
}

export async function recordAuditLog(entry: AuditEntryInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorUserId: entry.actorUserId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId ?? null,
        status: entry.status ?? "SUCCESS",
        ipAddress: entry.ipAddress ?? null,
        metadata: entry.metadata
          ? (entry.metadata as Prisma.InputJsonValue)
          : undefined,
      },
    });
  } catch (err) {
    logger.warn("audit.write_failed", "Failed to persist audit log entry", {
      action: entry.action,
      targetType: entry.targetType,
      err,
    });
  }
}
