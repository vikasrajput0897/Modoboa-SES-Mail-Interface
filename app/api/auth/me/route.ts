import { getSessionUser } from "@/lib/auth";
import { getModoboaMxHost, getSendMode } from "@/lib/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    const user = await getSessionUser();
    const totalUsers = await prisma.user.count();

    return jsonOk({
      user,
      needsBootstrap: totalUsers === 0,
      config: {
        sendMode: getSendMode(),
        mxHost: getModoboaMxHost(),
      },
    });
  } catch (err) {
    return handleApiError(err, "auth.me.error");
  }
}
