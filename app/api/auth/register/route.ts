import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import {
  createSessionToken,
  getClientIp,
  getSessionUser,
  setSessionCookie,
} from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import {
  RATE_LIMIT_POLICIES,
  checkRateLimit,
  rateLimitHeaders,
} from "@/lib/rate-limit";

const registerSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  password: z.string().min(10, "Password must be at least 10 characters").max(128),
  role: z.enum(["ADMIN", "MEMBER"]).optional(),
});

export async function POST(request: Request) {
  const ip = getClientIp(request);
  let rateHeaders: Record<string, string> = {};

  try {
    const rate = await checkRateLimit(
      "auth-register",
      ip,
      RATE_LIMIT_POLICIES.auth.limit,
      RATE_LIMIT_POLICIES.auth.windowSeconds,
    );
    rateHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        `Too many registration requests. Retry in ${rate.retryAfterSeconds}s.`,
      );
    }

    const body = await request.json();
    const parsed = registerSchema.parse(body);

    const totalUsers = await prisma.user.count();
    const isBootstrap = totalUsers === 0;

    let assignedRole: "ADMIN" | "MEMBER" = "MEMBER";
    let actor = await getSessionUser();

    if (isBootstrap) {
      assignedRole = "ADMIN";
    } else if (actor?.role === "ADMIN") {
      assignedRole = parsed.role ?? "MEMBER";
    } else if (process.env.ALLOW_SELF_REGISTRATION === "true") {
      assignedRole = "MEMBER";
    } else {
      throw new AppError(
        403,
        "REGISTRATION_CLOSED",
        "Only administrators can provision new dashboard accounts",
      );
    }

    const existing = await prisma.user.findUnique({
      where: { email: parsed.email },
      select: { id: true },
    });

    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", "A user with this email already exists");
    }

    const passwordHash = await hashPassword(parsed.password);
    const created = await prisma.user.create({
      data: {
        email: parsed.email,
        name: parsed.name,
        passwordHash,
        role: assignedRole,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });

    if (isBootstrap || !actor) {
      const token = await createSessionToken({
        sub: created.id,
        email: created.email,
        name: created.name,
        role: created.role,
      });
      await setSessionCookie(token);
      actor = {
        ...created,
        isActive: true,
        updatedAt: created.createdAt,
      };
    }

    await recordAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "user.create",
      targetType: "user",
      targetId: created.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { role: created.role, bootstrap: isBootstrap },
    });

    return jsonOk({ user: created, bootstrap: isBootstrap }, 201, rateHeaders);
  } catch (err) {
    return handleApiError(err, "auth.register.error", rateHeaders);
  }
}
