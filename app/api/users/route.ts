import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";

const createUserSchema = z.object({
  email: z.string().trim().email("Valid email is required").toLowerCase(),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  password: z.string().min(10, "Password must be at least 10 characters").max(128),
  role: z.enum(["ADMIN", "MEMBER"]).default("MEMBER"),
});

export async function GET() {
  try {
    await requireAdmin();

    const rows = await prisma.user.findMany({
      orderBy: { email: "asc" },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
        _count: {
          select: { mailboxes: true },
        },
      },
    });

    const formatted = rows.map(({ _count, ...u }) => ({
      ...u,
      mailboxCount: _count.mailboxes,
    }));

    return jsonOk({ users: formatted });
  } catch (err) {
    return handleApiError(err, "users.list.error");
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    const body = await request.json();
    const parsed = createUserSchema.parse(body);

    const existing = await prisma.user.findUnique({
      where: { email: parsed.email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", `User ${parsed.email} already exists`);
    }

    const passwordHash = await hashPassword(parsed.password);
    const created = await prisma.user.create({
      data: {
        email: parsed.email,
        name: parsed.name,
        passwordHash,
        role: parsed.role,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "user.create",
      targetType: "user",
      targetId: created.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { email: created.email, role: created.role },
    });

    return jsonOk({ user: { ...created, mailboxCount: 0 } }, 201);
  } catch (err) {
    return handleApiError(err, "users.create.error");
  }
}
