import { requireAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const { searchParams } = new URL(request.url);
    const limit = Math.min(200, Math.max(1, Number(searchParams.get("limit") ?? "50")));

    const rows = await prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return jsonOk({ logs: rows });
  } catch (err) {
    return handleApiError(err, "audit_logs.list.error");
  }
}
