import { requireAdmin } from "@/lib/auth";
import { verifyDomainUnified } from "@/lib/dns";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { dequeueDueDnsJobs } from "@/lib/redis";

export async function POST(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    const providedSecret = request.headers.get("x-cron-secret")?.trim();

    if (!cronSecret || providedSecret !== cronSecret) {
      await requireAdmin();
    }

    const jobs = await dequeueDueDnsJobs(10);
    const results: Array<{
      domainId: string;
      status: string;
      modoboaVerified: boolean;
      sesVerified: boolean;
      errors: string[];
    }> = [];

    for (const job of jobs) {
      try {
        const outcome = await verifyDomainUnified(job.domainId, {
          attempt: job.attempts,
          rescheduleOnPending: true,
        });
        results.push({
          domainId: job.domainId,
          status: outcome.status,
          modoboaVerified: outcome.modoboaVerified,
          sesVerified: outcome.sesVerified,
          errors: outcome.errors,
        });
      } catch (err) {
        if (err instanceof Error && err.message.includes("not found")) {
          continue;
        }
        throw new AppError(500, "POLL_ERROR", err instanceof Error ? err.message : "Poll failed");
      }
    }

    return jsonOk({
      processed: results.length,
      results,
    });
  } catch (err) {
    return handleApiError(err, "domains.poll.error");
  }
}
