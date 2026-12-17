import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import {
  createSessionToken,
  getClientIp,
  setSessionCookie,
} from "@/lib/auth";
import { verifyPassword } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { logger } from "@/lib/logger";
import { authenticateWithModoboaMailbox } from "@/lib/modoboa-sso";
import { prisma } from "@/lib/prisma";
import {
  RATE_LIMIT_POLICIES,
  checkRateLimit,
  rateLimitHeaders,
} from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  password: z.string().min(1, "Password is required"),
});

export async function POST(request: Request) {
  const ip = getClientIp(request);
  let rateHeaders: Record<string, string> = {};

  try {
    const body = await request.json();
    const parsed = loginSchema.parse(body);

    const rate = await checkRateLimit(
      "auth-login",
      `${ip}:${parsed.email}`,
      RATE_LIMIT_POLICIES.auth.limit,
      RATE_LIMIT_POLICIES.auth.windowSeconds,
    );
    rateHeaders = rateLimitHeaders(rate);

    if (!rate.allowed) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        `Too many login attempts. Retry in ${rate.retryAfterSeconds}s.`,
      );
    }

    const existingUser = await prisma.user.findUnique({
      where: { email: parsed.email },
    });

    if (existingUser && !existingUser.isActive) {
      throw new AppError(403, "ACCOUNT_DISABLED", "User account is disabled");
    }

    let user = existingUser;
    let viaModoboaSso = false;

    const passwordMatches =
      existingUser !== null &&
      (await verifyPassword(parsed.password, existingUser.passwordHash));

    if (!passwordMatches) {
      user = await authenticateWithModoboaMailbox(
        parsed.email,
        parsed.password,
        existingUser,
      );
      viaModoboaSso = user !== null;
    }

    if (!user) {
      await recordAuditLog({
        actorEmail: parsed.email,
        action: "auth.login",
        targetType: "user",
        status: "FAILURE",
        ipAddress: ip,
        metadata: { reason: "invalid_credentials" },
      });
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const token = await createSessionToken({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });
    await setSessionCookie(token);

    await recordAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      action: "auth.login",
      targetType: "user",
      targetId: user.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: viaModoboaSso ? { viaModoboaSso: true } : undefined,
    });

    logger.info("auth.login.success", "User logged in", {
      userId: user.id,
      email: user.email,
      role: user.role,
    });

    return jsonOk(
      {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
        },
      },
      200,
      rateHeaders,
    );
  } catch (err) {
    return handleApiError(err, "auth.login.error", rateHeaders);
  }
}
