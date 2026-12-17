import { recordAuditLog } from "@/db/audit";
import {
  SESSION_TTL_SECONDS,
  clearSessionCookie,
  getClientIp,
  getSessionCookieToken,
  getSessionUser,
  verifySessionToken,
} from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { revokeJwtId } from "@/lib/redis";

export async function POST(request: Request) {
  try {
    const token = await getSessionCookieToken();
    const user = await getSessionUser();
    const ip = getClientIp(request);

    if (token) {
      const claims = await verifySessionToken(token);
      if (claims?.jti) {
        await revokeJwtId(claims.jti, SESSION_TTL_SECONDS);
      }
    }

    await clearSessionCookie();

    if (user) {
      await recordAuditLog({
        actorUserId: user.id,
        actorEmail: user.email,
        action: "auth.logout",
        targetType: "user",
        targetId: user.id,
        status: "SUCCESS",
        ipAddress: ip,
      });
    }

    return jsonOk({ ok: true });
  } catch (err) {
    return handleApiError(err, "auth.logout.error");
  }
}
